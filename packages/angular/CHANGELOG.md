## 22.0.3-next.1 (2026-12-08)

### 🩹 Fixes

- **angular:** restyle modal roots when external styles load ([#192](https://github.com/NativeScript/angular/pull/192))

## 22.0.3-next.0 (2026-12-08)

This was a version bump only for angular to align it with other projects, there were no code changes.

## 22.1.0-next.1 (2026-12-08)

### 🩹 Fixes

- **angular:** activate a re-created page-router-outlet's route ([bbdd493](https://github.com/NativeScript/angular/commit/bbdd493))

## 22.1.0-next.0 (2026-12-08)

### 🚀 Features

- **vite-angular:** new @nativescript/vite-angular package ([a0041b8](https://github.com/NativeScript/angular/commit/a0041b8))
- **angular:** HMR extension hooks for @nativescript/vite-angular ([9306a13](https://github.com/NativeScript/angular/commit/9306a13))
- soft reboot hooks and HMR participants for Vite ([a1fc68e](https://github.com/NativeScript/angular/commit/a1fc68e))
- Vite full reload via import.meta.hot, no dev globals ([6a3e3c7](https://github.com/NativeScript/angular/commit/6a3e3c7))
- in-place component HMR under Vite ([e815cd1](https://github.com/NativeScript/angular/commit/e815cd1))

### 🩹 Fixes

- restore HMR participants after a failed reboot ([deaf49a](https://github.com/NativeScript/angular/commit/deaf49a))

## 22.0.2 (2026-10-23)

### 🩹 Fixes

- **router:** clear stale back-navigation marks on forward page navigation ([#181](https://github.com/NativeScript/angular/pull/181))
- substitute Angular 22.1 CSS custom property namespace placeholder ([#182](https://github.com/NativeScript/angular/pull/182))

## 22.0.1 (2026-08-24)

### 🩹 Fixes

- emit afterClosed only after the native modal dismissal completes ([#179](https://github.com/NativeScript/angular/pull/179))

# 22.0.0 (2026-08-17)

### 🚀 Features

- nx 23 and angular 22 ([#175](https://github.com/NativeScript/angular/pull/175))
- update cdk-inspired components and drop ComponentFactoryResolver ([4c8f696](https://github.com/NativeScript/angular/commit/4c8f696))
- throw error on failed to open dialog and refactor some deprecated usages ([d24b766](https://github.com/NativeScript/angular/commit/d24b766))
- make it easier to configure custom flags ([e0dab64](https://github.com/NativeScript/angular/commit/e0dab64))
- enable option to wrap CD in CATransaction ([96d4c0e](https://github.com/NativeScript/angular/commit/96d4c0e))
- expose BootstrapContext on bootstrapApplication ([4114bd3](https://github.com/NativeScript/angular/commit/4114bd3))
- use upstream angular router link ([#166](https://github.com/NativeScript/angular/pull/166))
- add router input binding ([#165](https://github.com/NativeScript/angular/pull/165))
- allow custom injector in dialogs and handle deprecations ([#140](https://github.com/NativeScript/angular/pull/140))
- angular 21.2.9 ([59c8899](https://github.com/NativeScript/angular/commit/59c8899))
- expose createApplication and allow passing in a platformRef ([00f319c](https://github.com/NativeScript/angular/commit/00f319c))

### 🩹 Fixes

- answer DOM probes on NativeScriptDocument instead of throwing ([#176](https://github.com/NativeScript/angular/pull/176))
- stop unlinking parents on array-valued bindings ([#900](https://github.com/NativeScript/angular/issues/900))
- bootstrap NG0210 when the runtime exposes a global PerformanceObserver ([#178](https://github.com/NativeScript/angular/pull/178))
- correctly identify if modal has opened or not ([6a6f90c](https://github.com/NativeScript/angular/commit/6a6f90c))
- correctly use the `PREVENT_CHANGE_EVENTS_DURING_CD` token to gate change events ([#174](https://github.com/NativeScript/angular/pull/174))
- set tagName on NgView for Angular 21 bootstrap compatibility ([#168](https://github.com/NativeScript/angular/pull/168))
- don't dispose the portal on component destroy ([7de9f41](https://github.com/NativeScript/angular/commit/7de9f41))

# [21.0.0](https://github.com/NativeScript/angular/compare/20.1.1...21.0.0) (2026-01-04)


### Features

* Angular 21 ([#157](https://github.com/NativeScript/angular/issues/157)) ([1cc0a89](https://github.com/NativeScript/angular/commit/1cc0a89dcf5f3239fac566a20ee865baf38129bf))



## [20.1.1](https://github.com/NativeScript/angular/compare/20.1.0...20.1.1) (2026-01-04)


### Features

* SplitView support ([#160](https://github.com/NativeScript/angular/issues/160)) ([280b388](https://github.com/NativeScript/angular/commit/280b388feb30c80411afcc03684bb0f567b5d8af))



# [20.1.0](https://github.com/NativeScript/angular/compare/20.0.0...20.1.0) (2025-12-02)


### Features

* **ListView:** sticky headers, search bar and sectioned data support with v9 ([5ad8a89](https://github.com/NativeScript/angular/commit/5ad8a897a05014d0c737f7f8580f156574938df0))
  * **Note**: Requires NativeScript Core v9+



# [20.0.0](https://github.com/NativeScript/angular/compare/19.0.1...20.0.0) (2025-06-01)


### Features

* Angular 20  ([#151](https://github.com/NativeScript/angular/issues/151)) ([62d9fb5](https://github.com/NativeScript/angular/commit/62d9fb5329efb28b5d595f11bf8732ae56a878f7))



## [19.0.1](https://github.com/NativeScript/angular/compare/19.0.0...19.0.1) (2025-01-29)


### Features

* apple view filter to cover ios and visionos together ([#148](https://github.com/NativeScript/angular/issues/148)) ([f5431bd](https://github.com/NativeScript/angular/commit/f5431bd2564f389480a14cb7862dd772c3b6af57))



# [19.0.0](https://github.com/NativeScript/angular/compare/18.1.3...19.0.0) (2025-01-02)


### Features

* Angular 19 support ([#143](https://github.com/NativeScript/angular/issues/143)) ([00802d2](https://github.com/NativeScript/angular/commit/00802d219fe9839b30c4e1c66daeafce96b990a4))
  
### Bug Fixes

* only polyfill queueMicrotask if needed ([b9cd642](https://github.com/NativeScript/angular/commit/b9cd642c44d33756a675dd4864161fe8c8e620e6))
* re-enable ngDevMode tree shaking ([6244afb](https://github.com/NativeScript/angular/commit/6244afbd76faaa5ec06494fcff014d8061ffa3d1))



## [18.1.3](https://github.com/NativeScript/angular/compare/18.1.1...18.1.3) (2024-09-18)


### Bug Fixes

* fallback to parentNode on removeChild (undocumented breaking change from https://github.com/angular/angular/pull/57203) ([a93c771](https://github.com/NativeScript/angular/commit/a93c771eee38d65857de38deb48dd5ac1506c09e))



## [18.1.1](https://github.com/NativeScript/angular/compare/18.1.0...18.1.1) (2024-07-18)


### Bug Fixes

* **dialog:** renderIn optional ([b9a3763](https://github.com/NativeScript/angular/commit/b9a376302efdfb6b098b8cc91f65501b21d12564))



# [18.1.0](https://github.com/NativeScript/angular/compare/18.0.1...18.1.0) (2024-07-18)


### Features

* allow providing custom dialog view ([#126](https://github.com/NativeScript/angular/issues/126)) ([16bfffb](https://github.com/NativeScript/angular/commit/16bfffbf3767560d63054334f46689e00c34a998))
* make nativescript identify as browser in angular ([#136](https://github.com/NativeScript/angular/issues/136)) ([c49fb86](https://github.com/NativeScript/angular/commit/c49fb862aaa15050a4edbb289412686e793e4129))
* standalone component architecture ([#122](https://github.com/NativeScript/angular/issues/122)) ([5f873e8](https://github.com/NativeScript/angular/commit/5f873e88eda6bd0f68182173f283fdad18064253))



## [18.0.1](https://github.com/NativeScript/angular/compare/18.0.0...18.0.1) (2024-06-04)


### Features

* allow tracking of dom changes and preventing events from firing during one ([#133](https://github.com/NativeScript/angular/issues/133)) ([a009096](https://github.com/NativeScript/angular/commit/a009096c7ad7944792514ba819a6f9782b690b8c))



# [18.0.0](https://github.com/NativeScript/angular/compare/17.1.1...18.0.0) (2024-05-26)


### Features

* Angular 18 support ([#134](https://github.com/NativeScript/angular/issues/134)) ([4f6e156](https://github.com/NativeScript/angular/commit/4f6e156dc4cda0f1159ab3ef9125596ea0e1531a))



## [17.1.1](https://github.com/NativeScript/angular/compare/17.1.0...17.1.1) (2024-05-10)


### Bug Fixes

* InjectableAnimationEngine constructor optional scheduler ([58d2254](https://github.com/NativeScript/angular/commit/58d2254b4a5a6340684dc93f6ee74f67514a0867))



# [17.1.0](https://github.com/NativeScript/angular/compare/17.0.0...17.1.0) (2024-05-10)


### Bug Fixes

* animations ([#132](https://github.com/NativeScript/angular/issues/132)) ([ad576bf](https://github.com/NativeScript/angular/commit/ad576bfea2830637933bb1fe5d90bd97e2b187c8))
* InjectableAnimationEngine constructor ([c5f3a45](https://github.com/NativeScript/angular/commit/c5f3a450fe8fcce6e7108b2ab6ee2d2517db8978))



# [17.0.0](https://github.com/NativeScript/angular/compare/16.0.1...17.0.0) (2023-11-08)


### Features

* added control flow syntax example ([bff2380](https://github.com/NativeScript/angular/commit/bff23800271aab56f1d4017108c53a3b8dd8987c))
* Angular 17 support ([#124](https://github.com/NativeScript/angular/issues/124)) ([308b3b5](https://github.com/NativeScript/angular/commit/308b3b5243dc2c2cac59395ea238071f6b16de48))



## [16.0.1](https://github.com/NativeScript/angular/compare/16.0.0...16.0.1) (2023-10-10)


### Bug Fixes

* **zone-js:** polyfill for queueMicrotask ([1e3a851](https://github.com/NativeScript/angular/commit/1e3a8510f314003c023d926fd715a03097f02b74)), closes [/github.com/NativeScript/angular/issues/118#issuecomment-1605432322](https://github.com//github.com/NativeScript/angular/issues/118/issues/issuecomment-1605432322)


### Features

* visionos platform filter ([#123](https://github.com/NativeScript/angular/issues/123)) ([b760502](https://github.com/NativeScript/angular/commit/b76050215ba04091b8df7d5b04b265a26a33b7fc))



# [16.0.0](https://github.com/NativeScript/angular/compare/15.2.0...16.0.0) (2023-05-15)


### Features

* support for Angular 16+ ([#113](https://github.com/NativeScript/angular/pull/113)) ([7ff3232](https://github.com/NativeScript/angular/commit/7ff32322a57ae490b01aff35c4e2cb1d0370cc09))


# [15.2.0](https://github.com/NativeScript/angular/compare/15.0.2...15.2.0) (2023-03-11)


### Features

* support standalone components bootstrap ([#108](https://github.com/NativeScript/angular/issues/108)) ([55eb884](https://github.com/NativeScript/angular/commit/55eb884d2c1b00925804ad33280dca4a92c743fd))
* support for Angular 15.2+ fixing some minor breaking changes with ListViewComponent



## [15.0.2](https://github.com/NativeScript/angular/compare/15.0.1...15.0.2) (2023-02-16)


### Bug Fixes

* add meta for TextBase and FormattedString ([#104](https://github.com/NativeScript/angular/issues/104)) ([8413e8e](https://github.com/NativeScript/angular/commit/8413e8e049d2bea3bf5a7833ea044663c0065eea))


### Features

* support embedded applications ([#107](https://github.com/NativeScript/angular/issues/107)) ([08df232](https://github.com/NativeScript/angular/commit/08df232f0cb07f4567c415b4d50de9bdeb19ca89))



## [15.0.1](https://github.com/NativeScript/angular/compare/15.0.0...15.0.1) (2022-12-14)


### Bug Fixes

* use inject in ListViewComponent ([#102](https://github.com/NativeScript/angular/issues/102)) ([9fdb0d2](https://github.com/NativeScript/angular/commit/9fdb0d277a3cd0b1c025ebbe109a5cb936ea8425))



## [15.0.0](https://github.com/NativeScript/angular/compare/14.2.7...15.0.0) (2022-11-30)

### Features

* Angular 15 support ([#97](https://github.com/NativeScript/angular/issues/97)) ([51ad39e](https://github.com/NativeScript/angular/commit/51ad39e6c52f99d9e1249efeecc2e61d339cd061))
  

## [14.2.7](https://github.com/NativeScript/angular/compare/14.2.6...14.2.7) (2022-11-30)


### Bug Fixes

* **router:** fix navigation when clearing history and navigating before the navigatedTo event fires ([#100](https://github.com/NativeScript/angular/issues/100)) ([f276f56](https://github.com/NativeScript/angular/commit/f276f5690a9e6dd99fb2a613343fd7f07f8bab33))



## [14.2.6](https://github.com/NativeScript/angular/compare/14.2.5...14.2.6) (2022-11-23)


### Bug Fixes

* read navigation extras from the router navigation instead of using stored values ([#88](https://github.com/NativeScript/angular/issues/88)) ([2e475f9](https://github.com/NativeScript/angular/commit/2e475f95f31d023c1d49f870e7c1d1290341840a))
* use changeDetectorRef.detectChanges() instead of detectChanges() private api ([#99](https://github.com/NativeScript/angular/issues/99)) ([4e33561](https://github.com/NativeScript/angular/commit/4e335613e6fd23ed541a89691c0842975ab789c1))
* use correct EnvironmentalInjector in page-router-outlet ([#94](https://github.com/NativeScript/angular/issues/94)) ([6623002](https://github.com/NativeScript/angular/commit/66230021603140cb352a335057687b1bd49438f6))



## [14.2.5](https://github.com/NativeScript/angular/compare/14.2.4...14.2.5) (2022-10-04)


### Bug Fixes

* remove child from previous parent if needed due to animations ([#93](https://github.com/NativeScript/angular/issues/93)) ([5040000](https://github.com/NativeScript/angular/commit/50400006f4d071b3752416351072db25a8c8a3af))



## [14.2.4](https://github.com/NativeScript/angular/compare/14.2.3...14.2.4) (2022-09-22)


### Bug Fixes

* **animations:** no known animation properties specified ([#91](https://github.com/NativeScript/angular/issues/91)) ([3c80919](https://github.com/NativeScript/angular/commit/3c80919a2083ae2c085cd7356f4c88f9b943657c))



## [14.2.3](https://github.com/NativeScript/angular/compare/14.2.2...14.2.3) (2022-09-13)


### Bug Fixes

* correctly reassign siblings in linked list ([#89](https://github.com/NativeScript/angular/issues/89)) ([a7527c9](https://github.com/NativeScript/angular/commit/a7527c99f392faadf6d84a42823eb798de3c151a))
* modal beforeClosed and afterClosed consistency between platforms ([#87](https://github.com/NativeScript/angular/issues/87)) ([ad3e47c](https://github.com/NativeScript/angular/commit/ad3e47c40af5f07aae6fc1fccf6f8ce49d457384))



## [14.2.2](https://github.com/NativeScript/angular/compare/14.2.1...14.2.2) (2022-09-10)


### Bug Fixes

* better handling of parentNode on detached elements ([#86](https://github.com/NativeScript/angular/issues/86)) ([8777f57](https://github.com/NativeScript/angular/commit/8777f5713ceb1c39c817b4c8e846817a1128161d))



## [14.2.1](https://github.com/NativeScript/angular/compare/14.2.0...14.2.1) (2022-09-08)


### Bug Fixes

* listview node handling ([455d21d](https://github.com/NativeScript/angular/commit/455d21db486d73613e79e5cc78cd172144491cfb))



# [14.2.0](https://github.com/NativeScript/angular/compare/14.0.4...14.2.0) (2022-08-27)


### Bug Fixes

* patch showModal call in zone ([#83](https://github.com/NativeScript/angular/issues/83)) ([7b8389e](https://github.com/NativeScript/angular/commit/7b8389e69096313a899af316dc7e9349be139db4))


### Features

* Angular 14.2.0 ([#84](https://github.com/NativeScript/angular/issues/84)) ([5a976a2](https://github.com/NativeScript/angular/commit/5a976a29c966bfde94af5297e97003cfb860dc3e))
* support adding TextNode elements (automatically sets text property by default) ([#80](https://github.com/NativeScript/angular/issues/80)) ([1be9c3a](https://github.com/NativeScript/angular/commit/1be9c3a441023f4fa7cc0fce1e9bdcf3e0fd8aa4))



## [14.0.4](https://github.com/NativeScript/angular/compare/14.0.3...14.0.4) (2022-08-05)


### Bug Fixes

* router outlet back navigation resilience ([#79](https://github.com/NativeScript/angular/issues/79)) ([bebcde2](https://github.com/NativeScript/angular/commit/bebcde23c4d6a392638c23ec1e2bc63b06a9b43e))



## [14.0.3](https://github.com/NativeScript/angular/compare/14.0.1...14.0.3) (2022-07-02)


### Bug Fixes

* load pages in location instead of in appRef ([#74](https://github.com/NativeScript/angular/issues/74)) ([33d4dc6](https://github.com/NativeScript/angular/commit/33d4dc6f836b40128b9abb12307f3b7f822c6c75))
* remove deep import of @nativescript/core ([0aacde2](https://github.com/NativeScript/angular/commit/0aacde244b1a8ba759d0adc10267218de8cc73b5))



## [14.0.1](https://github.com/NativeScript/angular/compare/14.0.0...14.0.1) (2022-06-23)


### Bug Fixes

* handle standalone component routing with loadComponent ([#73](https://github.com/NativeScript/angular/issues/73)) ([4a5ea46](https://github.com/NativeScript/angular/commit/4a5ea4675c5cb576add6ea0afc96c4b11e395d88))



# [14.0.0](https://github.com/NativeScript/angular/compare/13.0.4...14.0.0) (2022-06-15)


### Features

* Angular 14 ([#72](https://github.com/NativeScript/angular/issues/72)) ([af32ad7](https://github.com/NativeScript/angular/commit/af32ad7dd8a0eedb1702917e8207fcb55230b900))



## [13.0.4](https://github.com/NativeScript/angular/compare/13.0.3...13.0.4) (2022-05-31)


### Bug Fixes

* correctly zone patch FileReader ([#67](https://github.com/NativeScript/angular/issues/67)) ([ff71723](https://github.com/NativeScript/angular/commit/ff71723a5e21cc279bc9c65f0b8d4dbdd24e6176))
* resolve routing component cleanup, preserve query params and replaceUrl ([#69](https://github.com/NativeScript/angular/issues/69)) ([69f94bf](https://github.com/NativeScript/angular/commit/69f94bfb49eef5f079bb81d43a54e7247003845b))
* support css variables in dynamic style ([#68](https://github.com/NativeScript/angular/issues/68)) ([8fa3c1d](https://github.com/NativeScript/angular/commit/8fa3c1deb464ebbad18b176984dec087f16c4e7f))



## [13.0.3](https://github.com/NativeScript/angular/compare/13.0.2...13.0.3) (2022-02-28)


### Bug Fixes

* look for correct outlet to back to ([#58](https://github.com/NativeScript/angular/issues/58)) ([b782e36](https://github.com/NativeScript/angular/commit/b782e36236ee11aead05a97462801021b81276ea))
* nested modal should work under new api ([#59](https://github.com/NativeScript/angular/issues/59)) ([74cc41f](https://github.com/NativeScript/angular/commit/74cc41fffc3a927942edb5c9c077fc2be9df4182))



## [13.0.2](https://github.com/NativeScript/angular/compare/13.0.1...13.0.2) (2022-02-12)


### Bug Fixes

* restrict nested outlet back navigation scope ([#54](https://github.com/NativeScript/angular/issues/54)) ([5a88bc2](https://github.com/NativeScript/angular/commit/5a88bc2392e66c2afb9eb72d728ded1912d01b98))
* **zone:** main thread promise handling issue ([44cf00e](https://github.com/NativeScript/angular/commit/44cf00eb044ebfc4852b15534b8ea2ad69610d02))


### Features

* **modals:** closed$ and ability to access ModalDialogParams outside of component context ([a18bd18](https://github.com/NativeScript/angular/commit/a18bd187752bc0715bd95da16636ca272d7b04cb))
* use compilationMode 'full' ([a4972cc](https://github.com/NativeScript/angular/commit/a4972cc759e3a0b4fdc94582d27060b4bcb32de8))



## [13.0.1](https://github.com/NativeScript/angular/compare/13.0.0...13.0.1) (2022-01-17)


### Bug Fixes

* use new import.meta.webpackHmr to account for esm ([#51](https://github.com/NativeScript/angular/issues/51)) ([cd934e1](https://github.com/NativeScript/angular/commit/cd934e1adefe48dc0631c621c5f0fec5c2b85bc1))



# [13.0.0](https://github.com/NativeScript/angular/compare/12.2.0...13.0.0) (2021-12-22)


### Features

* Angular 13 ([#42](https://github.com/NativeScript/angular/issues/42)) ([f80842e](https://github.com/NativeScript/angular/commit/f80842eb0740ed5eb4ff0ef97cab36b98eb365d9))



# [12.2.0](https://github.com/NativeScript/angular/compare/12.0.6...12.2.0) (2021-09-09)


### Bug Fixes

* force trigger CD on navigation ([#27](https://github.com/NativeScript/angular/issues/27)) ([343e139](https://github.com/NativeScript/angular/commit/343e139e845ecb28c407c6f2e29aed820ed60f3c))
* guard around empty cache ([#34](https://github.com/NativeScript/angular/issues/34)) ([ea8ba37](https://github.com/NativeScript/angular/commit/ea8ba37b08bf4e86d23f593a32e3646527a2fbca))
* **list-view:** try to unwrap component views ([#33](https://github.com/NativeScript/angular/issues/33)) ([81d7ffb](https://github.com/NativeScript/angular/commit/81d7ffb15c170943f39a8c33071822df80896f76))
* listview template height handling with detectChanges ([60eeb72](https://github.com/NativeScript/angular/commit/60eeb72d7a9fa241f1a9d9a22a66f59870bb1f3d))


### Features

* provide custom optimized NgZone ([#26](https://github.com/NativeScript/angular/issues/26)) ([b99210c](https://github.com/NativeScript/angular/commit/b99210ce753344a25a666d3499ac4c82bcb728ae))
* provide TEMPLATED_ITEMS_COMPONENT ([#32](https://github.com/NativeScript/angular/issues/32)) ([303b642](https://github.com/NativeScript/angular/commit/303b64281d19d8d6781ca17d873b82efa609f1dc))
* **zone.js:** patch Utils threading functions ([#31](https://github.com/NativeScript/angular/issues/31)) ([13b2ea8](https://github.com/NativeScript/angular/commit/13b2ea835a199b4f69c192e134cbf9056b1caaf6))



## [12.0.6](https://github.com/NativeScript/angular/compare/12.0.5...12.0.6) (2021-07-21)


### Bug Fixes

* **dialogs:** modal handling ([#18](https://github.com/NativeScript/angular/issues/18)) ([5bfafd1](https://github.com/NativeScript/angular/commit/5bfafd1815e080439929bc5a144efa25cab222c9))
* **list-view:** always set a default template ([#16](https://github.com/NativeScript/angular/issues/16)) ([44d0d88](https://github.com/NativeScript/angular/commit/44d0d883a6fa4536faa96152e61eddf3f5587a0b))
* **zone.js:** correctly patch es6 classes ([#15](https://github.com/NativeScript/angular/issues/15)) ([2dca0ce](https://github.com/NativeScript/angular/commit/2dca0ce150bbd7a797cdfc81656b67e7b65351ee))



## [12.0.5](https://github.com/NativeScript/angular/compare/12.0.4...12.0.5) (2021-07-01)


### Bug Fixes

* platform filter directives ([#11](https://github.com/NativeScript/angular/issues/11)) ([b3d93b4](https://github.com/NativeScript/angular/commit/b3d93b4ded6a5885bc53a3bc58b5bd1ecccd37cb))



## [12.0.4](https://github.com/NativeScript/angular/compare/12.0.2...12.0.4) (2021-06-28)


### Bug Fixes

* **list-view:** ensure templates are in a consistent state on itemLoa… ([#10](https://github.com/NativeScript/angular/issues/10)) ([1c842f8](https://github.com/NativeScript/angular/commit/1c842f880beaa21eaf6bfd77b0d5246a83cfc136))



## [12.0.2](https://github.com/NativeScript/angular/compare/12.0.1...12.0.2) (2021-06-17)


### Bug Fixes

* export AppHostView ([601b080](https://github.com/NativeScript/angular/commit/601b080de38eff91b5e40aed44fbb9782d08c05a))



## [12.0.1](https://github.com/NativeScript/angular/compare/12.0.0...12.0.1) (2021-06-10)


### Bug Fixes

* backport tab-view ([#5](https://github.com/NativeScript/angular/issues/5)) ([8e121dd](https://github.com/NativeScript/angular/commit/8e121dd1faeccf3b820420c5a1c32f35296c48c0))



# 12.0.0 (2021-06-08)

* Angular 12 compatibility with a new revamped engine.



