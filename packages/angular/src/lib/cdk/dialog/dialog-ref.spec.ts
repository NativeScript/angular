const injected = vi.hoisted(() => new Map<unknown, unknown>());

vi.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  Optional: () => () => undefined,
  InjectionToken: class {
    constructor(readonly description: string) {}
  },
  Injector: { create: vi.fn((options: unknown) => options) },
  TemplateRef: class {},
  inject: (token: unknown) => injected.get(token) ?? null,
}));
vi.mock('@nativescript/core', () => ({ ContentView: class {}, Frame: class {}, View: class {} }));
vi.mock('../../app-host-view', () => ({ AppHostView: class {}, AppHostAsyncView: class {} }));
vi.mock('../../legacy/router/ns-location-strategy', () => ({ NSLocationStrategy: class {} }));
vi.mock('../../utils/general', () => ({ didModalOpen: () => true, once: (fn: () => void) => fn }));
vi.mock('../../view-refs', () => ({ NgViewRef: class {} }));
vi.mock('../../window', () => ({ NATIVE_WINDOW: 'NATIVE_WINDOW', getDefaultRootView: () => ({}) }));
vi.mock('../detached-loader', () => ({ DetachedLoader: class {} }));
vi.mock('../portal/common', () => ({ ComponentPortal: class {}, TemplatePortal: class {} }));
vi.mock('../portal/nsdom-portal-outlet', () => ({ NativeScriptDomPortalOutlet: class {} }));

import { Injector } from '@angular/core';
import { NATIVE_DIALOG_DEFAULT_OPTIONS, NativeDialog } from './dialog-services';
import { NativeModalRef } from './native-modal-ref';

class DialogComponent {}

function createDialog(defaults?: object) {
  injected.clear();
  injected.set(Injector, { get: () => null });
  if (defaults) {
    injected.set(NATIVE_DIALOG_DEFAULT_OPTIONS, defaults);
  }
  return new NativeDialog();
}

describe('NativeDialogRef.config', () => {
  beforeEach(() => {
    vi.spyOn(NativeModalRef.prototype, 'attachComponentPortal').mockReturnValue({ instance: {} } as never);
  });

  afterEach(() => vi.restoreAllMocks());

  it('is the config the dialog was opened with, defaults included', () => {
    const dialog = createDialog({ disableClose: true, nativeOptions: { fullscreen: true } });

    const ref = dialog.open(DialogComponent, { data: { id: 1 }, disableClose: false });

    expect(ref.config).toMatchObject({ data: { id: 1 }, disableClose: false, nativeOptions: { fullscreen: true } });
    expect(dialog.openDialogs[0].config).toBe(ref.config);
  });

  it('carries the NativeDialogConfig defaults when opened without a config', () => {
    const ref = createDialog().open(DialogComponent);

    expect(ref.config).toMatchObject({
      renderIn: 'viewContainerRef',
      data: null,
      disableClose: false,
      closeOnNavigation: true,
    });
  });
});
