/**
 * `@nativescript/vite-angular/runtime`: device side, dev only. The dev server makes the app
 * entry import this module as its HMR boundary (see `flavor.ts`), so it loads only under HMR
 * and never in a release build. It drives `@nativescript/angular` through its `nsng`
 * development API.
 *
 * Internal: everything here is for the dev server and can change or go away in any release.
 * Apps handle HMR with Vite's `import.meta.hot` or with `nsng`, never with this module.
 *
 * @packageDocumentation
 * @internal
 */
// Publishes `nsng` when it is evaluated. The entry boundary imports this module before the app
// code does, so nothing else guarantees that order. Has to be a re-export: `@nativescript/angular`
// is marked side-effect free, so the dependency pre-bundle drops a bare or unused import of it.
export { runNativeScriptAngularApp as ɵrunNativeScriptAngularApp } from '@nativescript/angular';
import { hmrWarn } from './log.js';
import { devApi, NSNG_API_VERSION } from './nsng.js';
import { HmrReboots, type HmrRebootHook, type HmrRebootResult, type HmrRebootWindow } from './reboot.js';

export type { HmrRebootHook, HmrRebootResult, HmrRebootWindow };

const api = devApi();
const reboots = api ? new HmrReboots(api) : null;

if (!api) {
  hmrWarn(
    `globalThis.nsng (API version ${NSNG_API_VERSION}) is missing: update @nativescript/angular to a version with the nsng development API.`,
  );
}

/** @internal Entry boundary `dispose`: the dev client is about to evaluate the app entry again. */
export function prepareHmrReboot(): void {
  reboots?.prepare();
}

/** @internal Entry boundary `settled`: resolves once the rebooted app restored its state, or to `{ error }`. */
export function whenHmrRebootSettled(): Promise<HmrRebootResult> {
  return reboots?.settled() ?? Promise.resolve();
}

/**
 * @internal Carries state across HMR reboots of the app. Hooks are keyed by `name`, so code that
 * runs again on every reboot can add its hook each time. Returns a function that removes the hook.
 */
export function addHmrRebootHook(hook: HmrRebootHook): () => void {
  return reboots?.addHook(hook) ?? (() => undefined);
}

/** @internal */
export interface ExperimentalHmrRestorationOptions {
  /** Navigate the rebooted app back to the route each window was on. */
  route?: boolean;
  /** Reopen the component dialogs that were open, with their edited classes. */
  dialog?: boolean;
}

const enabledRestorations = new Set<keyof ExperimentalHmrRestorationOptions>();
let restorationsLoaded: Promise<void> = Promise.resolve();

/**
 * @internal Loads the opt-in restorations of `angularConfig`'s `experimentalHMRRouteReplay` and
 * `experimentalHMRDialogRestoration`, which the dev server enables from the app entry. Every
 * reboot evaluates the entry again, so each restoration is added once.
 */
export function enableExperimentalHmrRestoration(options: ExperimentalHmrRestorationOptions): Promise<void> {
  const load = (name: keyof ExperimentalHmrRestorationOptions, hook: () => Promise<HmrRebootHook>) => {
    if (!options[name] || enabledRestorations.has(name)) return;
    enabledRestorations.add(name);
    // Chained so hooks are added in this order whichever module loads first: restores run in
    // that order, and dialogs reopen on top of the restored route.
    restorationsLoaded = restorationsLoaded
      .then(hook)
      .then(addHmrRebootHook)
      .then(
        () => undefined,
        (error) => hmrWarn(`Could not load the experimental HMR ${name} restoration.`, error),
      );
  };
  load('route', async () => (await import('./experimental/route.js')).routeRestoration);
  load('dialog', async () => (await import('./experimental/dialog.js')).dialogRestoration);
  return restorationsLoaded;
}
