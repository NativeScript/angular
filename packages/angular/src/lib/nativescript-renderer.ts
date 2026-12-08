import {
  inject,
  Injectable,
  Injector,
  OnDestroy,
  Renderer2,
  RendererFactory2,
  RendererStyleFlags2,
  RendererType2,
  runInInjectionContext,
  ViewEncapsulation,
} from '@angular/core';
import {
  addTaggedAdditionalCSS,
  removeTaggedAdditionalCSS,
  Application,
  Http,
  ContentView,
  getViewById,
  Observable,
  profile,
  View,
} from '@nativescript/core';
import { isKnownView } from './element-registry';
import { NAMESPACE_FILTERS } from './property-filter';
import {
  APP_ROOT_VIEW,
  ENABLE_REUSABE_VIEWS,
  NATIVESCRIPT_ROOT_MODULE_ID,
  NATIVESCRIPT_STYLE_BASE_URL,
  PREVENT_CHANGE_EVENTS_DURING_CD,
  PREVENT_SPECIFIC_EVENTS_DURING_CD,
  WRAP_CD_IN_TRANSACTION,
} from './tokens';
import { NativeScriptDebug } from './trace';
import { ViewUtil } from './view-util';
import { getFirstNativeLikeView, NgView, TextNode } from './views';

const addStyleToCss = profile(
  '"renderer".addStyleToCss',
  function addStyleToCss(style: string, tag?: string | number): void {
    if (tag) {
      addTaggedAdditionalCSS(style, tag);
    } else {
      Application.addCss(style);
    }
  },
);

// Angular >= 22.1 compiles custom properties in component styles and style bindings
// to `--%NS%name`, leaving the renderer to substitute a namespace. NativeScript has no
// namespacing, so drop the placeholder to match Angular's default (an empty namespace).
const CSS_VAR_NAMESPACE_REGEX = /%NS%/g;

function stripCssVarNamespace(input: string): string {
  return input.replace(CSS_VAR_NAMESPACE_REGEX, '');
}

function restyleRootViews(): void {
  const roots = new Set<View>();
  const add = (view: View | undefined) => view && roots.add(view);
  add(Application.getRootView());
  // `getWindows` is absent before @nativescript/core 9.1.
  Application.getWindows?.().forEach((window) => add(window.rootView));
  // Modal roots (nested ones included) sit outside every window's view tree.
  [...roots].forEach((root) => (root._getRootModalViews() as View[]).forEach(add));
  roots.forEach((root) => root._onCssStateChange());
}

function runInRootZone<T>(fn: () => T): T {
  if (typeof Zone === 'undefined') {
    return fn();
  }
  return Zone.root.run(fn);
}

function inRootZone() {
  return function (target: unknown, key: string | symbol, descriptor: PropertyDescriptor) {
    const childFunction = descriptor.value;
    descriptor.value = function (...args: unknown[]) {
      const fn = childFunction.bind(this);
      return runInRootZone(() => fn(...args));
    };
    return descriptor;
  };
}

@Injectable({
  providedIn: 'root',
})
export class NativeScriptRendererHelperService {
  private _executingDomChanges = 0;
  get executingDomChanges() {
    return this._executingDomChanges;
  }
  get isExecutingDomChanges() {
    return this._executingDomChanges > 0;
  }
  beginDomChanges() {
    this._executingDomChanges++;
  }
  endDomChanges() {
    this._executingDomChanges--;
  }
  executeDomChange<T>(fn: () => T): T {
    try {
      this.beginDomChanges();
      return fn();
    } finally {
      this.endDomChanges();
    }
  }
}

function modifiesDom() {
  return function (
    target: {
      _rendererHelper: NativeScriptRendererHelperService;
    },
    key: string | symbol,
    descriptor: PropertyDescriptor,
  ) {
    const childFunction = descriptor.value;
    descriptor.value = function (...args: unknown[]) {
      const fn = childFunction.bind(this);
      return this._rendererHelper.executeDomChange(() => fn(...args));
    };
    return descriptor;
  };
}

