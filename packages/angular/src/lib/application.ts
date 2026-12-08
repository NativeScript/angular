import {
  afterNextRender,
  ApplicationRef,
  EnvironmentProviders,
  Injector,
  NgModuleRef,
  NgZone,
  PlatformRef,
  Provider,
  ɵresetCompiledComponents,
} from '@angular/core';
import { NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';
import {
  Application,
  ApplicationEventData,
  Color,
  LaunchEventData,
  LayoutBase,
  profile,
  removeTaggedAdditionalCSS,
  TextView,
  Utils,
  View,
} from '@nativescript/core';
import { Observable, Subject } from 'rxjs';
import { filter, map, take } from 'rxjs/operators';
import { AppHostView } from './app-host-view';
import { NativeScriptLoadingService } from './loading.service';
import { ɵgetNativeScriptHmrExtension } from './hmr-extension';
import { HmrRebootResult, HmrRebootState, HmrRun } from './hmr-reboot-state';
import { HmrSnapshot, restoreHmrSnapshots, saveHmrSnapshots } from './hmr-snapshots';
import {
  APP_ROOT_VIEW,
  DISABLE_ROOT_VIEW_HANDLING,
  NATIVESCRIPT_HMR_PARTICIPANTS,
  NATIVESCRIPT_ROOT_MODULE_ID,
  NativeScriptHmrParticipant,
} from './tokens';
import { NativeScriptDebug } from './trace';

export interface AppLaunchView extends LayoutBase {
  // called when the animation is to begin
  startAnimation?: () => void;
  // called when bootstrap is complete and cleanup can begin
  // should resolve when animation is completely finished
  cleanup?: () => Promise<any>;

  // do you want to handle setting this as a rootview manually?
  __disable_root_view_handling?: boolean;
}

export function disableRootViewHanding(view: AppLaunchView) {
  view.__disable_root_view_handling = true;
}

export type NgModuleReason = 'hotreload' | 'applaunch' | 'appexit';

export type NgModuleEvent =
  | {
      moduleType: 'main' | 'loading' | string;
      reference: NgModuleRef<unknown> | ApplicationRef;
      reason: NgModuleReason | string;
    }
  | {
      moduleType: 'platform';
      reference: PlatformRef;
      reason: NgModuleReason | string;
    };

export const preAngularDisposal$ = new Subject<NgModuleEvent>();
export const postAngularBootstrap$ = new Subject<NgModuleEvent>();

/**
 * @deprecated
 */
export const onBeforeLivesync: Observable<NgModuleRef<any>> = preAngularDisposal$.pipe(
  filter((v) => v.moduleType === 'main' && v.reason === 'hotreload'),
  map((v) => v.reference as NgModuleRef<any>),
);
/**
 * @deprecated
 */
export const onAfterLivesync: Observable<{
  moduleRef?: NgModuleRef<any>;
  error?: Error;
}> = postAngularBootstrap$.pipe(
  filter((v) => v.moduleType === 'main'),
  map((v) => ({ moduleRef: v.reference as NgModuleRef<any> })),
);
export interface AppRunOptions<T, K> {
  /**
   * Runs when the app is launched or during HMR.
   * May not run immediately if the app was started in background (e.g. push notification)
   * @param reason reason for bootstrap. @see {NgModuleReason}
   * @returns Promise to the bootstrapped NgModuleRef
   */
  appModuleBootstrap: (reason: NgModuleReason) => Promise<NgModuleRef<T> | ApplicationRef>;
  /**
   * Loads a custom NgModule for the loading screen.
   * This loads only if appModuleBootstrap doesn't resolve synchronously (e.g. async APP_INITIALIZER).
   * @param reason reason for bootstrap. @see {NgModuleReason}
   * @returns Promise to the bootstrapped NgModuleRef. Must resolve immediately (no async initialization)
   */
  loadingModule?: (reason: NgModuleReason) => Promise<NgModuleRef<K> | ApplicationRef>;
  /**
   * Simpler than loadingModule, this will show a view while the app is bootstrapping asynchronously.
   * @param reason reason for bootstrap. @see {NgModuleReason}
   * @returns View that will be shown while app boots
   */
  launchView?: (reason: NgModuleReason) => AppLaunchView;
  /**
   * Wether we are running in an embedded context (e.g. embedding NativeScript in an existing app)
   */
  embedded?: boolean;
}

if (import.meta['webpackHot']) {
  import.meta['webpackHot'].decline();
  global.__onLiveSyncCore = () => {
    Application.getRootView()?._onCssStateChange();
    // all other changes are applied by runNativeScriptAngularApp
  };
}

function emitModuleBootstrapEvent<T>(
  ref: NgModuleRef<T> | ApplicationRef,
  name: 'main' | 'loading',
  reason: NgModuleReason,
) {
  postAngularBootstrap$.next({
    moduleType: name,
    reference: ref,
    reason,
  });
}

function destroyRef<T>(ref: NgModuleRef<T> | ApplicationRef, name: 'main' | 'loading', reason: NgModuleReason): void;
function destroyRef(ref: PlatformRef, reason: NgModuleReason): void;
function destroyRef<T>(ref: PlatformRef | ApplicationRef | NgModuleRef<T>, name?: string, reason?: string): void {
  if (ref) {
    if (ref instanceof PlatformRef) {
      preAngularDisposal$.next({
        moduleType: 'platform',
        reference: ref,
        reason: name,
      });
    }
    if (ref instanceof NgModuleRef || ref instanceof ApplicationRef) {
      preAngularDisposal$.next({
        moduleType: name,
        reference: ref,
        reason,
      });
    }
    ref.destroy();
  }
}

function runZoneSyncTask(fn: () => void) {
  if (typeof Zone === 'undefined') {
    return;
  }
  const zone = Zone.current;
  const task = zone.scheduleEventTask(
    'sync_function',
    fn,
    {},
    () => {
      //
    },
    () => {
      //
    },
  );
  try {
    // console.log(task.state);
    task.invoke();
    // zone.runTask(task);
    // console.log(task.state);
  } finally {
    zone.cancelTask(task);
  }
}

function ZoneCanWorkSync() {
  let canRunSync = false;
  runZoneSyncTask(() => {
    Promise.resolve().then(() => (canRunSync = true));
  });
  return canRunSync;
}

/**
 * Tests if global.__drainMicrotaskQueue can be used to drain microtasks
 * Because of Zone.js, even though the native queue might be drained, zone microtasks might not be
 * @param makeTestDrain should it drain the current microtask queue to ensure the queue can be drained
 * @returns if global.__drainMicrotaskQueue can be called
 */
function nativeQueueCanBeDrained(makeTestDrain: boolean) {
  if (typeof (global as any).__drainMicrotaskQueue !== 'function') {
    return false;
  }
  if (!makeTestDrain) {
    return true;
  }
  let canRunSync = false;
  Promise.resolve().then(() => (canRunSync = true));
  (global as any).__drainMicrotaskQueue();
  return canRunSync;
}

/**
 * Runs a function in the most synchronous way possible
 * @param fn function to run
 * @param done function to chain after done
 */
function runSynchronously(fn: () => void, done?: () => void): void {
  if (typeof Zone !== 'undefined' && ZoneCanWorkSync()) {
    runZoneSyncTask(fn);
    done?.();
    return;
  }
  if (nativeQueueCanBeDrained(true)) {
    fn();
    (global as any).__drainMicrotaskQueue();
    done?.();
    return;
  }
  fn();
  if (done) {
    Utils.queueMacrotask(done);
  }
}

export interface ApplicationConfig {
  /**
   * List of providers that should be available to the root component and all its children.
   */
  providers: Array<Provider | EnvironmentProviders>;
}

interface ViteHotContext {
  send(event: string, payload?: unknown): void;
}

type MainRef = NgModuleRef<unknown> | ApplicationRef;

// An app that never settles (e.g. an app-level setInterval) must not stall the dev client's update queue.
const HMR_READY_TIMEOUT_MS = 5000;

function logHmr(message: string, error?: unknown) {
  if (error === undefined) {
    console.warn(`[@nativescript/angular] ${message}`);
  } else {
    console.error(`[@nativescript/angular] ${message}`, error);
  }
}

function readHmrParticipants(ref: MainRef): readonly NativeScriptHmrParticipant[] {
  try {
    const extension = ɵgetNativeScriptHmrExtension();
    return [
      ...(ref.injector.get(NATIVESCRIPT_HMR_PARTICIPANTS, null) ?? []),
      ...(extension?.participants?.(ref.injector) ?? []),
    ];
  } catch (error) {
    logHmr('Could not read the HMR participants.', error);
    return [];
  }
}

/**
 * Resolves once the rebooted app has rendered its initial navigation, or once it is stable
 * when it has no router. Stability alone is not waited for: every in-flight HttpClient request
 * keeps an app unstable, so a slow backend would hold the restore (and the dev client's
 * update queue) until it answers.
 */
async function whenHmrAppReady(ref: MainRef): Promise<boolean> {
  const appRef = ref instanceof ApplicationRef ? ref : ref.injector.get(ApplicationRef);
  const zone = ref.injector.get(NgZone);
  const router = ref.injector.get(Router, null);
  let timer: ReturnType<typeof setTimeout>;
  const ready = await Promise.race([
    appRef.whenStable().then(() => true),
    ...(router ? [whenInitialNavigationRendered(router, ref.injector).then(() => true)] : []),
    // Outside Angular: a pending timer in the Angular zone would itself keep the app unstable.
    new Promise<boolean>((resolve) =>
      zone.runOutsideAngular(() => (timer = setTimeout(() => resolve(false), HMR_READY_TIMEOUT_MS))),
    ),
  ]);
  clearTimeout(timer);
  if (!ready) {
    logHmr(`The app was not ready ${HMR_READY_TIMEOUT_MS}ms after an HMR reboot; restoring HMR state anyway.`);
  }
  return !appRef.destroyed;
}

function whenInitialNavigationRendered(router: Router, injector: Injector): Promise<void> {
  const navigated =
    router.navigated && !router.getCurrentNavigation()
      ? Promise.resolve()
      : new Promise<void>((resolve) =>
          router.events
            .pipe(
              filter((e) => e instanceof NavigationEnd || e instanceof NavigationCancel || e instanceof NavigationError),
              take(1),
            )
            .subscribe(() => resolve()),
        );
  return navigated.then(() => new Promise<void>((resolve) => afterNextRender(() => resolve(), { injector })));
}

// This module is never re-evaluated in a dev session, but the app entry that
// calls runNativeScriptAngularApp is, so this state outlives each app run.
const hmrReboots = new HmrRebootState<MainRef, Map<string, HmrSnapshot>>({
  save: (ref) => saveHmrSnapshots(readHmrParticipants(ref), logHmr),
  whenReady: whenHmrAppReady,
  restore: async (ref, snapshots) => {
    if (snapshots.size) {
      const zone = ref.injector.get(NgZone);
      await restoreHmrSnapshots(readHmrParticipants(ref), snapshots, (fn) => zone.run(fn), logHmr);
    }
  },
  log: logHmr,
});

/**
 * Dev only, called by the dev server's HMR client before it re-imports the app
 * entry: saves the HMR participants' state and tears the running app down so
 * the re-imported entry can bootstrap a new one. A no-op when nothing is running.
 * The saved state is kept until an app bootstraps and restores it, across any
 * number of failed reboots.
 */
export async function prepareHmrReboot(): Promise<void> {
  hmrReboots.prepare();
}

/**
 * Dev only: resolves once the app bootstrapped after {@link prepareHmrReboot}
 * is stable and its HMR participants are restored, or to `{ error }` when that
 * bootstrap failed. Resolves immediately when no reboot is pending. Never rejects.
 */
export function whenHmrRebootSettled(): Promise<HmrRebootResult> {
  return hmrReboots.settled();
}

/**
 * Dev only: asks the dev server to restart the app, for state an HMR
 * participant cannot carry across a reboot. A no-op outside a Vite dev session.
 */
export function requestNativeScriptAppRestart(reason: string): void {
  // Must stay the literal `import.meta.hot`: Vite only injects the hot context for that form.
  const hot = (import.meta as ImportMeta & { hot?: Partial<ViteHotContext> }).hot;
  if (typeof hot?.send === 'function') {
    hot.send('ns:restart', { reason });
  }
}

export function runNativeScriptAngularApp<T, K>(options: AppRunOptions<T, K>) {
  let mainModuleRef: NgModuleRef<T> | ApplicationRef = null;
  let loadingModuleRef: NgModuleRef<K> | ApplicationRef;
  let platformRef: PlatformRef = null;
  let bootstrapId = -1;
  const updatePlatformRef = (moduleRef: NgModuleRef<T | K> | ApplicationRef, reason: NgModuleReason) => {
    const newPlatformRef = moduleRef.injector.get(PlatformRef);
    if (newPlatformRef === platformRef) {
      return;
    }
    destroyRef(platformRef, reason);
    platformRef = newPlatformRef;
    platformRef.onDestroy(() => (platformRef = platformRef === newPlatformRef ? null : platformRef));
  };
  let launchEventDone = true;
  let targetRootView: View = null;
  const setRootView = (ref: NgModuleRef<T | K> | ApplicationRef | View) => {
    if (bootstrapId === -1) {
      // treat edge cases
      return;
    }
    if (ref instanceof NgModuleRef || ref instanceof ApplicationRef) {
      if (ref.injector.get(DISABLE_ROOT_VIEW_HANDLING, false)) {
        return;
      }
    } else {
      if (ref['__disable_root_view_handling']) {
        return;
      }
    }
    Application.getRootView()?._closeAllModalViewsInternal(); // cleanup old rootview
    NativeScriptDebug.bootstrapLog(`Setting RootView ${launchEventDone ? 'outside of' : 'during'} launch event`);
    // TODO: check for leaks when root view isn't properly destroyed
    if (ref instanceof View) {
      if (NativeScriptDebug.isLogEnabled()) {
        NativeScriptDebug.bootstrapLog(`Setting RootView to ${ref}`);
      }
      if (options.embedded) {
        Application.run({ create: () => ref });
      } else if (launchEventDone) {
        Application.resetRootView({ create: () => ref });
      } else {
        targetRootView = ref;
      }
      return;
    }
    const view = ref.injector.get(APP_ROOT_VIEW) as AppHostView | View;
    const newRoot = view instanceof AppHostView ? view.content : view;
    if (NativeScriptDebug.isLogEnabled()) {
      NativeScriptDebug.bootstrapLog(`Setting RootView to ${newRoot}`);
    }
    if (options.embedded) {
      Application.run({ create: () => newRoot });
    } else if (launchEventDone) {
      Application.resetRootView({ create: () => newRoot });
    } else {
      targetRootView = newRoot;
    }
  };
  const showErrorUI = (error: Error) => {
    const message = error.message + '\n\n' + error.stack;
    const errorTextBox = new TextView();
    errorTextBox.text = message;
    errorTextBox.color = new Color('red');
    setRootView(errorTextBox);
  };
  let hmrRun: HmrRun<MainRef> | null = null;
  const bootstrapRoot = (reason: NgModuleReason) => {
    try {
      bootstrapId = Date.now();
      const currentBootstrapId = bootstrapId;
      let bootstrapped = false;
      let onMainBootstrap = () => {
        setRootView(mainModuleRef);
      };
      runSynchronously(
        () =>
          options.appModuleBootstrap(reason).then(
            (ref) => {
              if (currentBootstrapId !== bootstrapId) {
                // this module is old and not needed anymore
                // this may happen when developer uses async app initializer and the user exits the app before this bootstraps
                ref.destroy();
                return;
              }
              mainModuleRef = ref;
              hmrRun?.bootstrapped(ref);

              (ref instanceof ApplicationRef ? ref.components[0] : ref).onDestroy(
                () => (mainModuleRef = mainModuleRef === ref ? null : mainModuleRef),
              );
              updatePlatformRef(ref, reason);
              const styleTag = ref.injector.get(NATIVESCRIPT_ROOT_MODULE_ID);
              (ref instanceof ApplicationRef ? ref.components[0] : ref).onDestroy(() => {
                removeTaggedAdditionalCSS(styleTag);
              });
              bootstrapped = true;
              onMainBootstrap();
              emitModuleBootstrapEvent(ref, 'main', reason);
              // bootstrapped component: (ref as any)._bootstrapComponents[0];
            },
            (err) => {
              bootstrapped = true;
              NativeScriptDebug.bootstrapLogError(`Error bootstrapping app module:\n${err.message}\n\n${err.stack}`);
              showErrorUI(err);
              if (currentBootstrapId === bootstrapId) {
                hmrRun?.failed(err);
              }
              throw err;
            },
          ),
        () => {
          if (currentBootstrapId !== bootstrapId) {
            return;
          }
          if (!bootstrapped) {
            if (options.loadingModule) {
              runSynchronously(() =>
                options.loadingModule(reason).then(
                  (loadingRef) => {
                    if (currentBootstrapId !== bootstrapId) {
                      // this module is old and not needed anymore
                      // this may happen when developer uses async app initializer and the user exits the app before this bootstraps
                      loadingRef.destroy();
                      return;
                    }
                    loadingModuleRef = loadingRef;
                    (loadingModuleRef instanceof ApplicationRef
                      ? loadingModuleRef.components[0]
                      : loadingModuleRef
                    ).onDestroy(() => (loadingModuleRef = loadingModuleRef === loadingRef ? null : loadingModuleRef));
                    updatePlatformRef(loadingRef, reason);
                    const styleTag = loadingModuleRef.injector.get(NATIVESCRIPT_ROOT_MODULE_ID);
                    (loadingModuleRef instanceof ApplicationRef
                      ? loadingModuleRef.components[0]
                      : loadingModuleRef
                    ).onDestroy(() => {
                      removeTaggedAdditionalCSS(styleTag);
                    });
                    setRootView(loadingRef);
                    onMainBootstrap = () => {
                      // delay showing the new rootview to avoid flashes
                      Utils.queueMacrotask(() => {
                        const loadingService = loadingModuleRef.injector.get(NativeScriptLoadingService);
                        loadingModuleRef.injector.get(NgZone).run(() => {
                          loadingService._notifyMainModuleReady();
                        });
                        loadingService.readyToDestroy$
                          .pipe(
                            filter((ready) => ready),
                            take(1),
                          )
                          .subscribe(() => {
                            destroyRef(loadingModuleRef, 'loading', reason);
                            loadingModuleRef = null;
                            setRootView(mainModuleRef);
                          });
                      });
                    };
                    emitModuleBootstrapEvent(loadingModuleRef, 'loading', reason);
                  },
                  (err) => {
                    NativeScriptDebug.bootstrapLogError(
                      `Error bootstrapping loading module:\n${err.message}\n\n${err.stack}`,
                    );
                    showErrorUI(err);
                    throw err;
                  },
                ),
              );
            } else if (options.launchView) {
              let launchView = options.launchView(reason);
              setRootView(launchView);
              if (launchView.startAnimation) {
                setTimeout(() => {
                  // ensure launch animation is executed after launchView added to view stack
                  launchView.startAnimation();
                });
              }
              onMainBootstrap = () => {
                // delay showing the new rootview to avoid flashes
                Utils.queueMacrotask(() => {
                  if (launchView.cleanup) {
                    launchView
                      .cleanup()
                      .catch()
                      .then(() => {
                        launchView = null;
                        setRootView(mainModuleRef);
                      });
                  } else {
                    launchView = null;
                    setRootView(mainModuleRef);
                  }
                });
              };
            } else {
              console.warn(
                'App is bootstrapping asynchronously (likely APP_INITIALIZER) but did not provide a launchView or LoadingModule.',
              );
            }
          }
        },
      );
    } catch (err) {
      NativeScriptDebug.bootstrapLogError(`Error in Bootstrap Function:\n${err.message}\n\n${err.stack}`);
      hmrRun?.failed(err);
    }
  };
  const disposePlatform = (reason: NgModuleReason) => {
    destroyRef(platformRef, reason);
    platformRef = null;
  };
  const disposeLastModules = (reason: NgModuleReason) => {
    // reset bootstrap ID to make sure any modules bootstrapped after this are discarded
    bootstrapId = -1;
    destroyRef(loadingModuleRef, 'loading', reason);
    loadingModuleRef = null;
    destroyRef(mainModuleRef, 'main', reason);
    mainModuleRef = null;
  };
  const launchCallback = profile('@nativescript/angular/platform-common.launchCallback', (args: LaunchEventData) => {
    launchEventDone = false;
    bootstrapRoot('applaunch');
    launchEventDone = true;
    args.root = targetRootView || null;
  });
  const exitCallback = profile('@nativescript/angular/platform-common.exitCallback', (args: ApplicationEventData) => {
    disposeLastModules('appexit');
  });

  let oldAddEventListener;
  if (typeof Zone !== 'undefined' && global.NativeScriptGlobals?.events?.[Zone.__symbol__('addEventListener')]) {
    oldAddEventListener = global.NativeScriptGlobals.events.addEventListener;
    global.NativeScriptGlobals.events.addEventListener =
      global.NativeScriptGlobals.events[Zone.__symbol__('addEventListener')];
  }
  if (!options.embedded) {
    Application.on(Application.launchEvent, launchCallback);
  }
  Application.on(Application.exitEvent, exitCallback);
  if (oldAddEventListener) {
    global.NativeScriptGlobals.events.addEventListener = oldAddEventListener;
  }
  // Must stay the literal `import.meta.hot`: Vite only injects the hot context for that form.
  if (typeof (import.meta as ImportMeta & { hot?: Partial<ViteHotContext> }).hot?.send === 'function') {
    hmrRun = hmrReboots.attach({
      ref: () => mainModuleRef,
      dispose: () => {
        Application.off(Application.launchEvent, launchCallback);
        Application.off(Application.exitEvent, exitCallback);
        disposeLastModules('hotreload');
        disposePlatform('hotreload');
        // The next bootstrap may define edited copies of app components; without
        // this, dev mode warns NG0912 because cached component IDs map to the old classes.
        ɵresetCompiledComponents();
      },
    });
  }
  if (import.meta['webpackHot']) {
    // handle HMR Application.run
    global['__dispose_app_ng_platform__'] = () => {
      disposePlatform('hotreload');
    };
    global['__dispose_app_ng_modules__'] = () => {
      disposeLastModules('hotreload');
    };
    global['__bootstrap_app_ng_modules__'] = () => {
      bootstrapRoot('hotreload');
    };
    global['__cleanup_ng_hot__'] = () => {
      Application.off(Application.launchEvent, launchCallback);
      Application.off(Application.exitEvent, exitCallback);
      disposeLastModules('hotreload');
      disposePlatform('hotreload');
    };
    global['__reboot_ng_modules__'] = (shouldDisposePlatform: boolean = false) => {
      disposeLastModules('hotreload');
      if (shouldDisposePlatform) {
        disposePlatform('hotreload');
      }
      bootstrapRoot('hotreload');
    };

    if (!Application.hasLaunched()) {
      Application.run();
      return;
    }
    bootstrapRoot('hotreload');
    return;
  }

  // A host that already launched the app (e.g. a dev server's boot UI) will not
  // fire launchEvent again, so bootstrap now instead of waiting for it.
  if (options.embedded || Application.hasLaunched()) {
    bootstrapRoot(hmrRun?.rebooted ? 'hotreload' : 'applaunch');
  } else {
    Application.run();
  }
}
