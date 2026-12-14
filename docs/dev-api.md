# Development API: `globalThis.nsng`

In development mode `@nativescript/angular` publishes `globalThis.nsng`, an API for bundler integrations (HMR) and for debugging from the inspector console. It plays the role Angular's own `ng` global plays on the web.

It is published when Angular runs in development mode (`ngDevMode` undefined or truthy). Builds that define `ngDevMode` as `false` drop it.

Nothing in it is tied to a bundler. Integrations call it from their own HMR hooks; `@nativescript/angular` does not read `import.meta.hot` or `import.meta.webpackHot`.

```ts
import type { NativeScriptAngularDevApi } from '@nativescript/angular';

const nsng = (globalThis as any).nsng as NativeScriptAngularDevApi | undefined;
```

## Members

| Member                           |                                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `apiVersion`                     | `1`. Bumped on breaking changes; feature-detect on it.                                                                              |
| `getApplications()`              | the applications the last `runNativeScriptAngularApp()` runs, with their role (`main`, `loading`, `shared`, `window`)               |
| `getWindows()`                   | the windows it renders in, with their root `ComponentRef` and application                                                           |
| `dispose(options?)`              | tears down everything the last `runNativeScriptAngularApp()` created and removes its listeners                                      |
| `reboot(options?)`               | destroys and bootstraps the running app again in place, with the same bootstrap functions                                           |
| `whenStable(options?)`           | resolves when the current run, or after `dispose()` the next one, finished bootstrapping and is stable                              |
| `on(event, callback)`            | subscribes to `beforeDispose`, `bootstrapped`, `bootstrapFailed`, `windowAttached`, `windowClosed`; returns an unsubscribe function |
| `refreshStyles()`                | re-applies CSS to the root view of every window                                                                                     |
| `setExternalStyleLoader(loader)` | sets how external runtime stylesheets are loaded                                                                                    |
| `reloadExternalStyles(matches?)` | loads again the external stylesheets whose URL `matches` accepts                                                                    |

### `dispose({ reason?, disposePlatform? })`

Synchronous, and safe to call when nothing runs. It destroys every application and window component, the platform (unless `disposePlatform: false`), and calls `ɵresetCompiledComponents()`.

Afterwards, the next `runNativeScriptAngularApp()` call, normally the entry module evaluated again, bootstraps right away with reason `hotreload` into the windows that are open, instead of waiting for a launch.

### `whenStable({ timeout? })`

Waits for the next run to start (after `dispose()`), for its bootstraps, then for `ApplicationRef.whenStable()` of its applications: at most `timeout` ms in all (5000 by default). Never rejects.

- A failed bootstrap resolves to `{ error }`.
- No run started in time resolves to `{ error }`. This happens when the entry module threw before it called `runNativeScriptAngularApp()`, a syntax or top-level error made while editing.
- A bootstrap still pending at the deadline resolves to `{ error }`.
- Applications that are not stable at the deadline resolve to the bootstrap's result: a dev loop shouldn't stall on an app-level interval.

### External runtime styles

A dev server that compiles components for in-place HMR (Analog's `liveReload`, the Angular CLI's dev server) gives them URLs to load their styles from, through `RendererType2.getExternalStyles()`, instead of inline styles. On the web those URLs become `<link>` elements. NativeScript has no `<link>`, so the integration that turned them on supplies the loader:

```ts
nsng.setExternalStyleLoader((url) => fetchCssFromDevServer(url));
```

As on the web, an emulated component passes its id to `getExternalStyles()`, so the dev server returns CSS already scoped to it. Each component's external styles get their own CSS tag. They are applied once loaded, after the views exist, so every root view and modal root restyles then. Until a loader is set, they are skipped with one warning.

When a stylesheet changes, ask for it again; the loader decides how to bypass caches:

```ts
nsng.reloadExternalStyles((url) => new URL(url, origin).pathname === changedPath);
```

## HMR with it

An entry-module HMR cycle:

```ts
// before the entry module is evaluated again
nsng.dispose();
// the entry module runs runNativeScriptAngularApp() again, which bootstraps right away
const { error } = await nsng.whenStable();
```

The re-run calls `platform` again when the platform was disposed, but not `initialize`: that runs once per JS context, so SDKs set up there stay set up.

State to keep across the reboot (the current route, open dialogs, caches) is read before `dispose()`, through `on('beforeDispose')` and the injectors returned by `getApplications()` / `getWindows()`, and restored on `on('bootstrapped')`, for each window. That logic belongs to the integration, not to `@nativescript/angular`.

Open dialogs are listed by `NativeDialog.openDialogs` in a window's injector. Each `NativeDialogRef` has the `componentInstance` it shows and the `config` it was opened with, enough to open the same component again in the next run (without the `viewContainerRef` and `injector`, which belong to the disposed run).

Keep that state until a run bootstraps successfully. After a failed bootstrap the run is still registered, so the next edit's `dispose()` raises `beforeDispose` again, but `getApplications()` is empty: an integration that reads its state there would replace the last good state with nothing.

Component template and style updates through Angular's own `ɵɵreplaceMetadata` need none of this: they patch the running views. Any other change, a component's class included, needs the reboot.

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

## Angular DevTools

In development mode `@nativescript/angular` also publishes `ng.getComponentForest()` next to Angular's own `ng` debugging utilities. Angular DevTools builds its component tree from it when a framework provides one, instead of walking the DOM. It returns one tree per window root view and per open modal, holding the components and directives on screen; `nativeElement` is the NativeScript view.

Other DevTools features call core utilities such as `ng.getDirectives` directly, and those test `instanceof Node` and `instanceof Text`, globals NativeScript does not define. A DevTools backend running in the app still has to provide them.