interface ViteHotContext {
  on(event: string, cb: (payload: any) => void): void;
}

// This module is never re-evaluated in a dev session, so one `vite:beforeUpdate`
// listener serves every renderer factory created across app re-bootstraps.
const liveRendererFactories = new Set<NativeScriptRendererFactory>();
let viteBeforeUpdateRegistered = false;

@Injectable()
export class NativeScriptRendererFactory implements RendererFactory2, OnDestroy {
  private componentRenderers = new Map<string, Renderer2>();
  private defaultRenderer: Renderer2;
  // backwards compatibility with RadListView
  private rootView = inject(APP_ROOT_VIEW);
  private namespaceFilters = inject(NAMESPACE_FILTERS);
  private rootModuleID = inject(NATIVESCRIPT_ROOT_MODULE_ID);
  private reuseViews = inject(ENABLE_REUSABE_VIEWS, {
    optional: true,
  });
  private wrapCdInTransaction = __APPLE__ && inject(WRAP_CD_IN_TRANSACTION);
  private injector = inject(Injector);
  private cdDepth = 0;
  private viewUtil = new ViewUtil(this.namespaceFilters, this.reuseViews);

  constructor() {
    if (typeof this.reuseViews !== 'boolean') {
      this.reuseViews = false; // default to false
    }
    this.defaultRenderer = new NativeScriptRenderer(this.rootView);
    // Must stay the literal `import.meta.hot`: Vite only injects the hot context for that form.
    const hot = (import.meta as ImportMeta & { hot?: ViteHotContext }).hot;
    // Webpack's hot module API has no `on`.
    if (typeof hot?.on === 'function') {
      liveRendererFactories.add(this);
      if (!viteBeforeUpdateRegistered) {
        viteBeforeUpdateRegistered = true;
        hot.on('vite:beforeUpdate', (payload) => {
          liveRendererFactories.forEach((factory) => factory.onViteBeforeUpdate(payload));
        });
      }
    }
  }

  // There is no `<link>` element on device: emulated renderers own the
  // stylesheets they loaded at runtime, so they reload them on `css-update`.
  private onViteBeforeUpdate = (payload: { updates?: { type: string; path: string; timestamp?: number }[] }) => {
    for (const update of payload?.updates ?? []) {
      if (update.type !== 'css-update') continue;
      this.componentRenderers.forEach((renderer) => {
        if (renderer instanceof EmulatedRenderer) {
          renderer.externalStyleChanged(update.path, update.timestamp);
        }
      });
    }
  };
  createRenderer(hostElement: any, type: RendererType2): Renderer2 {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(
        `NativeScriptRendererFactory.createRenderer ${hostElement}. type.id: ${type.id} type.encapsulation: ${type.encapsulation}`,
      );
    }
    if (!hostElement || !type) {
      return this.defaultRenderer;
    }

    let renderer = this.componentRenderers.get(type.id);
    /**
     *! WARNING
     *! We're reusing the renderer for the components
     *! this might cause unexpected behavior as the "rootView" is an arbitrary hostElement
     *! also, the renderer has it's .destroy() called!
     *! might be useful to create a BaseEmulatedRender and a ProxyEmulatedRender
     *! every component type gets a BaseEmulatedRender (singleton) which is passed to ProxyEmulatedRender
     *! ProxyEmulatedRenderer registers with BaseEmulatedRender so we can clean up things like CSS when it's not needed
     *! this might be useful if we find a way to HMR component styling without a full rebootstrap
     */
    if (renderer) {
      if (renderer instanceof EmulatedRenderer) {
        renderer.applyToHost(hostElement);
      }

      return renderer;
    }

