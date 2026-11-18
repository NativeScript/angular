import { EnvironmentInjector } from '@angular/core';
import { ActivatedRoute, Event, Routes, ROUTES, UrlSerializer } from '@angular/router';
import { Observable, Subject, Subscription } from 'rxjs';
import { loadedRoutesOf, recoverRouterInternals, ROUTE_SETS, ROUTER_INTERNALS, RouterInternals } from './internals';
import { OutletPart, outletRoutes } from './outlets';
import { StackEntry, StackPresenter } from './model';
import { NavigationStack } from './stack';

export interface StackOptions {
  /** The route set the stack recognizes URLs against. */
  routes: Routes;
  /** Can also be supplied later, by attaching an outlet. Operations wait until there is one. */
  presenter?: StackPresenter;
  name?: string;
  /**
   * The stack cannot be left empty (a window root, an outlet that is on screen). A first entry that
   * is rejected without a redirect is then reported as a navigation error.
   */
  required?: boolean;
  /**
   * The entry whose page shows this stack (a tab, a nested frame). The stack is then embedded: it
   * is reachable only while that entry is on top, and it is destroyed with it.
   */
  host?: StackEntry;
  /**
   * For a stack that is not embedded: the layer it is shown in, next to the other stacks of that
   * layer (tabs in the window's content, or in a modal). Without one it gets a layer of its own.
   */
  layer?: Layer;
}

export interface LayerOptions {
  /** Closes what shows the layer (a dialog), for a back that reaches the root of its stacks. */
  dismiss?: () => void;
}

/**
 * Something shown over the rest: the window's content, a modal, an overlay. A layer shows one
 * stack, or several side by side when its content has tabs; one of them is the current one.
 */
export class Layer {
  /** The stacks shown directly in the layer, not inside a page. */
  readonly stacks: NavigationStack[] = [];
  /** @internal */
  selected: NavigationStack | null = null;

  constructor(
    readonly id: string,
    /** @internal */
    readonly dismiss: (() => void) | null,
  ) {}

  /** The selected stack, else the first one that has an outlet. */
  get current(): NavigationStack | undefined {
    return this.selected ?? this.stacks.find((stack) => stack.hasOutlet) ?? this.stacks[0];
  }
}

/** Owns every stack of the application. */
export class NavigationManager {
  readonly urlSerializer: UrlSerializer;

  private readonly eventsSubject = new Subject<Event>();
  /**
   * Every event of every stack, in the order it happens. Navigation ids are only unique within one
   * stack, because each stack's router counts its own.
   */
  readonly events: Observable<Event> = this.eventsSubject.asObservable();

  private readonly registered = new Map<NavigationStack, Subscription>();
  /** Stacks in the order they last navigated or got an outlet, most recent last. */
  private readonly activity: NavigationStack[] = [];
  /** Bottom first. */
  private readonly order: Layer[] = [];
  private rootStack: NavigationStack | undefined;
  private recovered: RouterInternals | undefined;
  private entryIds = 0;
  private stackIds = 0;
  private layerIds = 0;

  /** @param injector the application's root injector; every stack's injector is a child of it. */
  constructor(readonly injector: EnvironmentInjector) {
    this.urlSerializer = injector.get(UrlSerializer);
  }

  get stacks(): ReadonlySet<NavigationStack> {
    return new Set(this.registered.keys());
  }

  /** The stack of the application's root outlet, created on first use from the root route config. */
  get root(): NavigationStack {
    if (!this.rootStack) {
      this.rootStack = this.createStack({ routes: this.injector.get(ROUTES, []).flat(), required: true });
      this.rootStack.router.everything = this.events;
    }
    return this.rootStack;
  }

  /**
   * The layers, bottom first: the window's content, then whatever is presented over it. The order
   * is not a nest: a layer can leave from anywhere in it, and {@link bringToFront} and
   * {@link sendToBack} change it.
   */
  get layers(): readonly Layer[] {
    return this.order;
  }

  /** A new layer, on top of the others. */
  createLayer(options: LayerOptions = {}): Layer {
    const layer = new Layer(`l${++this.layerIds}`, options.dismiss ?? null);
    this.order.push(layer);
    return layer;
  }

