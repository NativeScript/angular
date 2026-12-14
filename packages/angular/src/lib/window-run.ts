import { ApplicationRef, ComponentRef, NgModuleRef, PlatformRef, Type } from '@angular/core';
import { Application, Color, LaunchEventData, removeTaggedAdditionalCSS, TextView, View } from '@nativescript/core';
import { AppHostView } from './app-host-view';
import { postAngularBootstrap$, preAngularDisposal$ } from './app-events';
import type { AppLaunchView } from './application';
import { addApplicationListener, runSynchronously } from './bootstrap-sync';
import { NgModuleReason, NsNgApplicationInfo, NsNgWindowInfo, nsngRegistry } from './dev-api';
import { BootstrapContext } from './platform-nativescript';
import { createRunPlatform, runInitialize, whenReady } from './run-hooks';
import { APP_ROOT_VIEW, NATIVESCRIPT_ROOT_MODULE_ID } from './tokens';
import { NativeScriptDebug } from './trace';
import type { NativeWindow, WindowContentRequest } from '@nativescript/core';
import { bindHostToWindow, getWindowApi, NativeWindowHost } from './window';

/**
 * What `runNativeScriptAngularApp`'s `window` callback receives for each window that needs content.
 *
 * It is a `BootstrapContext`, so it can be handed to `bootstrapApplication` / `createApplication`
 * as is to create an application for this window only.
 */
export interface NativeScriptWindowContext extends BootstrapContext {
  readonly platformRef: PlatformRef;
  /** The application created by the `application` option, if one is configured. */
  readonly appRef: ApplicationRef | undefined;
  /** The window asking for content. `null` on cores without NativeWindow, where the app has one window. */
  readonly window: NativeWindow | null;
  /** The view to bootstrap the window's root component into. */
  readonly host: AppHostView;
  /** Directives to apply to the root component's host. Pass them through unchanged. */
  readonly directives: Type<unknown>[];
  readonly isPrimary: boolean;
  /** Data the window was opened with: NSUserActivity.userInfo on iOS, intent extras on Android. */
  readonly data: Record<string, any> | undefined;
  /** The raw content request from core, when there is one. */
  readonly request: WindowContentRequest | undefined;
  readonly reason: NgModuleReason;
}

/**
 * What a `window` callback returns:
 * - a `ComponentRef`: the window's root component, usually bootstrapped into the shared `appRef`. Only the component is destroyed with the window.
 * - an `ApplicationRef` / `NgModuleRef`: an application of its own for this window, destroyed with the window.
 * - `null` / `undefined`: the window is not handled here.
 */
export type NativeScriptWindowBootstrap =
  | ComponentRef<unknown>
  | ApplicationRef
  | NgModuleRef<unknown>
  | null
  | undefined;

export interface WindowAppRunOptions {
  /**
   * Runs one-time setup (SDKs and the like) once per JS context, before the platform and any
   * application are created: at core's `ready` event, so also on a launch that opens no window.
   * An HMR reboot does not run it again. A returned promise is not awaited.
   */
  initialize?: () => void;
  /**
   * Creates the platform every application shares, before the first application. Defaults to
   * `platformNativeScript()`. Called again after the platform was destroyed (an HMR reboot does that).
   */
  platform?: () => PlatformRef;
  /**
   * Creates an application shared by every window, when the first window asks for content.
   * Handed to the `window` callback as `appRef`.
   */
  application?: (context: {
    platformRef: PlatformRef;
    reason: NgModuleReason;
  }) => ApplicationRef | Promise<ApplicationRef>;
  /** Creates the content of a window. Called for every window that needs content, the first included. */
  window?: (context: NativeScriptWindowContext) => NativeScriptWindowBootstrap | Promise<NativeScriptWindowBootstrap>;
  /** Shown in a window while its bootstrap is asynchronous. */
  launchView?: (reason: NgModuleReason) => AppLaunchView;
  embedded?: boolean;
}

interface WindowEntry {
  readonly key: string;
  readonly window: NativeWindow | null;
  readonly componentRef: ComponentRef<unknown> | null;
  readonly ref: ApplicationRef | NgModuleRef<unknown> | null;
  /** Whether `ref` is an application of this window alone. */
  readonly ownsRef: boolean;
  destroyed: boolean;
}

/** Key of the single window on cores without NativeWindow. */
const LEGACY_WINDOW_KEY = '';