    if (type.encapsulation === ViewEncapsulation.None) {
      type.styles.map((s) => stripCssVarNamespace(s.toString())).forEach((v) => addStyleToCss(v, this.rootModuleID));
      renderer = this.defaultRenderer;
    } else {
      runInInjectionContext(this.injector, () => {
        renderer = new EmulatedRenderer(type, hostElement);
      });
      (<EmulatedRenderer>renderer).applyToHost(hostElement);
    }

    this.componentRenderers.set(type.id, renderer);
    return renderer;
  }

  /**
   * Called by Angular's HMR (`ɵɵreplaceMetadata`) before a component is
   * re-created with new metadata: drop its cached renderer and its styles so
   * the next `createRenderer` applies the replacement styles.
   */
  componentReplaced(componentId: string): void {
    const renderer = this.componentRenderers.get(componentId);
    if (renderer instanceof EmulatedRenderer) {
      renderer.removeStyles();
    }
    this.componentRenderers.delete(componentId);
  }

  ngOnDestroy(): void {
    liveRendererFactories.delete(this);
    this.componentRenderers.forEach((renderer) => {
      if (renderer instanceof EmulatedRenderer) {
        renderer.removeStyles();
      }
    });
    this.componentRenderers.clear();
  }
  begin() {
    if (__APPLE__ && this.wrapCdInTransaction) {
      if (this.cdDepth > 0) {
        // previous tick threw between begin and end; flush it
        while (this.cdDepth > 0) {
          CATransaction.commit();
          this.cdDepth--;
        }
      }
      CATransaction.begin();
      this.cdDepth++;
    }
  }
  end() {
    if (__APPLE__ && this.wrapCdInTransaction) {
      CATransaction.commit();
      this.cdDepth--;
    }
  }
  whenRenderingDone(): Promise<any> {
    if (!this.rootView) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let interval: any = 0;
      function scheduleResolve() {
        // iOS really hates synchronous things...
        // Utils.queueMacrotask(resolve);
        setTimeout(resolve, 15);
      }
      function fireWhenLoaded() {
        const view = rootFactory();
        if (view.isLoaded) {
          scheduleResolve();
        } else {
          view.once('loaded', scheduleResolve);
        }
      }
      const rootFactory = () => (this.rootView instanceof ContentView ? this.rootView.content : this.rootView);
      if (!rootFactory()) {
        interval = setInterval(() => {
          if (rootFactory()) {
            clearInterval(interval);
            fireWhenLoaded();
          }
        }, 10);
      } else {
        fireWhenLoaded();
      }
    });
    // throw new Error("Method not implemented.");
  }
}

class NativeScriptRenderer implements Renderer2 {
  private namespaceFilters = inject(NAMESPACE_FILTERS);
  private reuseViews = inject(ENABLE_REUSABE_VIEWS, {
    optional: true,
  });
  private viewUtil = new ViewUtil(this.namespaceFilters, this.reuseViews);
  _rendererHelper = inject(NativeScriptRendererHelperService);
  private specificPreventedEvents = new Set(
    inject(PREVENT_SPECIFIC_EVENTS_DURING_CD, {
      optional: true,
    }) ?? [],
  );
  private preventChangeEvents =
    inject(PREVENT_CHANGE_EVENTS_DURING_CD, {
      optional: true,
    }) ?? false;

