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

`angularConfig({ mode, fileReplacements?, workspaceRoot?, typeCheck?, hmrTypeCheck?, experimentalHMRRouteRestoration?, experimentalHMRDialogRestoration?, agent? })`:

- `fileReplacements`: Angular CLI style replacements (`environment.ts` → `environment.prod.ts`), applied by the Angular compiler as well as Vite.
- `workspaceRoot`: the root `fileReplacements` paths are relative to. Defaults to the monorepo root when there is one.
- `typeCheck`: report TypeScript and Angular template type errors (honouring `strictTemplates` and the rest of `angularCompilerOptions`). Defaults to `true`, in every mode. Each mode runs one checker:

  - `ns run` with HMR: Analog checks each file it compiles, and an edit with a type error is rejected. The error shows in the terminal and on the device, and the app keeps running the last good code. With `hmrTypeCheck: 'program'`, see below.
  - `vite build` (release builds, and `ns run --no-hmr`): Analog's per-file check is off, and one check of the whole program, the diagnostics `ngc` reports, runs instead. Type errors fail the build, with each error's file, line and column. The check runs on a worker thread alongside bundling and checks the `fileReplacements` versions of replaced files.
  - `vite build --watch` (`ns run --no-hmr`): a type error fails that rebuild and no new bundle is written; the watcher keeps running and the next clean save rebuilds. Saving the tsconfig, a tsconfig it `extends`, or one of the project's declaration files (`.d.ts` files the tsconfig lists or includes, and their `/// <reference path>` targets) also rebuilds, so a fix there clears the error.
  - `NS_VITE_TYPECHECK` and `--env.typecheck` take the values and precedence of `@nativescript/vite` (the CLI flag wins over the variable, which wins over the option): `off` (`false`, `disabled`) turns it off for one run, `error` (`true`, `strict`) fails the build on a type error, and `warn` (`warning`, `log`) reports type errors in `vite build` without failing it. The option also takes `'error'`, `'warn'` or `'off'`. On the HMR dev server `warn` checks like `error`, since Analog's per-file check has no report-only setting.

- `hmrTypeCheck`: how `ns run` with HMR type-checks. `'file'` (the default) is Analog's per-file check above. `'program'` checks the whole program instead, the same check as `vite build`, on a worker thread after each save (debounced). Type errors are printed in the terminal, including errors an edit causes in files it didn't touch, but they don't block HMR: the edit still applies on the device. A result is printed when it changes, and once more when the errors are fixed. Each check reads the whole program again, so it takes about as long as the check in `vite build`.
- `experimentalHMRRouteRestoration`, `experimentalHMRDialogRestoration`: see [HMR](#hmr).
- `agent`: [`@nativescript/vite-agent`](https://github.com/NativeScript/NativeScript/tree/main/packages/vite-agent), which `@nativescript/vite` loads on the HMR dev server when the app has it installed. `false` (or `NS_VITE_AGENT=0`) turns it off; other values are passed to `@nativescript/vite`. See [Coding agents](#coding-agents).

Set `NS_VITE_ANGULAR_LIVE_RELOAD=0` to turn in-place component updates off; every edit then restarts the app.

## HMR

With `ns run`, a template or style edit updates the component in place, in an open dialog too. An edit Angular can't apply in place, such as a change to a component's class, reboots the app inside the running process: the app entry is evaluated again and the app starts over at its start route. An edit whose entry module fails to evaluate leaves the running app untouched.

Two experimental options carry state across a reboot, per window. Both are off by default:

```ts
export default defineConfig(({ mode }) =>
  angularConfig({ mode, experimentalHMRRouteRestoration: true, experimentalHMRDialogRestoration: true }),
);
```

- `experimentalHMRRouteRestoration`: once the rebooted app's initial navigation settles, its saved URL is navigated to, without animation. Back returns to the start route. When that navigation fails, for example because the routed component's constructor or `ngOnInit` throws, the error goes to the app's `ErrorHandler`.
- `experimentalHMRDialogRestoration`: open component dialogs are reopened without animation, with the config they were opened with. A dialog whose component was edited reopens with the edited class.

A reboot whose bootstrap fails keeps the saved state for the next one.

The device side, `@nativescript/vite-angular/runtime`, is loaded by the dev server only under HMR; apps need not import it. It drives `@nativescript/angular` through its `nsng` development API (`docs/dev-api.md` in the `@nativescript/angular` repository), so it needs an `@nativescript/angular` that publishes `nsng`, and `NativeDialogRef.config` to reopen dialogs. Its `addHmrRebootHook({ name, capture, restore })` carries other state across reboots: `capture` runs for each window of the app being disposed, and `restore` for each window of the app that replaced it. Hooks are keyed by `name`, so app code, which runs again on every reboot, can add its hook each time. Import the runtime only under HMR, so release builds don't include it:

```ts
if (import.meta.hot) {
  import('@nativescript/vite-angular/runtime').then(({ addHmrRebootHook }) =>
    addHmrRebootHook({ name: 'my-state', capture: (win) => {}, restore: (win) => {} }),
  );
}
```

## Coding agents

While `@nativescript/vite-agent` is on, the dev server compiles the app with Angular's `enableTemplateSourceLocations` and gives NativeScript views the `hasAttribute` method that the compiled templates call. The agent then reports the template file, line and column of each element it names. An inline template's locations are in its component's `.ts` file. The compiler option comes from a tsconfig the dev server writes to `node_modules/.ns-vite/tsconfig.angular-source-locations.json`, which extends the app's tsconfig. The type checkers keep reading the app's own tsconfig.

Release builds, `ns run --no-hmr`, and dev servers without the agent use the app's tsconfig and add neither. The locations also stay off when TypeScript would read the app's tsconfig differently from another folder: a tsconfig without `files` or `include`, or one that uses `${configDir}`.
