import { Directive, ElementRef, inject, InjectionToken } from '@angular/core';
import { Application, View } from '@nativescript/core';

/**
 * The part of `@nativescript/core`'s `NativeWindow` (core 9.1+) this package relies on.
 *
 * Declared structurally so the package keeps building and running against cores that
 * predate NativeWindow. A core `NativeWindow` is assignable to it.
 */
export interface NativeScriptWindow {
  readonly id: string;
  readonly isPrimary: boolean;
  readonly state?: 'attached' | 'detached' | 'closed';
  readonly rootView: View | null | undefined;
  setContent(content: View): void;
  close(): void;
}

/**
 * Describes a window asking for content. Mirrors core's `WindowContentRequest`.
 */
export interface NativeScriptWindowRequest {
  window: NativeScriptWindow;
  isPrimary: boolean;
  /** NSUserActivity.userInfo on iOS, intent extras on Android. */
  data?: Record<string, any>;
  ios?: unknown;
  android?: unknown;
}

type WindowContentResolver = (request: NativeScriptWindowRequest) => View | string | null | undefined;

/** @internal */
export interface WindowCapableApplication {
  readonly primaryWindow: NativeScriptWindow | undefined;
  readonly activeWindow: NativeScriptWindow | undefined;
  readonly windowCloseEvent: string;
  getWindows(): NativeScriptWindow[];
  setWindowContentResolver(resolver: WindowContentResolver | null): void;
  getWindowContentResolver(): WindowContentResolver | null;
  /** Present on cores where `exit` re-arms the legacy `launch` event for the next first window. */
  notifyExit?: unknown;
}

/**
 * @internal
 * The window API of `@nativescript/core`, or `null` on cores without NativeWindow.
 */
export function getWindowApi(): WindowCapableApplication | null {
  const app = Application as unknown as Partial<WindowCapableApplication>;
  if (typeof app.setWindowContentResolver === 'function' && typeof app.getWindows === 'function') {
    return app as WindowCapableApplication;
  }
  return null;
}

/**
 * The window a component tree is rendered in.
 *
 * Inside a window's tree it resolves to that window: windows bootstrapped through
 * `runNativeScriptAngularApp({ window })` provide it, either for the whole application
 * (`bootstrapApplication(Cmp, config, ctx)`) or for the component (`NativeWindowHost`).
 * Anywhere else, root services included, it resolves to `null`; use
 * `Application.primaryWindow` / `Application.activeWindow` there.
 */
export const NATIVE_WINDOW = new InjectionToken<NativeScriptWindow | null>('NativeScriptNativeWindow', {
  providedIn: 'root',
  factory: () => null,
});

// The host handed to a window's bootstrap is only put in the window after the bootstrap
// returns, so `getNativeWindow()` cannot answer while the tree is being created.
const hostWindows = new WeakMap<View, NativeScriptWindow>();

/** @internal */
export function bindHostToWindow(host: View, window: NativeScriptWindow) {
  hostWindows.set(host, window);
}

/**
 * The window a view is shown in, or `null` when it is in none (or the core has no NativeWindow).
 */
export function getWindowOfView(view: View | null | undefined): NativeScriptWindow | null {
  if (!view) {
    return null;
  }
  const bound = hostWindows.get(view);
  if (bound) {
    return bound;
  }
  const fromCore = (view as View & { getNativeWindow?: () => NativeScriptWindow | undefined }).getNativeWindow?.();
  return fromCore ?? null;
}

/**
 * Provides `NATIVE_WINDOW` to a root component and its whole tree, resolved from the
 * component's host element. Pass it through `directives` when bootstrapping a window:
 *
 * ```ts
 * window: ({ appRef, host, directives }) => bootstrapComponent(appRef, AppComponent, { hostElement: host, directives }),
 * ```
 */
@Directive({
  providers: [
    {
      provide: NATIVE_WINDOW,
      useFactory: () => inject(NativeWindowHost).window ?? inject(NATIVE_WINDOW, { skipSelf: true }),
    },
  ],
})
export class NativeWindowHost {
  readonly window = getWindowOfView(inject(ElementRef).nativeElement);
}

/**
 * The root view a window-less caller should use: the given window's root, then the active
 * window's, then the application root view.
 * @internal
 */
export function getDefaultRootView(window?: NativeScriptWindow | null): View | undefined {
  return window?.rootView ?? getWindowApi()?.activeWindow?.rootView ?? Application.getRootView();
}