  /** The layer `stack` is shown in, through the pages hosting it if it is embedded. */
  layerOf(stack: NavigationStack): Layer | undefined {
    let root = stack;
    while (root.parent) {
      root = root.parent;
    }
    return root.layer ?? undefined;
  }

  /**
   * The stack the user is looking at, found by position: the current stack of the top layer, then
   * the selected embedded stack of each stack's top entry, down to the innermost. Navigating a
   * stack never changes it; presenting, dismissing, reordering and selecting do.
   *
   * It is where a back that names no stack goes.
   */
  get active(): NavigationStack | undefined {
    let stack = this.top?.current;
    for (;;) {
      const top = stack?.top;
      const next = top ? (top.selected ?? top.embedded[0]) : undefined;
      if (!next) {
        return stack;
      }
      stack = next;
    }
  }

  private get top(): Layer | undefined {
    for (let index = this.order.length - 1; index >= 0; index--) {
      if (this.order[index].stacks.length > 0) {
        return this.order[index];
      }
    }
    return undefined;
  }

  /** Moves a layer, or the layer a stack is shown in, above every other layer. */
  bringToFront(target: Layer | NavigationStack): void {
    this.reorder(target, this.order.length);
  }

  /** Moves a layer, or the layer a stack is shown in, below every other layer. */
  sendToBack(target: Layer | NavigationStack): void {
    this.reorder(target, 0);
  }

  /**
   * Makes `stack` the one the user is looking at among the stacks next to it (a tab was selected):
   * those of its hosting page, or those of its layer. Its layer stays where it is: a tab selected
   * underneath a modal is not on top.
   */
  select(stack: NavigationStack): void {
    if (!this.registered.has(stack)) {
      return;
    }
    if (stack.host) {
      stack.host.selected = stack;
    } else if (stack.layer) {
      stack.layer.selected = stack;
    }
  }

  /**
   * A back that names no stack: undoes one step of the active stack, or of the closest stack
   * hosting it that has something to undo. When nothing can be undone, the layer is dismissed if it
   * can be (a modal closes); the window's content cannot.
   */
  back(): Promise<boolean> {
    let stack = this.active;
    for (; stack; stack = stack.parent ?? undefined) {
      if (stack.canGoBack()) {
        return stack.back();
      }
      if (!stack.parent) {
        break;
      }
    }
    const dismiss = stack?.layer?.dismiss;
    if (dismiss) {
      dismiss();
      return Promise.resolve(true);
    }
    return Promise.resolve(false);
  }

  /** The stack named `name` that was used most recently, on screen or not. */
  find(name: string): NavigationStack | undefined {
    for (let index = this.activity.length - 1; index >= 0; index--) {
      if (this.activity[index].name === name) {
        return this.activity[index];
      }
    }
    return [...this.registered.keys()].reverse().find((stack) => stack.name === name);
  }

  private reorder(target: Layer | NavigationStack, index: number): void {
    const layer = target instanceof Layer ? target : this.layerOf(target);
    const current = layer ? this.order.indexOf(layer) : -1;
    if (layer && current >= 0) {
      this.order.splice(current, 1);
      this.order.splice(Math.min(index, this.order.length), 0, layer);
    }
  }

  /**
   * The routes a stack named `name` shows, inside the page of `host` if it has one. In order: the
   * routes declared with `outlet: name` next to or below the routes of that page (where Angular
   * expects them), a set registered under that name, the top-level routes of the root config
   * declared with `outlet: name`. Inside the stack they are primary routes.
   */
  routesFor(name: string, host?: StackEntry): Routes | undefined {
    const nested = host ? this.routesInPage(name, host) : undefined;
    if (nested) {
      return nested;
    }
    const registered = this.injector.get(ROUTE_SETS, []).filter((set) => set.name === name);
    if (registered.length > 0) {
      return registered.flatMap((set) => set.routes);
    }
    return outletRoutes(this.injector.get(ROUTES, []).flat(), name);
  }