  constructor(private rootView: View) {}
  get data(): { [key: string]: any } {
    throw new Error('Method not implemented.');
  }
  destroy(): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog('NativeScriptRenderer.destroy');
    }
  }
  @inRootZone()
  @modifiesDom()
  createElement(name: string, namespace?: string) {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.createElement: ${name}`);
    }
    let oldName;
    if (!isKnownView(name)) {
      oldName = name;
      name = 'ProxyViewContainer';
    }
    const view = this.viewUtil.createView(name);
    if (oldName) {
      (view as any).customCSSName = oldName;
    }
    return view;
  }
  @inRootZone()
  @modifiesDom()
  createComment(value: string) {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.createComment ${value}`);
    }
    return this.viewUtil.createComment(value);
  }
  @inRootZone()
  @modifiesDom()
  createText(value: string) {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.createText ${value}`);
    }
    return this.viewUtil.createText(value);
  }
  destroyNode: (node: any) => void = (node: View) =>
    runInRootZone(() => {
      if (NativeScriptDebug.enabled) {
        NativeScriptDebug.rendererLog(`NativeScriptRenderer.destroyNode node: ${node}`);
      }
      if (node?.destroyNode) {
        node?.destroyNode();
      }
    });
  @inRootZone()
  @modifiesDom()
  appendChild(parent: View, newChild: View): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.appendChild child: ${newChild} parent: ${parent}`);
    }
    this.viewUtil.appendChild(parent, newChild);
  }
  @inRootZone()
  @modifiesDom()
  insertBefore(parent: any, newChild: any, refChild: any): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(
        `NativeScriptRenderer.insertBefore child: ${newChild} ` + `parent: ${parent} refChild: ${refChild}`,
      );
    }
    this.viewUtil.insertBefore(parent, newChild, refChild);
  }
  @inRootZone()
  @modifiesDom()
  removeChild(parent: any, oldChild: any, isHostElement?: boolean): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(
        `NativeScriptRenderer.removeChild child: ${oldChild} parent: ${parent} oldChild.parentNode: ${oldChild?.parentNode}`,
      );
    }
    this.viewUtil.removeChild(parent ?? oldChild.parentNode, oldChild);
  }
  selectRootElement(selectorOrNode: any, preserveContent?: boolean) {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.selectRootElement: ${selectorOrNode}`);
    }
    // Angular 21+ reads `rootElement.tagName.toLowerCase()` after this call
    // (`locateHostElement`) to reject `<script>` hosts. Guarantee every return
    // path produces a View with a non-empty string `tagName`; otherwise the
    // bootstrap throws `Cannot read properties of undefined (reading 'toLowerCase')`.
    const ensureTagName = (view: any, fallback: string) => {
      if (view && typeof view.tagName !== 'string') {
        try {
          view.tagName = view.nodeName || fallback || 'view';
        } catch {
          // ignore
        }
      }
      return view;
    };
    if (selectorOrNode instanceof View) {
      return ensureTagName(selectorOrNode, '');
    }
    if (selectorOrNode && selectorOrNode[0] === '#') {
      const result = getViewById(this.rootView, selectorOrNode.slice(1));
      return ensureTagName((result || this.rootView) as View, selectorOrNode);
    }
    if (typeof selectorOrNode === 'string') {
      const view = this.viewUtil.createView(selectorOrNode);
      if (getFirstNativeLikeView(view) === view) {
        // view is nativelike!
        this.appendChild(this.rootView, view);
        return ensureTagName(view, selectorOrNode);
      }
    }
    return ensureTagName(this.rootView, '');
  }
  parentNode(node: NgView) {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.parentNode for node: ${node} is ${node.parentNode}`);
    }
    return node.parentNode;
  }
  nextSibling(node: NgView) {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.nextSibling of ${node} is ${node.nextSibling}`);
    }
    return node.nextSibling;
  }
  @inRootZone()
  @modifiesDom()
  setAttribute(el: any, name: string, value: string, namespace?: string): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(
        `NativeScriptRenderer.setAttribute ${namespace ? namespace + ':' : ''}${el}.${name} = ${value}`,
      );
    }
    this.viewUtil.setProperty(el, name, value, namespace);
  }
  removeAttribute(el: any, name: string, namespace?: string): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(
        `NativeScriptRenderer.removeAttribute ${namespace ? namespace + ':' : ''}${el}.${name}`,
      );
    }
  }
  @inRootZone()
  @modifiesDom()
  addClass(el: any, name: string): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.addClass ${name}`);
    }
    this.viewUtil.addClass(el, name);
  }
  @inRootZone()
  @modifiesDom()
  removeClass(el: any, name: string): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.removeClass ${name}`);
    }
    this.viewUtil.removeClass(el, name);
  }
  @inRootZone()
  @modifiesDom()
  setStyle(el: any, style: string, value: any, flags?: RendererStyleFlags2): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.setStyle: ${el}, ${style} = ${value}`);
    }
    if (style.startsWith('--')) {
      style = stripCssVarNamespace(style);
    }
    this.viewUtil.setStyle(el, style, value);
  }
  @inRootZone()
  @modifiesDom()
  removeStyle(el: any, style: string, flags?: RendererStyleFlags2): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog('NativeScriptRenderer.removeStyle: ${styleName}');
    }
    if (style.startsWith('--')) {
      style = stripCssVarNamespace(style);
    }
    this.viewUtil.removeStyle(el, style);
  }
  @inRootZone()
  @modifiesDom()
  setProperty(el: any, name: string, value: any): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.setProperty ${el}.${name} = ${value}`);
    }
    this.viewUtil.setProperty(el, name, value);
  }
  @inRootZone()
  @modifiesDom()
  setValue(node: any, value: string): void {
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.setValue renderNode: ${node}, value: ${value}`);
    }
    if (node instanceof TextNode) {
      node.text = value;
    }
    // throw new Error("Method not implemented.");
  }
  listen(target: View, eventName: string, callback: (event: any) => boolean | void): () => void {
    // throw new Error("Method not implemented.");
    if (NativeScriptDebug.enabled) {
      NativeScriptDebug.rendererLog(`NativeScriptRenderer.listen: ${eventName}`);
    }
    let modifiedCallback = callback;
    if ((this.preventChangeEvents && eventName.endsWith('Change')) || this.specificPreventedEvents.has(eventName)) {
      modifiedCallback = (...args) => {
        if (this._rendererHelper.isExecutingDomChanges) {
          return;
        }
        return callback(...args);
      };
    }
    target.on(eventName, modifiedCallback);
    if (eventName === View.loadedEvent && target.isLoaded) {
      // we must create a new obervable here to ensure that the event goes through whatever zone patches are applied
      const obs = new Observable();
      obs.once(eventName, modifiedCallback);
      obs.notify({
        eventName,
        object: target,
      });
    }
    return () => target.off(eventName, modifiedCallback);
  }
}

