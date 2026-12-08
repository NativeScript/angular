import { registerFrameworkFlavor } from '@nativescript/vite/framework';
import { isAnalogNoise } from './config/analog-warnings.js';
import { verifyAngularComponentOutput } from './hmr/compile-check.js';
import { ANGULAR_COMPONENT_UPDATE_EVENT } from './hmr/hmr-payload-rules.js';

/** Module the app entry imports its soft-reboot hooks from under HMR (`runtime/index.ts`). */
export const ANGULAR_RUNTIME_MODULE = '@nativescript/vite-angular/runtime';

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
  // On watch-mode rebuilds the Angular compiler may not re-emit ɵfac for cached files, so the
  // JIT compiler must be available in dev as a fallback for TypeScript's `__decorate` output.
  bootImports: ({ isDevMode }) =>
    isDevMode
      ? "import { publishFacade as __nsPublishAngularCompilerFacade } from '@angular/compiler';\n__nsPublishAngularCompilerFacade(globalThis);\n"
      : '',
  suppressLog: isAnalogNoise,
});
