import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ NativeDialog: class {} }));
vi.mock('@nativescript/angular', () => ({ NativeDialog: mocks.NativeDialog }));

import { COMPONENT_REGISTRY_SYMBOL } from './component-registry.js';

let dialogs: typeof import('./dialog.js');

class DialogComponent {}

function openDialog(component: unknown, config: Record<string, unknown> | undefined) {
  const animated = [true];
  const ref = {
    componentInstance: component ? new (component as new () => object)() : undefined,
    config,
    _nativeModalRef: { parentView: { _modalAnimatedOptions: animated } },
  };
  return { ref, animated };
}

function fakeInjector(open: unknown[] = []) {
  const dialog = { open: vi.fn(), openDialogs: open };
  return { dialog, injector: { get: (token: unknown) => (token === mocks.NativeDialog ? dialog : null) } as any };
}

const loaded = () => ({ isLoaded: true }) as any;

function components(): Map<string, unknown> {
  const g = globalThis as unknown as Record<symbol, Map<string, unknown>>;
  return (g[COMPONENT_REGISTRY_SYMBOL] ??= new Map());
}

async function restore(key: string, injector: unknown, rootView = loaded) {
  const restored = dialogs.restoreDialogs(key, injector as any, rootView);
  await vi.runAllTimersAsync();
  await restored;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  components().clear();
  dialogs = await import('./dialog.js');
});

afterEach(() => vi.useRealTimers());

describe('dialog restore', () => {
  it('reopens open dialogs without animation, using the class its re-evaluated module registered', async () => {
    components().set('/app/dialog.component.ts#DialogComponent', DialogComponent);
    const { ref, animated } = openDialog(DialogComponent, { data: { id: 1 }, nativeOptions: { fullscreen: true } });
    dialogs.captureDialogs('primary', fakeInjector([ref]).injector);
    expect(animated).toEqual([false]);

    class FreshDialogComponent {}
    components().set('/app/dialog.component.ts#DialogComponent', FreshDialogComponent);
    const { dialog, injector } = fakeInjector();
    await restore('primary', injector);

    expect(dialog.open).toHaveBeenCalledTimes(1);
    const [component, config] = dialog.open.mock.calls[0];
    expect(component).toBe(FreshDialogComponent);
    expect(config).toMatchObject({
      data: { id: 1 },
      renderIn: 'root',
      viewContainerRef: undefined,
      injector: undefined,
      nativeOptions: { fullscreen: true, animated: false },
    });
  });

  it('reopens with the original class when its module never registered it', async () => {
    dialogs.captureDialogs('primary', fakeInjector([openDialog(DialogComponent, {}).ref]).injector);
    const { dialog, injector } = fakeInjector();

    await restore('primary', injector);

    expect(dialog.open.mock.calls[0][0]).toBe(DialogComponent);
  });

  it('skips template dialogs', async () => {
    const template = openDialog(undefined, {}).ref;
    expect(dialogs.captureDialogs('primary', fakeInjector([template]).injector)).toEqual([]);
  });

  it('skips a dialog whose ref has no config', async () => {
    const { ref, animated } = openDialog(DialogComponent, undefined);
    expect(dialogs.captureDialogs('primary', fakeInjector([ref]).injector)).toEqual([]);
    expect(animated).toEqual([true]);
  });

  it('keeps unrestored dialogs when the next reboot finds none open', async () => {
    dialogs.captureDialogs('primary', fakeInjector([openDialog(DialogComponent, {}).ref]).injector);

    // The rebooted app failed before it reopened them, then the next edit reboots again.
    expect(dialogs.captureDialogs('primary', fakeInjector([]).injector)).toHaveLength(1);
  });

  it('reopens each window’s dialogs in that window', async () => {
    dialogs.captureDialogs('w2', fakeInjector([openDialog(DialogComponent, {}).ref]).injector);
    const primary = fakeInjector();
    const second = fakeInjector();

    await restore('primary', primary.injector);
    await restore('w2', second.injector);

    expect(primary.dialog.open).not.toHaveBeenCalled();
    expect(second.dialog.open).toHaveBeenCalledTimes(1);
  });

  it('gives up when the root view never loads', async () => {
    dialogs.captureDialogs('primary', fakeInjector([openDialog(DialogComponent, {}).ref]).injector);
    const { dialog, injector } = fakeInjector();

    await restore('primary', injector, () => ({ isLoaded: false }) as any);

    expect(dialog.open).not.toHaveBeenCalled();
  });
});