// CONTENT_ATTR not exported from nativescript-renderer - we need it for styles application.
const COMPONENT_REGEX = /%COMP%/g;
const ATTR_SANITIZER = /-/g;
export const COMPONENT_VARIABLE = '%COMP%';
export const HOST_ATTR = `_nghost-${COMPONENT_VARIABLE}`;
export const CONTENT_ATTR = `_ngcontent-${COMPONENT_VARIABLE}`;

const replaceNgAttribute = function (input: string, componentId: string): string {
  return input.replace(COMPONENT_REGEX, componentId);
};

const addScopedStyleToCss = profile(
  `"renderer".addScopedStyleToCss`,
  function addScopedStyleToCss(style: string, tag?: number | string): void {
    if (tag) {
      addTaggedAdditionalCSS(style, tag);
    } else {
      Application.addCss(style);
    }
  },
);

@Injectable()
export class EmulatedRenderer extends NativeScriptRenderer {
  private contentAttr: string;
  private hostAttr: string;
  private rootModuleId = inject(NATIVESCRIPT_ROOT_MODULE_ID);
  private styleBaseUrl = inject(NATIVESCRIPT_STYLE_BASE_URL);
  // Per-component tag so a single component's styles can be replaced (HMR)
  // without dropping every other component's CSS.
  private styleTag: string;
  private stylesRemoved = false;
  private componentId: string;
  private inlineStyles: (string | any[])[];
  private externalStyleUrls: string[];
  private externalStyles: string[] = [];

