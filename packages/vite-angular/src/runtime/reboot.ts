import { type Injector, ɵresetCompiledComponents as resetCompiledComponents } from '@angular/core';
import type { NativeScriptAngularDevApi, NsNgEvents } from '@nativescript/angular';
import { Application, type View } from '@nativescript/core';
import { captureDialogs, restoreDialogs } from './dialog.js';
import { hmrWarn } from './log.js';
import { captureRoute, restoreRoute } from './route.js';

/** Resolved value of a settled reboot: `{ error }` when the rebooted app failed to bootstrap. */
export type HmrRebootResult = void | { error: unknown };

type BootstrappedRef = NsNgEvents['bootstrapped']['ref'];
type EventWindow = NsNgEvents['bootstrapped']['window'];

/** Bounds a restore, so a navigation or dialog that never settles can't stall the dev client. */
const RESTORE_TIMEOUT_MS = 10000;

const PRIMARY = 'primary';

/** An app run without the `window` option reports its window as `null` on some events and the primary window on others. */
function windowKey(window: EventWindow): string {
  return !window || window.isPrimary ? PRIMARY : window.id;
}

function rootViewOf(window: EventWindow): () => View | null | undefined {
  return () => (window ? window.rootView : Application.getRootView());
}

interface Reboot {
  /** Whether the re-evaluated entry started a new run, which disposed the running one. */
  disposed: boolean;
  /** Resolves once the rebooted app restored its state, or to `{ error }` if it failed to bootstrap. */
  done: Promise<HmrRebootResult>;
  finish(result: HmrRebootResult): void;
}

function createReboot(): Reboot {
  let finish!: (result: HmrRebootResult) => void;
  const done = new Promise<HmrRebootResult>((resolve) => (finish = resolve));
  return { disposed: false, done, finish };
}

/**
 * Carries the route and open dialogs of every window across an entry-module reboot, through
 * `nsng` events. The re-evaluated entry's `runNativeScriptAngularApp()` disposes the running
 * app itself, so an entry that fails to evaluate leaves it running.
 */
export class HmrReboots {
  private current: Reboot | null = null;

  constructor(private readonly api: NativeScriptAngularDevApi) {
    api.on('beforeDispose', ({ reason }) => reason === 'hotreload' && this.beforeDispose());
    api.on('bootstrapped', (event) => event.reason === 'hotreload' && this.bootstrapped(event));
    api.on('bootstrapFailed', ({ reason, error }) => reason === 'hotreload' && this.current?.finish({ error }));
  }

  /** Before the dev client evaluates the entry again. */
  prepare(): void {
    this.current = createReboot();
    // The entry's components get their ids while it evaluates, before its new run disposes
    // the running app and resets them; ids left from that app would collide (NG0912).
    resetCompiledComponents();
  }

  /** After the dev client evaluated the entry again. Never rejects. */
  async settled(): Promise<HmrRebootResult> {
    // Kept until the next prepare(): the rebooted app reports its bootstrap after this call.
    const reboot = this.current;
    if (!reboot?.disposed) {
      // The entry never reached runNativeScriptAngularApp(): the running app is untouched.
      return;
    }
    const stable = this.api
      .whenStable()
      .then((result): Promise<HmrRebootResult> | HmrRebootResult =>
        result.error ? { error: result.error } : reboot.done,
      );
    return Promise.race([reboot.done, stable]);
  }

  private beforeDispose(): void {
    if (this.current) {
      this.current.disposed = true;
    }
    // A run whose bootstrap failed has no windows; the last good state is kept for the next one.
    for (const { window, ref } of this.api.getWindows()) {
      if (!ref) {
        continue;
      }
      const key = windowKey(window);
      this.guard('save the route', () => captureRoute(key, ref.injector));
      this.guard('save the open dialogs', () => captureDialogs(key, ref.injector));
    }
  }

  private bootstrapped({ ref, window }: { ref: BootstrappedRef; window: EventWindow }): void {
    const reboot = this.current;
    const injector: Injector = ref.injector;
    const key = windowKey(window);
    const restored = Promise.all([
      restoreRoute(key, injector).catch((error) => hmrWarn('Could not restore the route.', error)),
      restoreDialogs(key, injector, rootViewOf(window)).catch((error) =>
        hmrWarn('Could not reopen the dialogs.', error),
      ),
    ]);
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, RESTORE_TIMEOUT_MS)));
    void Promise.race([restored, timeout]).then(() => {
      clearTimeout(timer);
      reboot?.finish();
    });
  }

  private guard(what: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      hmrWarn(`Could not ${what} before the reboot.`, error);
    }
  }
}
