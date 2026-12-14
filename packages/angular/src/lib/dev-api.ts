import {
  ApplicationRef,
  ComponentRef,
  NgModuleRef,
  ɵresetCompiledComponents as resetCompiledComponents,
} from '@angular/core';
import type { NativeWindow, WindowContentRequest } from '@nativescript/core';
import { publishComponentForest } from './component-forest';
import { ExternalStyleLoader, reloadExternalStyles, setExternalStyleLoader } from './external-styles';
import { restyleRootViews } from './window';

export type NgModuleReason = 'hotreload' | 'applaunch' | 'appexit' | 'windowclose';

/** An application this package bootstrapped or was handed, as reported by `nsng`. */
export interface NsNgApplicationInfo {
  /** `main` and `loading` for apps run through `appModuleBootstrap`, `shared` for the `application` option, `window` for an app returned by the `window` callback. */
  readonly role: 'main' | 'loading' | 'shared' | 'window';
  readonly ref: ApplicationRef | NgModuleRef<unknown>;
}

/** A window this package rendered into, as reported by `nsng`. */
export interface NsNgWindowInfo {
  /** `null` on cores without NativeWindow. */
  readonly window: NativeWindow | null;
  readonly componentRef: ComponentRef<unknown> | null;
  /** The application the window's content belongs to. */
  readonly ref: ApplicationRef | NgModuleRef<unknown> | null;
}

export interface NsNgEvents {
  /** Raised before the running apps are torn down by `nsng.dispose()` / `nsng.reboot()`. */
  beforeDispose: { reason: NgModuleReason };
  /** Raised when a main app or a window finished bootstrapping. */
  bootstrapped: {
    reason: NgModuleReason;
    ref: ApplicationRef | NgModuleRef<unknown> | ComponentRef<unknown>;
    window: NativeWindow | null;
  };
  /** Raised when a main app or a window failed to bootstrap. */
  bootstrapFailed: { reason: NgModuleReason; error: unknown; window: NativeWindow | null };
  /** Raised when a window's content was created. */
  windowAttached: NsNgWindowInfo;
  /** Raised when a window's content was destroyed because the window closed. */
  windowClosed: NsNgWindowInfo;
}

export interface NsNgDisposeOptions {
  /** Defaults to `hotreload`. */
  reason?: NgModuleReason;
  /** Defaults to `true`. */
  disposePlatform?: boolean;
}

/**
 * Development-mode API of `@nativescript/angular`, published as `globalThis.nsng`.
 *
 * Meant for bundler integrations and debugging. It is only published when Angular runs in
 * development mode (`ngDevMode`), and none of it is tied to a specific bundler.
 */
export interface NativeScriptAngularDevApi {
  /** Bumped on breaking changes to this interface. */
  readonly apiVersion: 1;

  getApplications(): NsNgApplicationInfo[];
  getWindows(): NsNgWindowInfo[];

  /**
   * Tears down everything the last `runNativeScriptAngularApp()` created and removes its
   * listeners. The next `runNativeScriptAngularApp()` call - a re-evaluated entry module -
   * then bootstraps right away with reason `hotreload`, into the windows that are open.
   * Synchronous and safe to call when nothing runs.
   */
  dispose(options?: NsNgDisposeOptions): void;

  /** Destroys and bootstraps the running app again in place, with the same bootstrap functions. */
  reboot(options?: { disposePlatform?: boolean }): void;

  /**
   * Resolves once the current (or, after `dispose()`, the next) run finished bootstrapping
   * and its applications are stable. Never rejects. Within `timeout` ms: resolves to `{ error }`
   * when no run started or a bootstrap failed or is still pending, and to the bootstrap's result
   * when only the applications are not stable yet.
   */
  whenStable(options?: { timeout?: number }): Promise<{ error?: unknown }>;

  on<K extends keyof NsNgEvents>(event: K, callback: (data: NsNgEvents[K]) => void): () => void;

  /** Re-applies CSS to the root view of every window. */
  refreshStyles(): void;

  /**
   * Sets how external runtime stylesheets are loaded: the URLs a component's
   * `RendererType2.getExternalStyles()` returns, which dev servers emit in place of inline
   * styles so they can update them. Until one is set, those styles are not applied.
   */
  setExternalStyleLoader(loader: ExternalStyleLoader | null): void;

  /**
   * Loads again, through the loader, the external stylesheets of every rendered component
   * that has a URL `matches` accepts; all of them when it is omitted.
   */
  reloadExternalStyles(matches?: (url: string) => boolean): void;
}

/** @internal - what `runNativeScriptAngularApp()` registers for the dev API to drive. */
export interface NsNgRun {
  disposeModules(reason: NgModuleReason): void;
  disposePlatform(reason: NgModuleReason): void;
  bootstrap(reason: NgModuleReason): void;
  /** Removes every listener the run installed. */
  detach(): void;
  /** Resolves when the bootstraps started so far finished. */
  settled(): Promise<{ error?: unknown }>;
  applications(): NsNgApplicationInfo[];
  windows(): NsNgWindowInfo[];
}

type Listener = (data: unknown) => void;

const TIMED_OUT = Symbol('timed out');

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * @internal
 * Survives every run of the entry module: the package itself is not re-evaluated by HMR.
 */
class NsNgRegistry {
  current: NsNgRun | null = null;
  /** Set by `dispose()`, consumed by the next `runNativeScriptAngularApp()`. */
  private hotRerunPending = false;
  private nextRun: Deferred<void> | null = null;
  private listeners = new Map<string, Set<Listener>>();
  /** The content request of each open window, kept across runs to rebuild it on reboot. */
  readonly windowRequests = new Map<string, WindowContentRequest>();
  /** Whether `runNativeScriptAngularApp`'s `initialize` ran in this JS context. */
  initialized = false;

