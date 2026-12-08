import type { Injector, Type } from '@angular/core';
import { Application } from '@nativescript/core';
import {
  NativeDialog,
  type NativeDialogConfig,
  type NativeDialogRef,
  type NativeScriptHmrDialogOpened,
  type NativeScriptHmrParticipant,
} from '@nativescript/angular';
import { componentKey, latestComponent } from './component-registry.js';
import { hmrLog } from './log.js';

interface PreservedDialog {
  component: Type<unknown>;
  /** Registry key of `component`, to find its class after the module is re-evaluated. */
  key: string | undefined;
  config: NativeDialogConfig;
}

const ROOT_VIEW_WAIT_MS = 1000;
const open = new Map<NativeDialogRef<unknown>, PreservedDialog>();

export const DIALOG_PARTICIPANT_KEY = '@nativescript/vite-angular:dialogs';

/** Remembers a component dialog opened with `preserveOnHmr` so the next reboot can reopen it. */
export function trackDialog({ ref, component, config }: NativeScriptHmrDialogOpened): void {
  if (!config.preserveOnHmr) {
    return;
  }
  open.set(ref, { component, key: componentKey(component), config });
  ref.afterClosed().subscribe(() => open.delete(ref));
}

export function dialogParticipant(injector: Injector): NativeScriptHmrParticipant {
  return {
    key: DIALOG_PARTICIPANT_KEY,
    save: captureDialogs,
    restore: (dialogs) => restoreDialogs(injector, dialogs as PreservedDialog[]),
  };
}

function captureDialogs(): PreservedDialog[] {
  const dialogs = [...open.entries()].map(([ref, dialog]) => {
    suppressCloseAnimation(ref);
    return dialog;
  });
  open.clear();
  return dialogs;
}

function restoreDialogs(injector: Injector, dialogs: PreservedDialog[] | undefined): Promise<void> | void {
  if (!dialogs?.length) {
    return;
  }
  return whenRootViewLoaded().then((loaded) => {
    if (!loaded) {
      hmrLog('dialog restore skipped: root view never loaded');
      return;
    }
    const dialog = injector.get(NativeDialog);
    for (const { component, key, config } of dialogs) {
      const fresh = latestComponent<Type<unknown>>(key) ?? component;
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
  });
}

// The disposing app closes its modals; skip the close animation so the reopen looks seamless.
function suppressCloseAnimation(ref: NativeDialogRef<unknown>): void {
  const parentView = (ref as unknown as { _nativeModalRef?: { parentView?: { _modalAnimatedOptions?: boolean[] } } })
    ._nativeModalRef?.parentView;
  const animated = parentView?._modalAnimatedOptions;
  if (animated?.length) {
    animated[animated.length - 1] = false;
  }
}

function whenRootViewLoaded(): Promise<boolean> {
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (Application.getRootView()?.isLoaded) {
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
