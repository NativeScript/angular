// Runtime-import free so it can be unit tested without Angular or NativeScript.

export interface ModalHostView {
  _dialogFragment?: unknown;
  viewController?: unknown;
  eachChildView?: (callback: (child: ModalHostView) => boolean) => void;
  _addView?: (view: ModalHostView, atIndex?: number) => void;
}

const ADD_VIEW_PATCHED = '__ng_stable_modal_host_add_view__';

let stableModalHost = false;

/**
 * Dev only: present each component dialog through the stable outlet view instead of the
 * component's first view, so an in-place component update (`ɵɵreplaceMetadata`) can replace
 * that view while the modal stays presented. Set through `nsng.configure()`.
 */
export function setStableModalHost(enabled: boolean): void {
  stableModalHost = enabled;
}

export function useStableModalHost(): boolean {
  return stableModalHost && (typeof ngDevMode === 'undefined' || !!ngDevMode);
}

/*
 * Core only sets the modal host props (`_dialogFragment` on Android, `viewController` on iOS) on
 * the presented view, and some lookups only check one parent up, so the props are mirrored onto
 * everything inside the presented outlet.
 */

/** Copies the outlet's modal host props onto every descendant of `root`. */
export function copyModalHostProps(outlet: ModalHostView, root: ModalHostView | undefined): void {
  const { _dialogFragment, viewController } = outlet;
  if (!root || (_dialogFragment == null && viewController == null)) {
    return;
  }
  const visit = (view: ModalHostView) => {
    if (view !== outlet) {
      if (_dialogFragment != null) {
        view._dialogFragment = _dialogFragment;
      }
      if (viewController != null) {
        view.viewController = viewController;
      }
    }
    view.eachChildView?.((child) => {
      visit(child);
      return true;
    });
  };
  visit(root);
}

/** Mirrors the outlet's modal host props now and onto views the component host gains later. */
export function shareModalHostProps(outlet: ModalHostView, componentHost: ModalHostView | undefined): void {
  copyModalHostProps(outlet, outlet);
  const host = componentHost as (ModalHostView & Record<string, unknown>) | undefined;
  if (!host || host[ADD_VIEW_PATCHED] || typeof host._addView !== 'function') {
    return;
  }
  const addView = host._addView.bind(host);
  // The props must exist before _addView, which fires `loaded` on the new view.
  host._addView = (view, atIndex) => {
    copyModalHostProps(outlet, view);
    return addView(view, atIndex);
  };
  host[ADD_VIEW_PATCHED] = true;
}