  private routesInPage(name: string, host: StackEntry): Routes | undefined {
    const chain = [...host.snapshot.root.pathFromRoot];
    for (let route = host.snapshot.root.firstChild; route; route = route.firstChild) {
      chain.push(route);
    }
    for (const route of chain.reverse()) {
      const config = route.routeConfig;
      const found = config
        ? (outletRoutes(config.children, name) ?? outletRoutes(loadedRoutesOf(config), name))
        : outletRoutes(host.stack.routes, name);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  /**
   * Whether `stack` is under another layer (a modal, an overlay), so that nothing it does is seen
   * until that layer goes away.
   */
  isCovered(stack: NavigationStack): boolean {
    const layer = this.layerOf(stack);
    const top = this.top;
    return !!layer && !!top && layer !== top && this.order.indexOf(layer) < this.order.indexOf(top);
  }

  /** The stacks shown directly in a layer, not inside a page, of every layer. */
  get layerStacks(): NavigationStack[] {
    return this.order.flatMap((layer) => layer.stacks);
  }

  /** @internal */
  isRoot(stack: NavigationStack): boolean {
    return this.rootStack === stack;
  }

  /** Of `stacks`, the one that navigated or got an outlet most recently. */
  latest(stacks: readonly NavigationStack[]): NavigationStack | undefined {
    for (let index = this.activity.length - 1; index >= 0; index--) {
      if (stacks.includes(this.activity[index])) {
        return this.activity[index];
      }
    }
    return stacks[stacks.length - 1];
  }

  /**
   * For a layer that is starting: the part of the root stack's URL, written at its root, that names
   * it. This is how URLs such as `/(home:feed//search:query)` reach outlets that are not in a page.
   *
   * @internal
   */
  takeRootPart(stack: NavigationStack): OutletPart | undefined {
    const root = this.rootStack;
    const top = root?.top;
    if (!root || root === stack || stack.host || !top) {
      return undefined;
    }
    for (const [key, part] of top.pendingOutlets) {
      if (part.atRoot && (part.id === stack.id || (part.name !== null && part.name === stack.name))) {
        top.pendingOutlets.delete(key);
        return part;
      }
    }
    return undefined;
  }

  /** @internal */
  activated(stack: NavigationStack): void {
    if (!this.registered.has(stack)) {
      return;
    }
    const index = this.activity.indexOf(stack);
    if (index >= 0) {
      this.activity.splice(index, 1);
    }
    this.activity.push(stack);
  }

  /** @internal */
  get internals(): RouterInternals {
    return (this.recovered ??= this.injector.get(ROUTER_INTERNALS, null) ?? recoverRouterInternals(this.injector));
  }

  createStack(options: StackOptions): NavigationStack {
    const layer = options.host ? undefined : (options.layer ?? this.createLayer());
    const stack = new NavigationStack(this, `s${++this.stackIds}`, { ...options, layer });
    this.registered.set(
      stack,
      stack.events.subscribe((event) => this.eventsSubject.next(event)),
    );
    layer?.stacks.push(stack);
    return stack;
  }

  destroyStack(stack: NavigationStack): void {
    const subscription = this.registered.get(stack);
    if (subscription) {
      this.registered.delete(stack);
      const index = this.activity.indexOf(stack);
      if (index >= 0) {
        this.activity.splice(index, 1);
      }
      const layer = stack.layer;
      if (layer) {
        const index = layer.stacks.indexOf(stack);
        if (index >= 0) {
          layer.stacks.splice(index, 1);
        }
        if (layer.selected === stack) {
          layer.selected = null;
        }
        if (layer.stacks.length === 0) {
          this.order.splice(this.order.indexOf(layer), 1);
        }
      }
      if (this.rootStack === stack) {
        this.rootStack = undefined;
      }
      stack.dispose();
      subscription.unsubscribe();
    }
  }

  /**
   * The stack that `route` belongs to. Pages never share routes, so the root of a route identifies
   * the state, and with it the entry and the stack, it was created for.
   */
  stackForRoute(route: ActivatedRoute): NavigationStack | undefined {
    const root = route.root;
    for (const stack of this.registered.keys()) {
      if (
        stack.router.routerState.root === root ||
        stack.entries.some((entry) => entry.steps.some((step) => step.state.root === root))
      ) {
        return stack;
      }
    }
    return undefined;
  }

  /** @internal */
  nextEntryId(): number {
    return ++this.entryIds;
  }
}
