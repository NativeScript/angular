import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ setExtension: vi.fn(), prepareHmrReboot: vi.fn(), whenHmrRebootSettled: vi.fn() }));
vi.mock('@nativescript/angular', () => ({
  ɵsetNativeScriptHmrExtension: mocks.setExtension,
  prepareHmrReboot: mocks.prepareHmrReboot,
  whenHmrRebootSettled: mocks.whenHmrRebootSettled,
  NativeDialog: class {},
  NSRouteReuseStrategy: class {},
}));
vi.mock('@nativescript/core', () => ({ Application: { getRootView: () => null } }));
vi.mock('@angular/router', () => ({
  NavigationEnd: class {},
  NavigationCancel: class {},
  NavigationError: class {},
  Router: class {},
}));

describe('runtime entry', () => {
  it("installs @nativescript/angular's HMR extension and re-exports its reboot hooks for the entry boundary", async () => {
    const runtime = await import('./index.js');
    expect(runtime.prepareHmrReboot).toBe(mocks.prepareHmrReboot);
    expect(runtime.whenHmrRebootSettled).toBe(mocks.whenHmrRebootSettled);
    expect(mocks.setExtension).toHaveBeenCalledOnce();
    const extension = mocks.setExtension.mock.calls[0][0];
    expect(Object.keys(extension).sort()).toEqual([
      'dialogOpened',
      'participants',
      'restoringRoute',
      'shareModalHostProps',
      'startPath',
    ]);
    expect(extension.participants({ get: () => null }).map((p: { key: string }) => p.key)).toEqual([
      '@nativescript/vite-angular:route',
      '@nativescript/vite-angular:dialogs',
    ]);
  });
});
