# Development API: `globalThis.nsng`

In development mode `@nativescript/angular` publishes `globalThis.nsng`, an API for bundler integrations (HMR) and for debugging from the inspector console. It plays the role Angular's own `ng` global plays on the web.

It is published when Angular runs in development mode (`ngDevMode` undefined or truthy). Builds that define `ngDevMode` as `false` drop it.

Nothing in it is tied to a bundler. Integrations call it from their own HMR hooks; `@nativescript/angular` does not read `import.meta.hot` or `import.meta.webpackHot`.

```ts
import type { NativeScriptAngularDevApi } from '@nativescript/angular';

const nsng = (globalThis as any).nsng as NativeScriptAngularDevApi | undefined;
```

## Members

| Member                 |                                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `apiVersion`           | `1`. Bumped on breaking changes; feature-detect on it.                                                                              |
| `getApplications()`    | the applications the last `runNativeScriptAngularApp()` runs, with their role (`main`, `loading`, `shared`, `window`)               |
| `getWindows()`         | the windows it renders in, with their root `ComponentRef` and application                                                           |
| `dispose(options?)`    | tears down everything the last `runNativeScriptAngularApp()` created and removes its listeners                                      |
| `reboot(options?)`     | destroys and bootstraps the running app again in place, with the same bootstrap functions                                           |
| `whenStable(options?)` | resolves when the current run, or after `dispose()` the next one, finished bootstrapping and is stable                              |
| `on(event, callback)`  | subscribes to `beforeDispose`, `bootstrapped`, `bootstrapFailed`, `windowAttached`, `windowClosed`; returns an unsubscribe function |
| `refreshStyles()`      | re-applies CSS to the root view of every window                                                                                     |
| `configure(options)`   | opts into development behaviour, see below                                                                                          |

### `dispose({ reason?, disposePlatform?, providers? })`

Synchronous, and safe to call when nothing runs. It destroys every application and window component, the platform (unless `disposePlatform: false`), and calls `ɵresetCompiledComponents()`.

Afterwards, the next `runNativeScriptAngularApp()` call, normally the entry module evaluated again, bootstraps right away with reason `hotreload` into the windows that are open, instead of waiting for a launch.

`providers` are added to every application bootstrapped through this package (`bootstrapApplication`, `createApplication`) until the next `dispose()`. An integration uses them to hand state to the next run, for example the route to start at.

### `whenStable({ timeout? })`

Waits for the bootstraps of the run, then for `ApplicationRef.whenStable()` of its applications, at most `timeout` ms (5000 by default). Never rejects: a failed bootstrap resolves to `{ error }`.

### `configure({ stableModalHost? })`

`stableModalHost: true` presents each `NativeDialog` component dialog through its outlet view instead of the component's first view. An in-place component update (`ɵɵreplaceMetadata`) recreates that first view, and a presented view can't be swapped, so integrations that run Angular's component HMR turn it on. The outlet's modal host props (`viewController` on iOS, `_dialogFragment` on Android) are copied onto the views inside it. It applies to dialogs opened afterwards, and only in development mode.

## HMR with it

An entry-module HMR cycle:

```ts
// before the entry module is evaluated again
nsng.dispose({ providers: stateForTheNextRun });
// the entry module runs runNativeScriptAngularApp() again, which bootstraps right away
const { error } = await nsng.whenStable();
```

State to keep across the reboot (the current route, open dialogs, caches) is read before `dispose()`, through `on('beforeDispose')` and the injectors returned by `getApplications()` / `getWindows()`, and handed over with `providers` or restored on `on('bootstrapped')`. That logic belongs to the integration, not to `@nativescript/angular`.

Component template and style updates through Angular's own `ɵɵreplaceMetadata` need none of this: they patch the running views.

## Legacy globals

For `@nativescript/webpack`'s angular hot loader and older integrations, these stay as aliases:

| Global                                           | Same as                                                 |
| ------------------------------------------------ | ------------------------------------------------------- |
| `__cleanup_ng_hot__()`                           | `nsng.dispose()`                                        |
| `__reboot_ng_modules__(disposePlatform = false)` | `nsng.reboot({ disposePlatform })`                      |
| `__dispose_app_ng_modules__()`                   | destroys the applications, keeps listeners and platform |
| `__dispose_app_ng_platform__()`                  | destroys the platform                                   |
| `__bootstrap_app_ng_modules__()`                 | bootstraps again                                        |
| `__onLiveSyncCore()`                             | `nsng.refreshStyles()`                                  |

They are published in development mode, like `nsng`. New integrations should use `nsng`.
