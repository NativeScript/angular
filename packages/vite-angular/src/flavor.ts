import { registerFrameworkFlavor } from '@nativescript/vite/framework';
import { verifyAngularComponentOutput } from './hmr/compile-check.js';
import { ANGULAR_COMPONENT_UPDATE_EVENT } from './hmr/hmr-payload-rules.js';

/** Module the app entry imports its soft-reboot hooks from under HMR (`runtime/index.ts`). */
export const ANGULAR_RUNTIME_MODULE = '@nativescript/vite-angular/runtime';

/**
 * Code compiled with `enableTemplateSourceLocations` calls `hasAttribute` on each element before
 * it sets `data-ng-source-location`, which NativeScript's renderer stores as a view property.
 * On ViewBase: templates also create elements that are not Views (`Span`, `ActionItem`).
 */
export const VIEW_HAS_ATTRIBUTE_SHIM = `import { ViewBase as __nsNgViewBase } from '@nativescript/core';
if (typeof __nsNgViewBase.prototype.hasAttribute !== 'function') {
  Object.defineProperty(__nsNgViewBase.prototype, 'hasAttribute', {
    configurable: true,
    writable: true,
    value: function hasAttribute(name) { return this[name] != null; },
  });
}
`;

/**
 * Registers the flavor with `@nativescript/vite`, again on each call. `templateSourceLocations`
 * must match whether the app is compiled with `enableTemplateSourceLocations`.
 */
export function registerAngularFlavor({ templateSourceLocations = false } = {}): void {
  registerFrameworkFlavor({
    flavor: 'angular',
    server: {
      flavor: 'angular',
      // Analog serves recompiled component metadata at `<importer dir>/@ng/component?c=<id>&t=<ts>`;
      // each `t` is a distinct recompile.
      volatilePatterns: () => ['/@ng/component'],
      entryBoundary: { module: ANGULAR_RUNTIME_MODULE, dispose: 'prepareHmrReboot', settled: 'whenHmrRebootSettled' },
      verifyTransform: (module) => verifyAngularComponentOutput(module),
      gatedEvents: [ANGULAR_COMPONENT_UPDATE_EVENT],
    },
    bootImports: ({ hmrActive }) => (templateSourceLocations && hmrActive ? VIEW_HAS_ATTRIBUTE_SHIM : ''),
  });
}

registerAngularFlavor();
