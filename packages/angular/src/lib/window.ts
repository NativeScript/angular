import { Directive, ElementRef, inject, InjectionToken } from '@angular/core';
import { Application, View } from '@nativescript/core';
import type { NativeWindow } from '@nativescript/core';

/**
 * @internal
 * The window API of `@nativescript/core`, or `null` on cores without NativeWindow.
 */
export function getWindowApi(): typeof Application | null {
  // Typed against core 9.1+, but the app may run an older core without NativeWindow.
  if (typeof Application.setWindowContentResolver === 'function' && typeof Application.getWindows === 'function') {
    return Application;
  }
  return null;
}

/**
 * @internal
 * Every window's root view, each followed by the modals open over it.
 */
export function getRootViews(): View[] {
  const windows = getWindowApi()?.getWindows();
  const roots = (windows?.map((w) => w.rootView) ?? [Application.getRootView()]).filter((root): root is View => !!root);
  // Core keeps a single list of the open modals for the whole application.
  const modals = (roots[0]?._getRootModalViews?.() ?? []) as View[];
  if (!windows) {
    return [...roots, ...modals];
  }
  const views: View[] = [];
  const placed = new Set<View>();
  for (const window of windows) {
    if (!window.rootView) {
      continue;
    }
    views.push(window.rootView);
    for (const modal of modals) {
      if (modal.getNativeWindow?.() === window) {
        views.push(modal);
        placed.add(modal);
      }
    }
  }
  views.push(...modals.filter((modal) => !placed.has(modal)));
  return views;
}

/**
 * @internal
 * Matches CSS again on every window's root view and the modals open over it.
 */
export function restyleRootViews() {
  getRootViews().forEach((view) => view._onCssStateChange());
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
export const NATIVE_WINDOW = new InjectionToken<NativeWindow | null>('NativeScriptNativeWindow', {
  providedIn: 'root',
  factory: () => null,
});

// The host handed to a window's bootstrap is only put in the window after the bootstrap
// returns, so `getNativeWindow()` cannot answer while the tree is being created.
const hostWindows = new WeakMap<View, NativeWindow>();

/** @internal */
export function bindHostToWindow(host: View, window: NativeWindow) {
  hostWindows.set(host, window);
}

/**
 * The window a view is shown in, or `null` when it is in none (or the core has no NativeWindow).
 */
export function getWindowOfView(view: View | null | undefined): NativeWindow | null {
  if (!view) {
    return null;
  }
  const bound = hostWindows.get(view);
  if (bound) {
    return bound;
  }
  const fromCore = view.getNativeWindow?.();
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
export function getDefaultRootView(window?: NativeWindow | null): View | undefined {
  return window?.rootView ?? getWindowApi()?.activeWindow?.rootView ?? Application.getRootView();
}
