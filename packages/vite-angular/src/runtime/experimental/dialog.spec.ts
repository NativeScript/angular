import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  NativeDialog: class {},
  getComponentDef: vi.fn((type: { ɵcmp?: unknown }) => type.ɵcmp ?? null),
}));
vi.mock('@nativescript/angular', () => ({ NativeDialog: mocks.NativeDialog }));
vi.mock('@angular/core', () => ({ ɵgetComponentDef: mocks.getComponentDef }));

let dialogs: typeof import('./dialog.js');

const FILE = 'apps/app/src/app/dialog.component.ts';

class DialogComponent {
  static ɵcmp = { debugInfo: { className: 'DialogComponent', filePath: FILE, lineNumber: 3 } };
}

function openDialog(component: unknown, config: Record<string, unknown> | undefined) {
  return { componentInstance: component ? new (component as new () => object)() : undefined, config };
}

function fakeDialog(open: unknown[] = []) {
  return { open: vi.fn(), openDialogs: open } as any;
}

const loaded = () => ({ isLoaded: true }) as any;

async function restore(
  key: string,
  dialog: ReturnType<typeof fakeDialog>,
  load: (file: string) => Promise<Record<string, unknown>> = () => Promise.resolve({}),
  rootView = loaded,
) {
  const restored = dialogs.restoreDialogs(key, () => dialog, rootView, load);
  await vi.runAllTimersAsync();
  await restored;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  dialogs = await import('./dialog.js');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('dialog restore', () => {
  it('reopens open dialogs without animation, with the class their module exports now', async () => {
    dialogs.captureDialogs(
      'primary',
      fakeDialog([openDialog(DialogComponent, { data: { id: 1 }, nativeOptions: { fullscreen: true } })]),
    );

    class EditedDialogComponent {}
    const load = vi.fn(() => Promise.resolve({ DialogComponent: EditedDialogComponent }));
    const dialog = fakeDialog();
    await restore('primary', dialog, load);

    expect(load).toHaveBeenCalledWith(FILE);
    expect(dialog.open).toHaveBeenCalledTimes(1);
    const [component, config] = dialog.open.mock.calls[0];
    expect(component).toBe(EditedDialogComponent);
    expect(config).toMatchObject({
      data: { id: 1 },
      renderIn: 'root',
      viewContainerRef: undefined,
      injector: undefined,
      nativeOptions: { fullscreen: true, animated: false },
    });
  });

  it('reopens with the original class, and warns, when its module cannot be loaded', async () => {
    dialogs.captureDialogs('primary', fakeDialog([openDialog(DialogComponent, {})]));
    const dialog = fakeDialog();

    await restore('primary', dialog, () => Promise.reject(new Error('404')));

    expect(dialog.open.mock.calls[0][0]).toBe(DialogComponent);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('DialogComponent'), expect.any(Error));
  });

  it('reopens with the original class when its module no longer exports it', async () => {
    dialogs.captureDialogs('primary', fakeDialog([openDialog(DialogComponent, {})]));
    const dialog = fakeDialog();

    await restore('primary', dialog, () => Promise.resolve({ RenamedComponent: class {} }));

    expect(dialog.open.mock.calls[0][0]).toBe(DialogComponent);
  });

  it('reopens with the original class when it has no debug info', async () => {
    class NoDebugInfo {}
    dialogs.captureDialogs('primary', fakeDialog([openDialog(NoDebugInfo, {})]));
    const load = vi.fn();
    const dialog = fakeDialog();

    await restore('primary', dialog, load);

    expect(load).not.toHaveBeenCalled();
    expect(dialog.open.mock.calls[0][0]).toBe(NoDebugInfo);
  });

  it('skips template dialogs', () => {
    expect(dialogs.captureDialogs('primary', fakeDialog([openDialog(undefined, {})]))).toEqual([]);
  });

  it('skips a dialog whose ref has no config', () => {
    expect(dialogs.captureDialogs('primary', fakeDialog([openDialog(DialogComponent, undefined)]))).toEqual([]);
  });

  it('keeps unrestored dialogs when the next reboot finds none open', () => {
    dialogs.captureDialogs('primary', fakeDialog([openDialog(DialogComponent, {})]));

    // The rebooted app failed before it reopened them, then the next edit reboots again.
    expect(dialogs.captureDialogs('primary', fakeDialog([]))).toHaveLength(1);
  });

  it('reopens each window’s dialogs in that window', async () => {
    dialogs.captureDialogs('w2', fakeDialog([openDialog(DialogComponent, {})]));
    const primary = fakeDialog();
    const second = fakeDialog();

    await restore('primary', primary);
    await restore('w2', second);

    expect(primary.open).not.toHaveBeenCalled();
    expect(second.open).toHaveBeenCalledTimes(1);
  });

  it('gives up when the root view never loads', async () => {
    dialogs.captureDialogs('primary', fakeDialog([openDialog(DialogComponent, {})]));
    const dialog = fakeDialog();

    await restore('primary', dialog, undefined, () => ({ isLoaded: false }) as any);

    expect(dialog.open).not.toHaveBeenCalled();
  });
});

describe('servedModuleUrl', () => {
  it('asks the dev server for the URL the file is served under', async () => {
    const fetch = vi.fn<(url: string) => Promise<unknown>>(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ url: '/apps/app/src/app/dialog.component.ts?t=5' }) }),
    );
    vi.stubGlobal('fetch', fetch);

    const url = await dialogs.servedModuleUrl(FILE);

    const lookup = new URL(fetch.mock.calls[0][0]);
    expect(lookup.pathname).toBe('/@ns-angular/hmr/module');
    expect(lookup.searchParams.get('file')).toBe(FILE);
    expect(new URL(url).pathname + new URL(url).search).toBe('/apps/app/src/app/dialog.component.ts?t=5');
  });

  it('rejects when the dev server does not serve the file', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: false, status: 404 }));

    await expect(dialogs.servedModuleUrl(FILE)).rejects.toThrow('404');
  });
});