  register(run: NsNgRun): { hot: boolean } {
    let hot = this.hotRerunPending;
    if (this.current) {
      // A re-evaluated entry whose previous run was never disposed.
      hot = true;
      this.disposeCurrent({ reason: 'hotreload' });
    }
    this.hotRerunPending = false;
    this.current = run;
    this.nextRun?.resolve();
    this.nextRun = null;
    return { hot };
  }

  emit<K extends keyof NsNgEvents>(event: K, data: NsNgEvents[K]) {
    this.listeners.get(event)?.forEach((cb) => {
      try {
        cb(data);
      } catch (err) {
        console.error(err);
      }
    });
  }

  on<K extends keyof NsNgEvents>(event: K, callback: (data: NsNgEvents[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(callback as Listener);
    return () => set.delete(callback as Listener);
  }

  dispose(options: NsNgDisposeOptions = {}) {
    this.disposeCurrent(options);
    this.hotRerunPending = true;
  }

  private disposeCurrent(options: NsNgDisposeOptions) {
    const reason = options.reason ?? 'hotreload';
    const run = this.current;
    if (!run) {
      return;
    }
    // Listeners read the run's windows and injectors through getWindows()/getApplications().
    this.emit('beforeDispose', { reason });
    this.current = null;
    run.detach();
    run.disposeModules(reason);
    if (options.disposePlatform ?? true) {
      run.disposePlatform(reason);
    }
    resetCompiledComponents();
  }

  reboot(options: { disposePlatform?: boolean } = {}) {
    const run = this.current;
    if (!run) {
      return;
    }
    this.emit('beforeDispose', { reason: 'hotreload' });
    run.disposeModules('hotreload');
    if (options.disposePlatform) {
      run.disposePlatform('hotreload');
    }
    run.bootstrap('hotreload');
  }

  async whenStable(options: { timeout?: number } = {}): Promise<{ error?: unknown }> {
    const timeout = options.timeout ?? 5000;
    let timer: ReturnType<typeof setTimeout>;
    // One deadline for every wait: an entry module that throws before it calls
    // `runNativeScriptAngularApp()` never registers a run.
    const timedOut = new Promise<typeof TIMED_OUT>(
      (resolve) => (timer = setTimeout(() => resolve(TIMED_OUT), timeout)),
    );
    try {
      if (!this.current && this.hotRerunPending) {
        this.nextRun ??= deferred<void>();
        if ((await Promise.race([this.nextRun.promise, timedOut])) === TIMED_OUT) {
          return { error: new Error(`No app run started within ${timeout}ms of nsng.dispose().`) };
        }
      }
      const run = this.current;
      if (!run) {
        return {};
      }
      const result = await Promise.race([run.settled(), timedOut]);
      if (result === TIMED_OUT) {
        return { error: new Error(`The app did not finish bootstrapping within ${timeout}ms.`) };
      }
      const stable = run
        .applications()
        .map((app) =>
          (app.ref instanceof ApplicationRef ? app.ref : app.ref.injector.get(ApplicationRef)).whenStable(),
        );
      await Promise.race([Promise.all(stable), timedOut]);
      return result;
    } catch (error) {
      return { error };
    } finally {
      clearTimeout(timer);
    }
  }

  refreshStyles() {
    restyleRootViews();
  }
}

/** @internal */
export const nsngRegistry = new NsNgRegistry();

/** @internal */
export function isDevMode() {
  return typeof ngDevMode === 'undefined' || !!ngDevMode;
}

let published = false;

/**
 * @internal
 * Publishes `globalThis.nsng` and the legacy webpack HMR globals. Development mode only.
 */
export function publishDevApi() {
  if (published || !isDevMode()) {
    return;
  }
  published = true;
  const g = global as any;
  const api: NativeScriptAngularDevApi = {
    apiVersion: 1,
    getApplications: () => nsngRegistry.current?.applications() ?? [],
    getWindows: () => nsngRegistry.current?.windows() ?? [],
    dispose: (options) => nsngRegistry.dispose(options),
    reboot: (options) => nsngRegistry.reboot(options),
    whenStable: (options) => nsngRegistry.whenStable(options),
    on: (event, callback) => nsngRegistry.on(event, callback),
    refreshStyles: () => nsngRegistry.refreshStyles(),
    setExternalStyleLoader,
    reloadExternalStyles,
  };
  if (g.nsng && g.nsng !== api) {
    console.warn('[@nativescript/angular] globalThis.nsng was already defined. Is @nativescript/angular loaded twice?');
  }
  g.nsng = api;

  // Called by @nativescript/webpack's angular-hot-loader and older integrations.
  // Kept for them; new integrations use `nsng`.
  g.__cleanup_ng_hot__ = () => nsngRegistry.dispose({ reason: 'hotreload' });
  g.__reboot_ng_modules__ = (shouldDisposePlatform = false) =>
    nsngRegistry.reboot({ disposePlatform: shouldDisposePlatform });
  g.__dispose_app_ng_modules__ = () => nsngRegistry.current?.disposeModules('hotreload');
  g.__dispose_app_ng_platform__ = () => nsngRegistry.current?.disposePlatform('hotreload');
  g.__bootstrap_app_ng_modules__ = () => nsngRegistry.current?.bootstrap('hotreload');

  // Core calls this on livesync. Its default reloads the page, which would bypass Angular:
  // every other change is applied by re-running the entry module.
  g.__onLiveSyncCore = () => nsngRegistry.refreshStyles();

  publishComponentForest();
}
