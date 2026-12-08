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
- `typeCheck`: report TypeScript and template type errors while `ns run` serves the app with HMR. Defaults to `true`. An edit with a type error is rejected: the error shows in the terminal and on the device, and the app keeps running the last good code. `vite build` (release, or `--no-hmr`) does not type-check. `NS_VITE_TYPECHECK=off` or `--env.typecheck=off` turns it off for one run (`false` and `disabled` work too); `error` or `true` turns it back on. The CLI flag wins over the variable, which wins over the option.

Set `NS_VITE_ANGULAR_LIVE_RELOAD=0` to turn in-place component updates off; every edit then restarts the app.

## HMR

With `ns run`, a template or style edit updates the component in place. An edit Angular can't apply in place reboots the app inside the running process, and the reboot keeps:

- **The current route.** Start-up code that navigates on its own can check `isAngularHmrRestoringRoute()` from `@nativescript/angular` and skip that navigation while a route is being restored.
- **Dialogs opened with `preserveOnHmr: true`** (`NativeDialog.open(Component, { preserveOnHmr: true })`), reopened without animation with the edited component.
- **State you keep in `HmrCacheService`** from `@nativescript/angular`, an app-wide LRU cache (a plain in-memory cache in release builds).
- **State any `NATIVESCRIPT_HMR_PARTICIPANTS` provider saves and restores.**

The device side, `@nativescript/vite-angular/runtime`, is loaded by the dev server only under HMR; apps never import it.

Requires `@nativescript/angular` with the Vite HMR hooks (`prepareHmrReboot`, `ɵsetNativeScriptHmrExtension`).
