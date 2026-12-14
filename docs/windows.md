# Windows

`@nativescript/core` 9.1 models every surface an app renders in as a `NativeWindow`: an iOS scene, an Android activity. An app can have several open at once (iPad multitasking, Android multi-window, `Application.openWindow()`).

`runNativeScriptAngularApp` renders into windows in one of two ways.

## One window: `appModuleBootstrap`

What apps use today. It keeps working unchanged, with or without NativeWindow support in core:

```ts
runNativeScriptAngularApp({
  appModuleBootstrap: () => bootstrapApplication(AppComponent, appConfig),
});
```

The app renders in the first window. Additional windows are not handled by Angular.

## Several windows: `window`

```ts
runNativeScriptAngularApp({
  window: (ctx) => bootstrapApplication(ctx.isPrimary ? AppComponent : DocumentWindowComponent, appConfig, ctx),
});
```

`window` is called for every window that needs content, the first one included. It receives a `NativeScriptWindowContext`:

| Field               |                                                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `window`            | the `NativeWindow` asking for content; `null` on cores without NativeWindow, where there is a single window                               |
| `isPrimary`, `data` | whether it is the primary window, and the data it was opened with (`Application.openWindow({ data })`; restored by iOS scene restoration) |
| `host`              | the view to bootstrap the window's root component into                                                                                    |
| `directives`        | directives to apply to that root component; pass them through unchanged                                                                   |
| `platformRef`       | the platform every application shares                                                                                                     |
| `appRef`            | the shared application, when `application` is set                                                                                         |
| `reason`            | `applaunch`, or `hotreload` when an HMR reboot rebuilds an open window                                                                    |

and returns what it bootstrapped:

| Return                           | Destroyed when the window closes                 |
| -------------------------------- | ------------------------------------------------ |
| `ApplicationRef` / `NgModuleRef` | the whole application: it belongs to this window |
| `ComponentRef`                   | the component only: its application is shared    |
| `null` / `undefined`             | nothing: the window is not handled by Angular    |

Choose the window's content from `data` rather than from state held in memory: iOS hands the same `data` back when it restores a scene after a relaunch.

### One application per window

Hand the context to `bootstrapApplication` (or `createApplication`) as its third argument:

```ts
window: (ctx) => bootstrapApplication(AppComponent, appConfig, ctx),
```

Each window gets an application of its own; they share only the platform. State that has to be the same in every window lives in `providedIn: 'platform'` services or in providers passed to `platform`:

```ts
runNativeScriptAngularApp({
  platform: () => platformNativeScript([{ provide: SESSION, useClass: Session }]),
  window: (ctx) => bootstrapApplication(AppComponent, appConfig, ctx),
});
```

### One application shared by every window

Create it with `application` and bootstrap each window's root component into it:

```ts
runNativeScriptAngularApp({
  application: ({ platformRef }) => createApplication(appConfig, { platformRef }),
  window: ({ appRef, host, directives, isPrimary }) =>
    bootstrapComponent(appRef, isPrimary ? AppComponent : DocumentWindowComponent, { hostElement: host, directives }),
});
```

`bootstrapComponent` does what `appRef.bootstrap()` does: it renders the component, lists it in `appRef.components` and runs the `APP_BOOTSTRAP_LISTENER`s, which start the router's initial navigation. Use it instead of `appRef.bootstrap(cmp, { hostElement })`, which only accepts a DOM `Element` as host and throws on NativeScript. Angular's router starts its initial navigation for the first component of an application only, so with a shared application only the first window gets one.

Root services are shared by every window. State that belongs to one window goes in the providers of that window's root component (`@Component({ providers })`).

`application` runs when the first window asks for content, so a launch that opens no window does not create it. If the shared application is destroyed, the next window creates it again.

The two styles mix: `window` can return a `ComponentRef` of the shared application for some windows and an `ApplicationRef` of their own for others.

## One-time setup and the platform

Both styles take `initialize` and `platform`:

```ts
runNativeScriptAngularApp({
  initialize: () => {
    initCrashReporting();
    initPushNotifications();
  },
  platform: () => platformNativeScript([{ provide: SESSION, useClass: Session }]),
  appModuleBootstrap: () => bootstrapApplication(AppComponent, appConfig),
});
```

- **`initialize`** runs once per JS context, before the platform and any application exist. It runs at core's `ready` event, so on every launch, including one that opens no window (a push notification, a background fetch). An HMR reboot does not run it again. Its result is not awaited: async setup an application depends on belongs in that application's `provideAppInitializer`. On cores without NativeWindow, which have no `ready` event, it runs right before the first bootstrap.
- **`platform`** creates the platform every application shares (default: `platformNativeScript()`), right before the first application. It is called again whenever the platform was destroyed (an HMR reboot does that), so create the platform inside it: returning one that is already destroyed throws.

Nothing else is created until a window asks for content, so a launch that opens no window costs only `initialize`.

## Which window am I in?

Inject `NATIVE_WINDOW`:

```ts
private readonly window = inject(NATIVE_WINDOW);
```

- In an application created for one window (`bootstrapApplication(Cmp, config, ctx)`), it is that window everywhere, root services included.
- Under a root component bootstrapped with `directives` (the shared application), it is that window for the component and everything below it. Root services of the shared application get `null`; pass them the window, or use `Application.primaryWindow` / `Application.activeWindow`.
- In apps run through `appModuleBootstrap`, it is `null`.

`getWindowOfView(view)` answers the same question for a view at runtime.

Dialogs opened without a `viewContainerRef` open in the window of the injector they are opened from, then in the active window.

## Lifecycle

- **First window.** It keeps receiving the legacy `launch` event, so code listening to it keeps working. Other windows get their content through core's window content resolver; a resolver set before `runNativeScriptAngularApp` is still asked about windows `window` does not handle.
- **Window closed.** What `window` returned for it is destroyed, as in the table above.
- **Window detached** (an iOS scene disconnect, an Android activity recreation). Nothing is destroyed: the same window re-attaches.
- **`exit`.** Every window's content and the shared application are destroyed. The platform stays. On Android the process can outlive `exit`; the next window creates the applications again.
- **Asynchronous bootstrap.** When `window` (or `application`) does not resolve synchronously, the window shows `launchView` meanwhile, if one is set.
- **HMR.** A reboot destroys every window's content and the shared application (and the platform, unless `dispose({ disposePlatform: false })`), then calls `platform`, `application` and `window` again for every window that is still open. `initialize` is not called again. See [dev-api.md](./dev-api.md).

`embedded` and `loadingModule` are only supported with `appModuleBootstrap`.
