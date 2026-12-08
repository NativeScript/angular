/**
 * `@nativescript/vite-angular/runtime` — device side, dev only. The dev server makes
 * the app entry import this module as its HMR boundary (see `flavor.ts`), so it loads
 * only under HMR and never in a release build. It installs the HMR extension of
 * `@nativescript/angular`: route restore, `preserveOnHmr` dialogs and the modal host
 * that in-place template updates need.
 */
import { ɵsetNativeScriptHmrExtension } from '@nativescript/angular';
import { dialogParticipant, trackDialog } from './dialog.js';
import { shareModalHostProps } from './modal-host.js';
import { hmrStartPath, restoringRoute, routeParticipant } from './route.js';

export { prepareHmrReboot, whenHmrRebootSettled } from '@nativescript/angular';

ɵsetNativeScriptHmrExtension({
  participants: (injector) => [routeParticipant(injector), dialogParticipant(injector)],
  startPath: hmrStartPath,
  restoringRoute,
  dialogOpened: trackDialog,
  shareModalHostProps,
});
