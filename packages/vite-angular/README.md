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

`angularConfig({ mode, fileReplacements?, workspaceRoot?, typeCheck? })`:

- `fileReplacements`: Angular CLI style replacements (`environment.ts` → `environment.prod.ts`), applied by the Angular compiler as well as Vite.
- `workspaceRoot`: the root `fileReplacements` paths are relative to. Defaults to the monorepo root when there is one.
- `typeCheck`: report TypeScript and Angular template type errors (honouring `strictTemplates` and the rest of `angularCompilerOptions`). Defaults to `true`, in every mode. Each mode runs one checker:
  - `ns run` with HMR: Analog checks each file it compiles, and an edit with a type error is rejected. The error shows in the terminal and on the device, and the app keeps running the last good code.
  - `vite build` (release builds, and `ns run --no-hmr`): Analog's per-file check is off, and one check of the whole program, the diagnostics `ngc` reports, runs instead. Type errors fail the build, with each error's file, line and column. The check runs on a worker thread alongside bundling and checks the `fileReplacements` versions of replaced files.
  - `vite build --watch` (`ns run --no-hmr`): a type error fails that rebuild and no new bundle is written; the watcher keeps running and the next clean save rebuilds. Saving the tsconfig, a tsconfig it `extends`, or one of the project's declaration files (`.d.ts` files the tsconfig lists or includes, and their `/// <reference path>` targets) also rebuilds, so a fix there clears the error.
  - `NS_VITE_TYPECHECK` and `--env.typecheck` take the values and precedence of `@nativescript/vite` (the CLI flag wins over the variable, which wins over the option): `off` (`false`, `disabled`) turns it off for one run, `error` (`true`, `strict`) fails the build on a type error, and `warn` (`warning`, `log`) reports type errors in `vite build` without failing it. The option also takes `'error'`, `'warn'` or `'off'`. On the HMR dev server `warn` checks like `error`, since Analog's per-file check has no report-only setting.

Set `NS_VITE_ANGULAR_LIVE_RELOAD=0` to turn in-place component updates off; every edit then restarts the app.

## HMR

With `ns run`, a template or style edit updates the component in place, in an open dialog too. An edit Angular can't apply in place reboots the app inside the running process, and the reboot keeps, per window:

- **The current route.** The rebooted app starts at its start route, and the saved URL is navigated to, without animation, once that initial navigation settles. Back returns to the start route.
- **Open component dialogs**, reopened without animation with the edited component and the config they were opened with.

An edit whose entry module fails to evaluate leaves the running app untouched. A reboot whose bootstrap fails keeps the saved state for the next one.

Analog serves component styles as external stylesheets while in-place updates are on. The runtime loads them from the dev server and reloads one when Vite reports it changed.

The device side, `@nativescript/vite-angular/runtime`, is loaded by the dev server only under HMR; apps never import it. It drives `@nativescript/angular` through its `nsng` development API (`docs/dev-api.md` in the `@nativescript/angular` repository), so it needs an `@nativescript/angular` that publishes `nsng` with `setExternalStyleLoader`, and `NativeDialogRef.config` to reopen dialogs.
