## 8.4.1 (2026-12-23)

### 🩹 Fixes

- **vite-angular:** HMR warnings in new apps and missing nsng at launch ([#216](https://github.com/NativeScript/angular/pull/216))

## 8.4.0 (2026-12-22)

### 🚀 Features

- **vite-angular:** take @nativescript/vite's base options as a baseConfig option ([37c9780](https://github.com/NativeScript/angular/commit/37c9780))
- **vite-angular:** opt-in whole-program type check on the HMR dev server ([bbeb64d](https://github.com/NativeScript/angular/commit/bbeb64d))
- **vite-angular:** keep component styles inline with Analog's externalizeStyles ([6af503c](https://github.com/NativeScript/angular/commit/6af503c))
- **vite-angular:** reopen dialogs from NativeDialogRef.config ([2c60159](https://github.com/NativeScript/angular/commit/2c60159))
- **vite-angular:** @nativescript/vite-angular on the nsng development API ([0711c08](https://github.com/NativeScript/angular/commit/0711c08))

### 🩹 Fixes

- **vite-angular:** check for unlinked partials after Analog links them ([b57f5c4](https://github.com/NativeScript/angular/commit/b57f5c4))
- **vite-angular:** pass live component metadata fetches to Analog unchanged ([a5a760e](https://github.com/NativeScript/angular/commit/a5a760e))
- **vite-angular:** drop the @angular/animations stub ([8c2f44f](https://github.com/NativeScript/angular/commit/8c2f44f))
- **vite-angular:** run one type checker per mode ([caebe00](https://github.com/NativeScript/angular/commit/caebe00))
- **vite-angular:** watch /// <reference path> targets from the first build ([9c5f194](https://github.com/NativeScript/angular/commit/9c5f194))
- **vite-angular:** soft-reboot class edits that analog 3.1 full-reloads ([e5bd63b](https://github.com/NativeScript/angular/commit/e5bd63b))
- **vite-angular:** require @analogjs/vite-plugin-angular ^3.1.0 ([#204](https://github.com/NativeScript/angular/pull/204))
- **vite-angular:** rebuild on tsconfig and declaration file edits in --watch ([#205](https://github.com/NativeScript/angular/issues/205))
- **vite-angular:** reset compiled component ids before the entry re-evaluates ([b6a1d36](https://github.com/NativeScript/angular/commit/b6a1d36))

## 8.4.0-next.4 (2026-12-08)

### 🚀 Features

- **vite-angular:** type-check on the dev server and in builds ([#191](https://github.com/NativeScript/angular/pull/191))

## 8.4.0-next.3 (2026-12-08)

### 🩹 Fixes

- **vite-angular:** accept @nativescript/angular 22.0.3-next ([8d35b1c](https://github.com/NativeScript/angular/commit/8d35b1c))

## 8.4.0-next.2 (2026-12-08)

### 🩹 Fixes

- **vite-angular:** keep the route when the reuse caches fail to clear ([81607ba](https://github.com/NativeScript/angular/commit/81607ba))