import path from 'node:path';
import type { Plugin } from 'vite';
import { resolveProjectMainEntryPath } from '@nativescript/vite/framework';
import { templateSourceLocationsTsconfig } from '../config/template-source-locations.js';

/** Name of the plugin whose `api` a dev tool's `nativescript.vite.mjs` finds in `config.plugins`. */
export const TEMPLATE_SOURCE_LOCATIONS_PLUGIN = 'ns-angular-template-source-locations';

/** `api` of the `ns-angular-template-source-locations` plugin. */
export interface TemplateSourceLocationsApi {
  /**
   * Compiles the app with Angular's `enableTemplateSourceLocations`, so each element a template
   * creates carries its template file, line and column in its `data-ng-source-location`
   * property. Takes effect only when called from the config function of a dependency's
   * `nativescript.vite.mjs`, before Vite resolves the config; later calls are ignored.
   */
  requestTemplateSourceLocations(): void;
}

const MISSING_CREATE_VIEW_WARNING =
  '[@nativescript/vite-angular] Template source locations are on, but the installed @nativescript/angular ' +
  'does not export ɵViewUtil.ViewUtil.prototype.createView, which they need: templates will throw ' +
  '"hasAttribute is not a function". Update @nativescript/angular, or set `templateSourceLocations: false` ' +
  'in angularConfig to refuse the request.';

/**
 * Code compiled with `enableTemplateSourceLocations` calls `hasAttribute` on each element before
 * it sets `data-ng-source-location`, which NativeScript's renderer stores as a view property.
 * `registerElement` accepts any class, so the shim wraps `@nativescript/angular`'s
 * `ViewUtil.createView`, which creates every element a template does, rather than `ViewBase`.
 * One statement on one line, reading the namespace the entry imports last. The warning is once
 * per app process: an HMR reboot evaluates the entry again.
 */
export const ELEMENT_HAS_ATTRIBUTE_SHIM = `(function (ns) {
  var viewUtil = ns.ɵViewUtil && ns.ɵViewUtil.ViewUtil;
  var proto = viewUtil && viewUtil.prototype;
  var createView = proto && proto.createView;
  if (typeof createView !== 'function') {
    var warned = Symbol.for('@nativescript/vite-angular:createView.hasAttribute.warned');
    if (!globalThis[warned]) { globalThis[warned] = true; console.warn(${JSON.stringify(MISSING_CREATE_VIEW_WARNING)}); }
    return;
  }
  var patched = Symbol.for('@nativescript/vite-angular:createView.hasAttribute');
  if (createView[patched]) return;
  function hasAttribute(name) { return this[name] != null; }
  var wrapped = function () {
    var node = createView.apply(this, arguments);
    if (node != null && typeof node.hasAttribute !== 'function') {
      Object.defineProperty(node, 'hasAttribute', { configurable: true, writable: true, value: hasAttribute });
    }
    return node;
  };
  wrapped[patched] = true;
  proto.createView = wrapped;
})(__nsNgAngular);`
  .split('\n')
  .map((line) => line.trim())
  .join(' ');

const ELEMENT_HAS_ATTRIBUTE_SHIM_IMPORT = "\nimport * as __nsNgAngular from '@nativescript/angular';\n";

/**
 * The app entry with the shim first in its body and its import last: the shim runs after every
 * import of the entry has evaluated and before the entry's own body. Both keep the entry's lines
 * where its source map has them.
 */
export function withElementHasAttributeShim(entry: string): string {
  return ELEMENT_HAS_ATTRIBUTE_SHIM + entry + ELEMENT_HAS_ATTRIBUTE_SHIM_IMPORT;
}

/**
 * Template source locations on request of a dev tool. `tsconfig` is the getter to give Analog:
 * the app's tsconfig unless a request came first on the dev server, in which case a tsconfig
 * that extends it with `enableTemplateSourceLocations`, if TypeScript reads both as the same program.
 * Only then does the plugin add `ELEMENT_HAS_ATTRIBUTE_SHIM` to the app entry.
 */
export function angularTemplateSourceLocations(options: { tsconfig: string; projectRoot: string }): {
  tsconfig: () => string;
  plugin: Plugin & { api: TemplateSourceLocationsApi };
} {
  let requested = false;
  // Requests close once Vite filters the plugins or Analog reads its tsconfig, whichever is first,
  // so the compile and the shim never disagree.
  let closed = false;
  let serving = false;
  let compiledWith: string | undefined;
  const tsconfig = () => {
    closed = true;
    return (compiledWith ??=
      (requested &&
        serving &&
        templateSourceLocationsTsconfig(options.tsconfig, options.projectRoot, (reason) =>
          console.warn(`[@nativescript/vite-angular] Template source locations were requested but are off: ${reason}.`),
        )) ||
      options.tsconfig);
  };
  let entryFile: string | undefined;
  return {
    tsconfig,
    plugin: {
      name: TEMPLATE_SOURCE_LOCATIONS_PLUGIN,
      // Evaluated after the dependency configs ran: without a request Vite drops the plugin.
      apply(_config, { command }) {
        closed = true;
        serving = command === 'serve';
        return serving && requested;
      },
      // After Analog's compile, which replaces the source it is given.
      enforce: 'post',
      api: {
        requestTemplateSourceLocations() {
          if (!closed) requested = true;
        },
      },
      configResolved(config) {
        entryFile = path.join(config.root, resolveProjectMainEntryPath(config.root));
      },
      transform(source, id) {
        if (!entryFile || this.environment?.name !== 'client') return null;
        if (path.resolve(id.split('?', 1)[0]) !== path.resolve(entryFile)) return null;
        if (tsconfig() === options.tsconfig) return null;
        return { code: withElementHasAttributeShim(source), map: null };
      },
    },
  };
}
