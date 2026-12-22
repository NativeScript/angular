import { type Injector, ɵresetCompiledComponents as resetCompiledComponents } from '@angular/core';
import type { NativeScriptAngularDevApi, NsNgEvents } from '@nativescript/angular';
import { Application, type View } from '@nativescript/core';
import { hmrWarn } from './log.js';

/** @internal Resolved value of a settled reboot: `{ error }` when the rebooted app failed to bootstrap. */
export type HmrRebootResult = void | { error: unknown };

type EventWindow = NsNgEvents['bootstrapped']['window'];

/** @internal One window of the app being disposed by a reboot, or of the app that replaced it. */
export interface HmrRebootWindow {
  /** Stable across reboots: `'primary'`, or the window's id. */
  key: string;
  window: EventWindow;
  /** The root injector of the window's app. */
  injector: Injector;
  rootView(): View | null | undefined;
}

/**
 * @internal State carried across an HMR reboot. `capture` runs while the old app is still alive, for each of
 * its windows; `restore` runs for each window of the new app once it bootstrapped. Hooks restore one
 * after the other, in the order they were added.
 */
export interface HmrRebootHook {
  name: string;
  capture?(window: HmrRebootWindow): void;
  restore?(window: HmrRebootWindow): Promise<void> | void;
}

/** Bounds the restore, so a navigation or dialog that never settles can't stall the dev client. */
const RESTORE_TIMEOUT_MS = 10000;

const PRIMARY = 'primary';

/** An app run without the `window` option reports its window as `null` on some events and the primary window on others. */
function windowKey(window: EventWindow): string {
  return !window || window.isPrimary ? PRIMARY : window.id;
}

function rebootWindow(window: EventWindow, injector: Injector): HmrRebootWindow {
  return {
    key: windowKey(window),
    window,
    injector,
    rootView: () => (window ? window.rootView : Application.getRootView()),
  };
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
 * Tracks entry-module reboots through `nsng` events, and runs the reboot hooks on them. The
 * re-evaluated entry's `runNativeScriptAngularApp()` disposes the running app itself, so an entry
 * that fails to evaluate leaves it running.
 */
export class HmrReboots {
  private current: Reboot | null = null;
  private readonly hooks: HmrRebootHook[] = [];

  constructor(private readonly api: NativeScriptAngularDevApi) {
    api.on('beforeDispose', ({ reason }) => reason === 'hotreload' && this.beforeDispose());
    api.on('bootstrapped', (event) => event.reason === 'hotreload' && this.bootstrapped(event));
    api.on('bootstrapFailed', ({ reason, error }) => reason === 'hotreload' && this.current?.finish({ error }));
  }

  /** A hook added under a name already in use replaces that hook, in its place. */
  addHook(hook: HmrRebootHook): () => void {
    const existing = this.hooks.findIndex((h) => h.name === hook.name);
    if (existing >= 0) this.hooks[existing] = hook;
    else this.hooks.push(hook);
    return () => {
      const index = this.hooks.indexOf(hook);
      if (index >= 0) this.hooks.splice(index, 1);
    };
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
    // A run whose bootstrap failed has no windows; hooks keep the last good state for the next one.
    for (const { window, ref } of this.api.getWindows()) {
      if (!ref) {
        continue;
      }
      const win = rebootWindow(window, ref.injector);
      for (const hook of [...this.hooks]) {
        try {
          hook.capture?.(win);
        } catch (error) {
          hmrWarn(`${hook.name}: could not save the state before the reboot.`, error);
        }
      }
    }
  }

  private bootstrapped({ ref, window }: NsNgEvents['bootstrapped']): void {
    const reboot = this.current;
    const win = rebootWindow(window, ref.injector);
    const hooks = [...this.hooks];
    const restored = (async () => {
      for (const hook of hooks) {
        try {
          await hook.restore?.(win);
        } catch (error) {
          hmrWarn(`${hook.name}: could not restore the state after the reboot.`, error);
        }
      }
    })();
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, RESTORE_TIMEOUT_MS)));
    void Promise.race([restored, timeout]).then(() => {
      clearTimeout(timer);
      reboot?.finish();
    });
  }
}
