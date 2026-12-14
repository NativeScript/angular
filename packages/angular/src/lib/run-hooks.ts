import { PlatformRef } from '@angular/core';
import { Application } from '@nativescript/core';
import { addApplicationListener } from './bootstrap-sync';
import { nsngRegistry } from './dev-api';
import { platformNativeScript } from './platform-nativescript';
import { getWindowApi } from './window';

/**
 * Calls `callback` at core's `ready` event, which also fires on a launch that opens no window, or
 * right away when it already fired. Returns a function that stops waiting.
 *
 * Cores without NativeWindow have no `ready` event, and an embedded app may bootstrap without it,
 * so the runners also call `runInitialize` before every bootstrap.
 */
export function whenReady(callback: () => void): () => void {
  if (Application.hasLaunched()) {
    callback();
    return () => undefined;
  }
  if (!getWindowApi()) {
    return () => undefined;
  }
  // Registered before `Application.run()`: Android raises `ready` synchronously inside it.
  return addApplicationListener(Application.readyEvent, callback);
}

/** Calls `initialize` once per JS context: an HMR reboot does not call it again. Never awaited. */
export function runInitialize(initialize: (() => void) | undefined) {
  if (!initialize || nsngRegistry.initialized) {
    return;
  }
  nsngRegistry.initialized = true;
  initialize();
}

/** Creates the platform of a run with its `platform` option, or `platformNativeScript()`. */
export function createRunPlatform(platform: (() => PlatformRef) | undefined): PlatformRef {
  const ref = platform ? platform() : platformNativeScript();
  if (!ref || ref.destroyed) {
    throw new Error(
      'runNativeScriptAngularApp: `platform` must return a platform that is not destroyed. ' +
        'Create it inside the callback, which runs again whenever the platform was destroyed (an HMR reboot does that).',
    );
  }
  return ref;
}