function windowKey(window: NativeWindow | null) {
  return window?.id ?? LEGACY_WINDOW_KEY;
}

function hostRoot(view: View | null | undefined): View | null {
  if (view instanceof AppHostView) {
    return view.content ?? null;
  }
  return view ?? null;
}

function errorView(error: Error) {
  const view = new TextView();
  view.text = `${error?.message}\n\n${error?.stack}`;
  view.color = new Color('red');
  return view;
}

/** Content is known synchronously: a view, or `undefined` when the window is not handled here. */
type SyncContent = { done: true; content: View | undefined } | { done: false };

export function runWindowsApp(options: WindowAppRunOptions) {
  if (options.embedded) {
    throw new Error('runNativeScriptAngularApp: `embedded` is not supported with `window`. Use `appModuleBootstrap`.');
  }
  const createWindow = options.window;
  if (!createWindow) {
    throw new Error('runNativeScriptAngularApp: `window` is required.');
  }
  const windowApi = getWindowApi();
  const entries = new Map<string, WindowEntry>();
  const inFlight = new Set<Promise<unknown>>();
  let lastError: unknown;
  let platformRef: PlatformRef | null = null;
  let shared: ApplicationRef | null = null;
  let sharedPending: Promise<ApplicationRef> | null = null;
  /** Bumped by every teardown; asynchronous bootstraps started before it are discarded. */
  let generation = 0;
  let previousResolver: ReturnType<NonNullable<typeof windowApi>['getWindowContentResolver']> = null;
  // Whether core still owes the legacy `launch` event to the next window asking for content.
  // The first window keeps going through `launch`: a resolver that answers for it would stop
  // `launch` from firing, and other code may still listen to it.
  let launchPending = !Application.hasLaunched();
  let launchRequest: WindowContentRequest | undefined;

  const track = <P extends Promise<unknown>>(promise: P): P => {
    inFlight.add(promise);
    promise.then(
      () => inFlight.delete(promise),
      () => inFlight.delete(promise),
    );
    return promise;
  };

  const ensurePlatform = () => {
    if (!platformRef || platformRef.destroyed) {
      platformRef = createRunPlatform(options.platform);
    }
    return platformRef;
  };

  /** One-time setup, then the platform, before any application. */
  const prepare = () => {
    runInitialize(options.initialize);
    ensurePlatform();
  };

  const removeStylesOnDestroy = (ref: ApplicationRef | NgModuleRef<unknown>) => {
    const styleTag = ref.injector.get(NATIVESCRIPT_ROOT_MODULE_ID, null);
    if (styleTag != null) {
      ref.onDestroy(() => removeTaggedAdditionalCSS(styleTag));
    }
  };

  const ensureShared = (reason: NgModuleReason): ApplicationRef | Promise<ApplicationRef> | null => {
    if (!options.application) {
      return null;
    }
    if (shared && !shared.destroyed) {
      return shared;
    }
    if (!sharedPending) {
      const gen = generation;
      const pending: Promise<ApplicationRef> = track(
        Promise.resolve(options.application({ platformRef: ensurePlatform(), reason })).then((app) => {
          if (gen !== generation) {
            app.destroy();
            throw new Error('The application was created after the run it belongs to was disposed.');
          }
          if (sharedPending === pending) {
            sharedPending = null;
          }
          shared = app;
          removeStylesOnDestroy(app);
          // Destroyed from outside (for example once it is no longer needed after a background
          // launch): the next window creates it again.
          app.onDestroy(() => {
            if (shared === app) {
              shared = null;
            }
          });
          postAngularBootstrap$.next({ moduleType: 'shared', reference: app, reason });
          return app;
        }),
      );
      sharedPending = pending;
      pending.catch((err) => {
        if (sharedPending === pending) {
          sharedPending = null;
        }
        lastError = err;
      });
    }
    return sharedPending;
  };

  /** Drops an entry whose component or application was destroyed. */
  const forgetEntry = (entry: WindowEntry) => {
    entry.destroyed = true;
    if (entries.get(entry.key) === entry) {
      entries.delete(entry.key);
    }
  };

  const destroyEntry = (entry: WindowEntry | undefined, reason: NgModuleReason) => {
    if (!entry || entry.destroyed) {
      return;
    }
    forgetEntry(entry);
    if (entry.ownsRef && entry.ref) {
      preAngularDisposal$.next({ moduleType: 'window', reference: entry.ref, reason });
      if (!(entry.ref instanceof ApplicationRef && entry.ref.destroyed)) {
        entry.ref.destroy();
      }
    } else {
      entry.componentRef?.destroy();
    }
  };

  const createEntry = (window: NativeWindow | null, result: NonNullable<NativeScriptWindowBootstrap>): WindowEntry => {
    const key = windowKey(window);
    let entry: WindowEntry;
    if (result instanceof ApplicationRef || result instanceof NgModuleRef) {
      const ownsRef = result !== shared;
      entry = {
        key,
        window,
        ref: result,
        componentRef: result instanceof ApplicationRef ? (result.components[0] ?? null) : null,
        ownsRef,
        destroyed: false,
      };
      if (ownsRef) {
        removeStylesOnDestroy(result);
      }
      result.onDestroy(() => forgetEntry(entry));
    } else {
      entry = {
        key,
        window,
        ref: result.injector.get(ApplicationRef, null),
        componentRef: result,
        ownsRef: false,
        destroyed: false,
      };
      result.onDestroy(() => forgetEntry(entry));
    }
    return entry;
  };

  const contentOf = (entry: WindowEntry): View | null => {
    if (entry.componentRef) {
      return hostRoot(entry.componentRef.location.nativeElement);
    }
    return entry.ref ? hostRoot(entry.ref.injector.get(APP_ROOT_VIEW, null)) : null;
  };

  const install = (window: NativeWindow | null, content: View) => {
    if (window) {
      if (window.state === 'closed') {
        return;
      }
      window.rootView?._closeAllModalViewsInternal();
      window.setContent(content);
    } else {
      Application.getRootView()?._closeAllModalViewsInternal();
      Application.resetRootView({ create: () => content });
    }
  };

  /**
   * Runs the `window` callback for a window.
   * @returns the window content when it is known synchronously, `null` when it will be set
   * later, `undefined` when the window is not handled here.
   */
  const attach = (
    window: NativeWindow | null,
    request: WindowContentRequest | undefined,
    reason: NgModuleReason,
  ): View | null | undefined => {
    destroyEntry(entries.get(windowKey(window)), reason);
    prepare();
    if (window && request) {
      nsngRegistry.windowRequests.set(window.id, request);
    }
    const host = new AppHostView(new Color('white'));
    if (window) {
      bindHostToWindow(host, window);
    }
    const gen = generation;
    const work: Promise<View | undefined> = track(
      Promise.resolve(ensureShared(reason))
        .then((appRef) => {
          if (gen !== generation) {
            return undefined;
          }
          const context: NativeScriptWindowContext = {
            platformRef: ensurePlatform(),
            appRef: appRef ?? undefined,
            window,
            host,
            directives: [NativeWindowHost],
            isPrimary: request?.isPrimary ?? window?.isPrimary ?? true,
            data: request?.data,
            request,
            reason,
          };
          return createWindow(context);
        })
        .then((result): View | undefined => {
          if (!result) {
            return undefined;
          }
          const entry = createEntry(window, result);
          if (gen !== generation) {
            destroyEntry(entry, reason);
            return undefined;
          }
          entries.set(entry.key, entry);
          const content = contentOf(entry);
          if (!content) {
            NativeScriptDebug.bootstrapLogError(
              'The window bootstrap produced no view. Bootstrap the root component into `host`.',
            );
          }
          if (entry.ownsRef && entry.ref) {
            postAngularBootstrap$.next({ moduleType: 'window', reference: entry.ref, reason });
          }
          nsngRegistry.emit('bootstrapped', { reason, ref: entry.componentRef ?? entry.ref, window });
          nsngRegistry.emit('windowAttached', { window, componentRef: entry.componentRef, ref: entry.ref });
          return content ?? undefined;
        })
        .catch((err) => {
          lastError = err;
          NativeScriptDebug.bootstrapLogError(`Error bootstrapping window:\n${err?.message}\n\n${err?.stack}`);
          nsngRegistry.emit('bootstrapFailed', { reason, error: err, window });
          return errorView(err);
        }),
    );

    let sync = { done: false } as SyncContent;
    runSynchronously(() => work.then((content) => (sync = { done: true, content })));
    if (sync.done) {
      return sync.content;
    }

    const launchView = options.launchView?.(reason);
    if (launchView?.startAnimation) {
      setTimeout(() => launchView.startAnimation());
    }
    work.then(async (content) => {
      if (!content || gen !== generation) {
        return;
      }
      if (launchView?.cleanup) {
        await launchView.cleanup().catch(() => undefined);
      }
      if (gen === generation) {
        install(window, content);
      }
    });
    return launchView ?? null;
  };

  const resolver = (request: WindowContentRequest) => {
    if (launchPending) {
      launchPending = false;
      launchRequest = request;
      return undefined;
    }
    const content = attach(request.window, request, 'applaunch');
    if (content !== undefined) {
      return content;
    }
    return previousResolver ? previousResolver(request) : undefined;
  };

  const onLaunch = (args: LaunchEventData) => {
    launchPending = false;
    const request = launchRequest;
    launchRequest = undefined;
    const window = request?.window ?? windowApi?.primaryWindow ?? null;
    const content = attach(window, request, 'applaunch');
    if (content !== undefined) {
      args.root = content;
    }
  };

  const disposeModules = (reason: NgModuleReason) => {
    generation++;
    [...entries.values()].forEach((entry) => destroyEntry(entry, reason));
    sharedPending = null;
    const app = shared;
    shared = null;
    if (app && !app.destroyed) {
      preAngularDisposal$.next({ moduleType: 'shared', reference: app, reason });
      app.destroy();
    }
  };

  const disposePlatform = (reason: NgModuleReason) => {
    const ref = platformRef;
    platformRef = null;
    if (ref && !ref.destroyed) {
      preAngularDisposal$.next({ moduleType: 'platform', reference: ref, reason });
      ref.destroy();
    }
  };

  const onExit = () => {
    disposeModules('appexit');
    // Cores that re-arm `launch` on exit offer it to the next first window again.
    if (windowApi && 'notifyExit' in windowApi) {
      launchPending = true;
    }
  };

  const onWindowClose = (args: { window: NativeWindow }) => {
    nsngRegistry.windowRequests.delete(args.window.id);
    const entry = entries.get(windowKey(args.window));
    if (entry) {
      destroyEntry(entry, 'windowclose');
      nsngRegistry.emit('windowClosed', { window: entry.window, componentRef: entry.componentRef, ref: entry.ref });
    }
  };

  const bootstrap = (reason: NgModuleReason) => {
    const windows: (NativeWindow | null)[] = windowApi
      ? windowApi.getWindows().filter((w) => w.state !== 'closed')
      : Application.hasLaunched()
        ? [null]
        : [];
    for (const window of windows) {
      const request =
        (window && nsngRegistry.windowRequests.get(window.id)) ||
        (window ? { window, isPrimary: window.isPrimary } : undefined);
      const content = attach(window, request, reason);
      if (content) {
        install(window, content);
      }
    }
  };

  const removers: (() => void)[] = [];
  const { hot } = nsngRegistry.register({
    disposeModules,
    disposePlatform,
    bootstrap,
    detach: () => {
      removers.splice(0).forEach((remove) => remove());
      if (windowApi && windowApi.getWindowContentResolver() === resolver) {
        windowApi.setWindowContentResolver(previousResolver);
      }
    },
    settled: async () => {
      while (inFlight.size) {
        await Promise.all([...inFlight].map((p) => p.catch(() => undefined)));
      }
      return lastError === undefined ? {} : { error: lastError };
    },
    applications: () => {
      const apps: NsNgApplicationInfo[] = [];
      if (shared) {
        apps.push({ role: 'shared', ref: shared });
      }
      entries.forEach((entry) => {
        if (entry.ownsRef && entry.ref) {
          apps.push({ role: 'window', ref: entry.ref });
        }
      });
      return apps;
    },
    windows: () =>
      [...entries.values()].map(
        (entry): NsNgWindowInfo => ({ window: entry.window, componentRef: entry.componentRef, ref: entry.ref }),
      ),
  });
  const reason: NgModuleReason = hot ? 'hotreload' : 'applaunch';

  removers.push(whenReady(() => runInitialize(options.initialize)));
  if (windowApi) {
    previousResolver = windowApi.getWindowContentResolver();
    windowApi.setWindowContentResolver(resolver);
    removers.push(addApplicationListener(windowApi.windowCloseEvent, onWindowClose));
  }
  removers.push(addApplicationListener(Application.launchEvent, onLaunch));
  removers.push(addApplicationListener(Application.exitEvent, onExit));

  if (Application.hasLaunched()) {
    bootstrap(reason);
  } else {
    Application.run();
  }
}
