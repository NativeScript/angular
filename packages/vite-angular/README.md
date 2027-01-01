# @nativescript/vite-angular

Angular for [`@nativescript/vite`](https://github.com/NativeScript/NativeScript/tree/main/packages/vite): builds NativeScript Angular apps with [Analog's Vite plugin](https://analogjs.org) and brings Angular's in-place component HMR to the device.

## Install

```bash
npm i -D vite @nativescript/vite @nativescript/vite-angular
npx nativescript-vite init
```

`init` writes `vite.config.mts`, sets `bundler: 'vite'` and adds `vite` and `@angular/build` (matched to your Angular version). The app needs its own `vite`: `@angular/build` depends on an older Vite, which npm may otherwise hoist. By hand:

```ts
// vite.config.mts
import { defineConfig } from 'vite';
import { angularConfig } from '@nativescript/vite-angular';

export default defineConfig(({ mode }) => angularConfig({ mode }));
```

`angularConfig({ mode, fileReplacements?, workspaceRoot?, typeCheck?, hmrTypeCheck?, experimentalHMRRouteReplay?, experimentalHMRDialogRestoration?, templateSourceLocations?, baseConfig? })`:

- `fileReplacements`: Angular CLI style replacements (`environment.ts` → `environment.prod.ts`), applied by the Angular compiler as well as Vite.
- `workspaceRoot`: the root `fileReplacements` paths are relative to. Defaults to the monorepo root when there is one.
- `typeCheck`: report TypeScript and Angular template type errors (honouring `strictTemplates` and the rest of `angularCompilerOptions`). Defaults to `true`, in every mode. Each mode runs one checker:

  - `ns run` with HMR: Analog checks each file it compiles, and an edit with a type error is rejected. The error shows in the terminal and on the device, and the app keeps running the last good code. With `hmrTypeCheck: 'program'`, see below.
  - `vite build` (release builds): Analog's per-file check is off, and one check of the whole program, the diagnostics `ngc` reports, runs instead. Type errors fail the build, with each error's file, line and column. The check runs on a worker thread alongside bundling and checks the `fileReplacements` versions of replaced files.
  - `vite build --watch` (`ns run --no-hmr`): the same check runs after each rebuild and only reports, so the app restarts without waiting for it, also with type errors. After the first two, a check covers only what the edit affects. A result is printed when it changes, and once more when the errors are fixed. Saving the tsconfig, a tsconfig it `extends`, or one of the project's declaration files (`.d.ts` files the tsconfig lists or includes, and their `/// <reference path>` targets) also rebuilds, so a fix there clears the error.
  - `NS_VITE_TYPECHECK` and `--env.typecheck` take the values and precedence of `@nativescript/vite` (the CLI flag wins over the variable, which wins over the option): `off` (`false`, `disabled`) turns it off for one run, `error` (`true`, `strict`) fails a build on a type error, and `warn` (`warning`, `log`) reports type errors in `vite build` without failing it. The option also takes `'error'`, `'warn'` or `'off'`. On the HMR dev server `warn` checks like `error`, since Analog's per-file check has no report-only setting.

- `hmrTypeCheck`: how `ns run` with HMR type-checks. `'file'` (the default) is Analog's per-file check above. `'program'` checks the whole program instead, the same check as `vite build`, on a worker thread after each save (debounced). Type errors are printed in the terminal, including errors an edit causes in files it didn't touch, but they don't block HMR: the edit still applies on the device. A result is printed when it changes, and once more when the errors are fixed. The first two checks cover the whole program; later ones only what an edit affects.
- `experimentalHMRRouteReplay`, `experimentalHMRDialogRestoration`: see [HMR](#hmr).
- `templateSourceLocations`: `false` refuses a dev tool's request for them. See [Template source locations](#template-source-locations).
- `baseConfig`: the options every `@nativescript/vite` flavor config takes, such as `offlineFallback` (what the app boots when the dev server is unreachable) and `dependencyConfigs` (which dependencies' `nativescript.vite.mjs` apply). See the `@nativescript/vite` README: `angularConfig({ mode, baseConfig: { offlineFallback: 'build' } })`.

Set `NS_VITE_ANGULAR_LIVE_RELOAD=0` to turn in-place component updates off; every edit then restarts the app.

## HMR

With `ns run`, a template or style edit updates the component in place, in an open dialog too. An edit Angular can't apply in place, such as a change to a component's class, reboots the app inside the running process: the app entry is evaluated again and the app starts over at its start route. An edit whose entry module fails to evaluate leaves the running app untouched.

Two experimental options carry state across a reboot, per window. Both are off by default:

```ts
export default defineConfig(({ mode }) =>
  angularConfig({ mode, experimentalHMRRouteReplay: true, experimentalHMRDialogRestoration: true }),
);
```

- `experimentalHMRRouteReplay`: once the rebooted app's initial navigation settles, its saved URL is navigated to, without animation. Back returns to the start route. When the router rejects that navigation (the routed component's constructor or `ngOnInit` throws, a guard or resolver throws, or the route no longer exists), the error goes to the app's `ErrorHandler`. An app whose `withNavigationErrorHandler` already forwards navigation errors to its `ErrorHandler` gets the error there twice. Nothing is reported when a guard returns `false`, or with the router's `resolveNavigationPromiseOnError`, since the navigation then doesn't reject. To start the rebooted app at the route instead, without the start route under it, leave this off, keep the URL yourself (a global survives the reboot) and provide it as `START_PATH` from `@nativescript/angular`.
- `experimentalHMRDialogRestoration`: open component dialogs are reopened without animation, with the config they were opened with. A dialog whose component was edited reopens with the edited class.

A reboot whose bootstrap fails keeps the saved state for the next one.

The device side, `@nativescript/vite-angular/runtime`, is internal: the dev server loads it under HMR, and apps don't import it. Its exports can change or go away in any release, without notice, so don't rely on them to handle HMR in app code. Use Vite's own `import.meta.hot` API instead, or the `nsng` development API that `@nativescript/angular` publishes in development builds (`nsng.on('beforeDispose' | 'bootstrapped', …)`, see `docs/dev-api.md` in the `@nativescript/angular` repository).

The runtime drives `@nativescript/angular` through `nsng`, so it needs an `@nativescript/angular` that publishes it, and `NativeDialogRef.config` to reopen dialogs.

## Template source locations

Tooling that maps a view to its template can ask the HMR dev server to compile the app with Angular's `enableTemplateSourceLocations`. It is off by default: without a request nothing changes, and release builds and `ns run --no-hmr` ignore requests. Once requested, each element a template creates has a `data-ng-source-location` property with its template file, offset, line and column, counted from 0 (`src/app/app.component.html@o:16,l:1,c:2`; an inline template's are in its component's `.ts` file). A tool requests it from the config function of its package's `nativescript.vite.mjs` (a plugin hook is too late):

```js
export default (config) => {
  const plugin = config.plugins?.flat(Infinity).find((p) => p?.name === 'ns-angular-template-source-locations');
  plugin?.api.requestTemplateSourceLocations();
};
```

The compiler option comes from a tsconfig written to `node_modules/.ns-vite/tsconfig.angular-source-locations.json`, which extends the app's. Analog compiles and type-checks with it (`hmrTypeCheck: 'file'`); `hmrTypeCheck: 'program'` checks the app's own. They stay off, with a warning on the dev server, when TypeScript doesn't read that tsconfig as the same program as the app's, for example when the app's has no `files` or `include`, or uses `${configDir}`, which resolves against the folder of the tsconfig TypeScript reads.
