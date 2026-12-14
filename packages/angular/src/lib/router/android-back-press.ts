import { DestroyRef, EnvironmentProviders, inject, NgZone, provideEnvironmentInitializer } from '@angular/core';
import { AndroidActivityBackPressedEventData, Application, isAndroid, View } from '@nativescript/core';
import { NavigationManager } from './core/manager';
import { PageStackOutlet } from './page-stack-outlet';

function isInside(view: View, ancestor: View): boolean {
  for (let current = view.parent; current; current = current.parent) {
    if (current === ancestor) {
      return true;
    }
  }
  return false;
}

/**
 * Android's back button goes where the router says, not to `Frame.topmost()`: core only knows which
 * frame navigated last, not which tab is selected, which layer is on top, or which frame inside a page
 * the user is in. The press goes to {@link NavigationManager.nativeBackTarget}, asks that stack's
 * `canDeactivate` guards synchronously, and goes back natively, so the transition and the stack
 * follow the same path as any native back. When nothing in the top layer can go back, the press is
 * left to the platform: a dialog closes, the app goes to the background.
 */
export function provideAndroidBackPress(): EnvironmentProviders {
  return provideEnvironmentInitializer(() => {
    if (!isAndroid) {
      return;
    }
    const manager = inject(NavigationManager);
    const ngZone = inject(NgZone);
    const onBackPressed = (args: AndroidActivityBackPressedEventData) => {
      if (args.cancel) {
        return;
      }
      const target = manager.nativeBackTarget();
      const outlet = target?.presenter instanceof PageStackOutlet ? target.presenter : null;
      if (!target || !outlet) {
        return;
      }
      const frame = outlet.nativeFrame;
      // A press in a dialog the router does not show (core's `showModal` used directly) is core's to handle.
      if (args.object instanceof View && !isInside(frame, args.object)) {
        return;
      }
      args.cancel = true;
      if (ngZone.run(() => target.stack.canNativePop(outlet))) {
        frame.goBack();
      }
    };
    Application.android.on(Application.android.activityBackPressedEvent, onBackPressed);
    inject(DestroyRef).onDestroy(() =>
      Application.android.off(Application.android.activityBackPressedEvent, onBackPressed),
    );
  });
}
