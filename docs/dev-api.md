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

### `dispose({ reason?, disposePlatform?, providers? })`

Synchronous, and safe to call when nothing runs. It destroys every application and window component, the platform (unless `disposePlatform: false`), and calls `ɵresetCompiledComponents()`.

Afterwards, the next `runNativeScriptAngularApp()` call, normally the entry module evaluated again, bootstraps right away with reason `hotreload` into the windows that are open, instead of waiting for a launch.

`providers` are added to every application bootstrapped through this package (`bootstrapApplication`, `createApplication`) until the next `dispose()`. An integration uses them to hand state to the next run, for example the route to start at.

NgModule apps (`platformNativeScript().bootstrapModule(...)`) get them from the platform that `platformNativeScript()` creates next. So they reach these apps only when `dispose()` also destroyed the platform (the default), and a provider the app's own modules declare for the same token wins. Because a platform injector only takes static providers, `providers` are `StaticProvider[]`.

### `whenStable({ timeout? })`

Waits for the next run to start (after `dispose()`), for its bootstraps, then for `ApplicationRef.whenStable()` of its applications: at most `timeout` ms in all (5000 by default). Never rejects.

- A failed bootstrap resolves to `{ error }`.
- No run started in time resolves to `{ error }`. This happens when the entry module threw before it called `runNativeScriptAngularApp()`, a syntax or top-level error made while editing.
- A bootstrap still pending at the deadline resolves to `{ error }`.
- Applications that are not stable at the deadline resolve to the bootstrap's result: a dev loop shouldn't stall on an app-level interval.

## HMR with it

An entry-module HMR cycle:

```ts
// before the entry module is evaluated again
nsng.dispose({ providers: stateForTheNextRun });
// the entry module runs runNativeScriptAngularApp() again, which bootstraps right away
const { error } = await nsng.whenStable();
```

State to keep across the reboot (the current route, open dialogs, caches) is read before `dispose()`, through `on('beforeDispose')` and the injectors returned by `getApplications()` / `getWindows()`, and handed over with `providers` or restored on `on('bootstrapped')`. That logic belongs to the integration, not to `@nativescript/angular`.

Keep that state until a run bootstraps successfully. After a failed bootstrap the run is still registered, so the next edit's `dispose()` raises `beforeDispose` again, but `getApplications()` is empty: an integration that reads its state there would replace the last good state with nothing.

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
