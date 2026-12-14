import { ApplicationRef, EnvironmentProviders, NgModuleRef, NgZone, PlatformRef, Provider } from '@angular/core';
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
import { Observable } from 'rxjs';
import { postAngularBootstrap$, preAngularDisposal$ } from './app-events';
import { filter, map, take } from 'rxjs/operators';
import { AppHostView } from './app-host-view';
import { addApplicationListener, runSynchronously } from './bootstrap-sync';
import { NgModuleReason, NsNgApplicationInfo, NsNgWindowInfo, nsngRegistry, publishDevApi } from './dev-api';
import { NativeScriptLoadingService } from './loading.service';
import { createRunPlatform, runInitialize, whenReady } from './run-hooks';
import { APP_ROOT_VIEW, DISABLE_ROOT_VIEW_HANDLING, NATIVESCRIPT_ROOT_MODULE_ID } from './tokens';
import { NativeScriptDebug } from './trace';
import { getWindowApi } from './window';
import { runWindowsApp, WindowAppRunOptions } from './window-run';

export type { NgModuleReason } from './dev-api';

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

export { postAngularBootstrap$, preAngularDisposal$ } from './app-events';
export type { NgModuleEvent } from './app-events';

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
export interface AppRunOptions<T, K> extends WindowAppRunOptions {
  /**
   * Runs when the app is launched or during HMR, and renders in the application's first window.
   * May not run immediately if the app was started in background (e.g. push notification)
   *
   * Use `window` instead to render in several windows.
   * @param reason reason for bootstrap. @see {NgModuleReason}
   * @returns Promise to the bootstrapped NgModuleRef
   */
  appModuleBootstrap?: (reason: NgModuleReason) => Promise<NgModuleRef<T> | ApplicationRef>;
  /**
   * Loads a custom NgModule for the loading screen.
   * This loads only if appModuleBootstrap doesn't resolve synchronously (e.g. async APP_INITIALIZER).
   * Not used with `window`.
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

publishDevApi();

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

export interface ApplicationConfig {
  /**
   * List of providers that should be available to the root component and all its children.
   */
  providers: Array<Provider | EnvironmentProviders>;
}

export function runNativeScriptAngularApp<T, K>(options: AppRunOptions<T, K>) {
  if (options.window) {
    runWindowsApp(options);
    return;
  }
  if (!options.appModuleBootstrap) {
    throw new Error('runNativeScriptAngularApp needs either `appModuleBootstrap` or `window`.');
  }
  let mainModuleRef: NgModuleRef<T> | ApplicationRef = null;
  let loadingModuleRef: NgModuleRef<K> | ApplicationRef;
  let platformRef: PlatformRef = null;
  let bootstrapId = -1;
  /**
   * One-time setup, then the platform, before any application. The bootstrap functions pick up
   * the platform created here: Angular keeps a single one.
   */
  const prepare = () => {
    runInitialize(options.initialize);
    if (!platformRef || platformRef.destroyed) {
      const ref = createRunPlatform(options.platform);
      platformRef = ref;
      ref.onDestroy(() => (platformRef = platformRef === ref ? null : platformRef));
    }
  };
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
  let settled: Promise<{ error?: unknown }> = Promise.resolve({});
  const bootstrapRoot = (reason: NgModuleReason) => {
    let settle: (result: { error?: unknown }) => void;
    settled = new Promise((resolve) => (settle = resolve));
    try {
      prepare();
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
              nsngRegistry.emit('bootstrapped', { reason, ref, window: null });
              settle({});
              // bootstrapped component: (ref as any)._bootstrapComponents[0];
            },
            (err) => {
              bootstrapped = true;
              NativeScriptDebug.bootstrapLogError(`Error bootstrapping app module:\n${err.message}\n\n${err.stack}`);
              showErrorUI(err);
              nsngRegistry.emit('bootstrapFailed', { reason, error: err, window: null });
              settle({ error: err });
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
      settle({ error: err });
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

  const removeLaunchListener = options.embedded
    ? () => undefined
    : addApplicationListener(Application.launchEvent, launchCallback);
  const removeExitListener = addApplicationListener(Application.exitEvent, exitCallback);
  let removeReadyListener = () => undefined;

  const { hot } = nsngRegistry.register({
    disposeModules: disposeLastModules,
    disposePlatform,
    bootstrap: bootstrapRoot,
    detach: () => {
      removeReadyListener();
      removeLaunchListener();
      removeExitListener();
    },
    settled: () => settled,
    applications: () => {
      const apps: NsNgApplicationInfo[] = [];
      if (mainModuleRef) {
        apps.push({ role: 'main', ref: mainModuleRef });
      }
      if (loadingModuleRef) {
        apps.push({ role: 'loading', ref: loadingModuleRef });
      }
      return apps;
    },
    windows: () => {
      if (!mainModuleRef) {
        return [];
      }
      const info: NsNgWindowInfo = {
        window: getWindowApi()?.primaryWindow ?? null,
        componentRef: mainModuleRef instanceof ApplicationRef ? (mainModuleRef.components[0] ?? null) : null,
        ref: mainModuleRef,
      };
      return [info];
    },
  });
  const reason: NgModuleReason = hot ? 'hotreload' : 'applaunch';

  removeReadyListener = whenReady(() => runInitialize(options.initialize));
  if (options.embedded || Application.hasLaunched()) {
    bootstrapRoot(reason);
  } else {
    Application.run();
  }
}