  constructor(
    private component: RendererType2,
    rootView: View,
  ) {
    super(rootView);

    const componentId = component.id.replace(ATTR_SANITIZER, '_');
    this.componentId = componentId;
    this.contentAttr = replaceNgAttribute(CONTENT_ATTR, componentId);
    this.hostAttr = replaceNgAttribute(HOST_ATTR, componentId);
    this.styleTag = `${this.rootModuleId}:${componentId}`;
    this.inlineStyles = component.styles;
    this.externalStyleUrls = Array.from(component.getExternalStyles?.(componentId) ?? []);
    this.addStyles(component.styles, componentId);
    this.loadExternalStyles();
  }

  removeStyles(): void {
    this.stylesRemoved = true;
    removeTaggedAdditionalCSS(this.styleTag);
  }

  /**
   * Reloads the external stylesheets served at `path`. `timestamp` busts any
   * cache between the app and the dev server, as Vite's client does when it
   * swaps a `<link>`. Returns whether this component loads that stylesheet.
   */
  externalStyleChanged(path: string, timestamp?: number): boolean {
    if (this.stylesRemoved || !this.styleBaseUrl) return false;
    // Component style URLs may be relative to the base while the update path is root-relative.
    const pathname = new URL(path, this.styleBaseUrl).pathname;
    if (!this.externalStyleUrls.some((url) => new URL(url, this.styleBaseUrl).pathname === pathname)) {
      return false;
    }
    this.loadExternalStyles(timestamp);
    return true;
  }

  // External runtime styles (dev servers emit these for style HMR) are URLs the
  // server already scoped to the component; they arrive after the views exist,
  // so every root view is restyled once they are applied.
  private loadExternalStyles(timestamp?: number): void {
    const urls = this.externalStyleUrls;
    if (!urls.length) return;
    if (!this.styleBaseUrl) {
      NativeScriptDebug.rendererError(
        `External styles for ${this.component.id} need NATIVESCRIPT_STYLE_BASE_URL to resolve: ${urls.join(', ')}`,
      );
      return;
    }
    // `Accept: text/css` is what a browser `<link>` sends; dev servers otherwise
    // answer a `.css` URL with a JS module (Vite's CSS-as-module wrapper).
    const fetchCss = (url: string) => {
      const target = new URL(url, this.styleBaseUrl);
      if (timestamp) target.searchParams.set('t', String(timestamp));
      return Http.request({ url: target.href, method: 'GET', headers: { Accept: 'text/css' } }).then((response) => {
        if (response.statusCode >= 400) throw new Error(`HTTP ${response.statusCode} for ${url}`);
        return response.content.toString();
      });
    };
    Promise.all(urls.map(fetchCss))
      .then((sheets) => {
        if (this.stylesRemoved) return;
        const reload = this.externalStyles.length > 0;
        this.externalStyles = sheets.map((css) => stripCssVarNamespace(css));
        if (reload) {
          removeTaggedAdditionalCSS(this.styleTag);
          this.addStyles(this.inlineStyles, this.componentId);
        }
        this.externalStyles.forEach((css) => addScopedStyleToCss(css, this.styleTag));
        restyleRootViews();
      })
      .catch((err) =>
        NativeScriptDebug.rendererError(`Failed to load external styles for ${this.component.id}: ${err}`),
      );
  }

  applyToHost(view: NgView) {
    super.setAttribute(view, this.hostAttr, '');
  }

  appendChild(parent: any, newChild: NgView): void {
    super.appendChild(parent, newChild);
  }

  createElement(parent: any, name: string): NgView {
    const view = super.createElement(parent, name);

    // Set an attribute to the view to scope component-specific css.
    // The property name is pre-generated by Angular.
    super.setAttribute(view, this.contentAttr, '');

    return view;
  }

  @profile
  @inRootZone()
  @modifiesDom()
  private addStyles(styles: (string | any[])[], componentId: string) {
    styles
      .map((s) => s.toString())
      .map((s) => stripCssVarNamespace(replaceNgAttribute(s, componentId)))
      .forEach((s) => addScopedStyleToCss(s, this.styleTag));
  }
}
