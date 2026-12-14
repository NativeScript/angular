/**
 * `@nativescript/vite-angular/runtime`: device side, dev only. The dev server makes the app
 * entry import this module as its HMR boundary (see `flavor.ts`), so it loads only under HMR
 * and never in a release build. It drives `@nativescript/angular` through its `nsng`
 * development API: route and dialog restore across reboots, and external component styles.
 */
import { hmrWarn } from './log.js';
import { devApi, NSNG_API_VERSION } from './nsng.js';
import { HmrReboots, type HmrRebootResult } from './reboot.js';
import { installExternalStyles } from './styles.js';

export type { HmrRebootResult };

// `@nativescript/angular` publishes `nsng` when it is evaluated, which is before this module.
const api = devApi();
const reboots = api ? new HmrReboots(api) : null;

if (api) {
  installExternalStyles(api, import.meta.url);
} else {
  hmrWarn(
    `globalThis.nsng (API version ${NSNG_API_VERSION}) is missing: update @nativescript/angular to a version with the nsng development API. HMR reboots will not restore state.`,
  );
}

/** Entry boundary `dispose`: the dev client is about to evaluate the app entry again. */
export function prepareHmrReboot(): void {
  reboots?.prepare();
}

/** Entry boundary `settled`: resolves once the rebooted app restored its state, or to `{ error }`. */
export function whenHmrRebootSettled(): Promise<HmrRebootResult> {
  return reboots?.settled() ?? Promise.resolve();
}
