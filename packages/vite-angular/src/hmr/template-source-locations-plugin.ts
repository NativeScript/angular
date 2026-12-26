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

/**
 * Code compiled with `enableTemplateSourceLocations` calls `hasAttribute` on each element before
 * it sets `data-ng-source-location`, which NativeScript's renderer stores as a view property.
 * `registerElement` accepts any class, so the shim wraps `@nativescript/angular`'s
 * `ViewUtil.createView`, which creates every element a template does, rather than `ViewBase`.
 * One line, so the entry's line numbers stay those of its source map.
 */
export const ELEMENT_HAS_ATTRIBUTE_SHIM = `import * as __nsNgAngular from '@nativescript/angular';
(function (proto) {
  var patched = Symbol.for('@nativescript/vite-angular:createView.hasAttribute');
  var createView = proto && proto.createView;
  if (typeof createView !== 'function' || createView[patched]) return;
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
})(__nsNgAngular.ɵViewUtil && __nsNgAngular.ɵViewUtil.ViewUtil && __nsNgAngular.ɵViewUtil.ViewUtil.prototype);`
  .split('\n')
  .map((line) => line.trim())
  .join(' ');

/**
 * Template source locations on request of a dev tool. `tsconfig` is the getter to give Analog:
 * the app's tsconfig unless a request came first, in which case a tsconfig that extends it with
 * `enableTemplateSourceLocations`, if TypeScript reads both as the same program. Only then does
 * the plugin add `ELEMENT_HAS_ATTRIBUTE_SHIM` to the app entry. Meant for the HMR dev server only.
 */
export function angularTemplateSourceLocations(options: { tsconfig: string; projectRoot: string }): {
  tsconfig: () => string;
  plugin: Plugin & { api: TemplateSourceLocationsApi };
} {
  let requested = false;
  // Requests close once Vite filters the plugins or Analog reads its tsconfig, whichever is first,
  // so the compile and the shim never disagree.
  let closed = false;
  let compiledWith: string | undefined;
  const tsconfig = () => {
    closed = true;
    return (compiledWith ??=
      (requested && templateSourceLocationsTsconfig(options.tsconfig, options.projectRoot)) || options.tsconfig);
  };
  let entryFile: string | undefined;
  return {
    tsconfig,
    plugin: {
      name: TEMPLATE_SOURCE_LOCATIONS_PLUGIN,
      // Evaluated after the dependency configs ran: without a request Vite drops the plugin.
      apply(_config, { command }) {
        closed = true;
        return command === 'serve' && requested;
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
        return { code: ELEMENT_HAS_ATTRIBUTE_SHIM + source, map: null };
      },
    },
  };
}
