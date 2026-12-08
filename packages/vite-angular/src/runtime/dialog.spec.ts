import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rootView: { isLoaded: true }, NativeDialog: class {} }));
vi.mock('@nativescript/core', () => ({ Application: { getRootView: () => mocks.rootView } }));
vi.mock('@nativescript/angular', () => ({ NativeDialog: mocks.NativeDialog }));

import { COMPONENT_REGISTRY_SYMBOL } from './component-registry.js';

let dialogs: typeof import('./dialog.js');

class DialogComponent {}

function fakeRef() {
  const closed = new Subject<void>();
  const animated = [true];
  const ref = {
    afterClosed: () => closed,
    _nativeModalRef: { parentView: { _modalAnimatedOptions: animated } },
  } as any;
  return { ref, closed, animated };
}

function fakeInjector() {
  const dialog = { open: vi.fn() };
  return { dialog, injector: { get: (token: unknown) => (token === mocks.NativeDialog ? dialog : null) } as any };
}

function components(): Map<string, unknown> {
  const g = globalThis as unknown as Record<symbol, Map<string, unknown>>;
  return (g[COMPONENT_REGISTRY_SYMBOL] ??= new Map());
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  components().clear();
  dialogs = await import('./dialog.js');
});

afterEach(() => vi.useRealTimers());

describe('dialog restore', () => {
  it('reopens preserved dialogs without animation, using the class its re-evaluated module registered', async () => {
    components().set('/app/dialog.component.ts#DialogComponent', DialogComponent);
    const { ref, animated } = fakeRef();
    dialogs.trackDialog({
      ref,
      component: DialogComponent,
      config: { preserveOnHmr: true, data: { id: 1 }, nativeOptions: { fullscreen: true } } as any,
    });
    const saved = dialogs.dialogParticipant(fakeInjector().injector).save();
    expect(animated).toEqual([false]);

    class FreshDialogComponent {}
    components().set('/app/dialog.component.ts#DialogComponent', FreshDialogComponent);
    const { dialog, injector } = fakeInjector();
    const restored = dialogs.dialogParticipant(injector).restore(saved);
    await vi.runAllTimersAsync();
    await restored;

    expect(dialog.open).toHaveBeenCalledTimes(1);
    const [component, config] = dialog.open.mock.calls[0];
    expect(component).toBe(FreshDialogComponent);
    expect(config).toMatchObject({
      data: { id: 1 },
      renderIn: 'root',
      nativeOptions: { fullscreen: true, animated: false },
    });
  });

  it('reopens with the original class when its module never registered it', async () => {
    dialogs.trackDialog({ ref: fakeRef().ref, component: DialogComponent, config: { preserveOnHmr: true } as any });
    const saved = dialogs.dialogParticipant(fakeInjector().injector).save();
    const { dialog, injector } = fakeInjector();
    const restored = dialogs.dialogParticipant(injector).restore(saved);
    await vi.runAllTimersAsync();
    await restored;
    expect(dialog.open.mock.calls[0][0]).toBe(DialogComponent);
  });

  it('ignores dialogs that did not opt in or were already closed', async () => {
    dialogs.trackDialog({ ref: fakeRef().ref, component: DialogComponent, config: { preserveOnHmr: false } as any });
    const closed = fakeRef();
    dialogs.trackDialog({ ref: closed.ref, component: DialogComponent, config: { preserveOnHmr: true } as any });
    closed.closed.next();

    const saved = dialogs.dialogParticipant(fakeInjector().injector).save();
    const { dialog, injector } = fakeInjector();
    await dialogs.dialogParticipant(injector).restore(saved);
    await vi.runAllTimersAsync();

    expect(saved).toEqual([]);
    expect(dialog.open).not.toHaveBeenCalled();
  });
});
