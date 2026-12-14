import type { Injector, Type } from '@angular/core';
import type { View } from '@nativescript/core';
import { NativeDialog, type NativeDialogConfig } from '@nativescript/angular';
import { componentKey, latestComponent } from './component-registry.js';
import { hmrLog } from './log.js';

export interface PreservedDialog {
  component: Type<unknown>;
  /** Registry key of `component`, to find its class after the module is re-evaluated. */
  key: string | undefined;
  config: NativeDialogConfig;
}

const ROOT_VIEW_WAIT_MS = 1000;

// Module state, per window: kept until a rebooted app reopens the dialogs, so failed reboots keep them.
const pending = new Map<string, PreservedDialog[]>();

// Private on `NativeDialogRef` and on core's `View`: there is no public way to close a modal without its animation.
interface DialogRefInternals {
  _nativeModalRef?: { parentView?: { _modalAnimatedOptions?: boolean[] } };
}

/** Saves the component dialogs open in the window's app, to reopen them after the reboot. */
export function captureDialogs(key: string, injector: Injector): PreservedDialog[] {
  const open = injector.get(NativeDialog, null)?.openDialogs ?? [];
  const dialogs: PreservedDialog[] = [];
  for (const ref of open) {
    const component = (ref.componentInstance as object | null | undefined)?.constructor as Type<unknown> | undefined;
    // Template dialogs have no component instance to reopen.
    if (!component || component === Object) {
      continue;
    }
    // Absent from older @nativescript/angular releases that the peer range still admits.
    const config = ref.config as NativeDialogConfig | undefined;
    if (!config) {
      hmrLog(`cannot reopen dialog ${component.name}: NativeDialogRef has no config`);
      continue;
    }
    suppressCloseAnimation(ref as unknown as DialogRefInternals);
    dialogs.push({ component, key: componentKey(component), config });
  }
  // A reboot before the last one reopened its dialogs keeps them.
  if (dialogs.length || !pending.has(key)) {
    pending.set(key, dialogs);
  }
  return pending.get(key) ?? [];
}

/** Reopens the window's saved dialogs, with the edited component classes, once its root view loaded. */
export async function restoreDialogs(
  key: string,
  injector: Injector,
  rootView: () => View | null | undefined,
): Promise<void> {
  const dialogs = pending.get(key);
  pending.delete(key);
  if (!dialogs?.length) {
    return;
  }
  if (!(await whenLoaded(rootView))) {
    hmrLog('dialog restore skipped: root view never loaded');
    return;
  }
  const dialog = injector.get(NativeDialog);
  for (const { component, key: registryKey, config } of dialogs) {
    const fresh = latestComponent<Type<unknown>>(registryKey) ?? component;
    try {
      // The original view container and injector were destroyed with the previous app.
      dialog.open(fresh, {
        ...config,
        viewContainerRef: undefined,
        injector: undefined,
        renderIn: 'root',
        nativeOptions: { ...config.nativeOptions, animated: false },
      });
      hmrLog(`reopened dialog ${component.name}`);
    } catch (err) {
      hmrLog(`could not reopen dialog ${component.name}: ${(err as Error)?.message ?? err}`);
    }
  }
}

// The disposing app closes its modals; skip the close animation so the reopen looks seamless.
function suppressCloseAnimation(ref: DialogRefInternals): void {
  const animated = ref._nativeModalRef?.parentView?._modalAnimatedOptions;
  if (animated?.length) {
    animated[animated.length - 1] = false;
  }
}

function whenLoaded(rootView: () => View | null | undefined): Promise<boolean> {
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (rootView()?.isLoaded) {
        // Let the new root finish attaching before presenting on top of it.
        setTimeout(() => resolve(true));
      } else if (Date.now() - started < ROOT_VIEW_WAIT_MS) {
        setTimeout(check, 16);
      } else {
        resolve(false);
      }
    };
    check();
  });
}
