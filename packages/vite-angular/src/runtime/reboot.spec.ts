import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  captureRoute: vi.fn(),
  restoreRoute: vi.fn(() => Promise.resolve()),
  captureDialogs: vi.fn(),
  restoreDialogs: vi.fn(() => Promise.resolve()),
  resetCompiledComponents: vi.fn(),
}));
vi.mock('@angular/core', () => ({ ɵresetCompiledComponents: mocks.resetCompiledComponents }));
vi.mock('./route.js', () => ({ captureRoute: mocks.captureRoute, restoreRoute: mocks.restoreRoute }));
vi.mock('./dialog.js', () => ({ captureDialogs: mocks.captureDialogs, restoreDialogs: mocks.restoreDialogs }));
vi.mock('@nativescript/core', () => ({ Application: { getRootView: () => null } }));

import { HmrReboots } from './reboot.js';

type Listener = (data: any) => void;

function fakeNsng() {
  const listeners = new Map<string, Listener[]>();
  const api = {
    windows: [] as { window: unknown; ref: { injector: unknown } | null }[],
    stable: { error: undefined as unknown } as { error?: unknown },
    on: (event: string, cb: Listener) => {
      listeners.set(event, [...(listeners.get(event) ?? []), cb]);
      return () => undefined;
    },
    emit: (event: string, data: unknown) => listeners.get(event)?.forEach((cb) => cb(data)),
    getWindows: () => api.windows,
    whenStable: vi.fn(() => Promise.resolve(api.stable)),
  };
  return api;
}

const injector = (name: string) => ({ name });

describe('HmrReboots', () => {
  let nsng: ReturnType<typeof fakeNsng>;
  let reboots: HmrReboots;

  beforeEach(() => {
    vi.clearAllMocks();
    nsng = fakeNsng();
    reboots = new HmrReboots(nsng as any);
  });

  it('clears the compiled component ids before the entry is evaluated again', () => {
    reboots.prepare();

    expect(mocks.resetCompiledComponents).toHaveBeenCalledTimes(1);
  });

  it('saves every window’s state when the running app is disposed for a reboot', () => {
    const second = { id: 'w2', isPrimary: false };
    nsng.windows = [
      { window: { id: 'w1', isPrimary: true }, ref: { injector: injector('main') } },
      { window: second, ref: { injector: injector('second') } },
    ];

    reboots.prepare();
    nsng.emit('beforeDispose', { reason: 'hotreload' });

    expect(mocks.captureRoute).toHaveBeenCalledWith('primary', injector('main'));
    expect(mocks.captureRoute).toHaveBeenCalledWith('w2', injector('second'));
    expect(mocks.captureDialogs).toHaveBeenCalledWith('primary', injector('main'));
  });

  it('ignores a dispose that is not a reboot', () => {
    nsng.windows = [{ window: null, ref: { injector: injector('main') } }];
    nsng.emit('beforeDispose', { reason: 'appexit' });
    expect(mocks.captureRoute).not.toHaveBeenCalled();
  });

  it('restores into the rebooted app and settles once it is done', async () => {
    nsng.windows = [{ window: null, ref: { injector: injector('old') } }];
    reboots.prepare();
    nsng.emit('beforeDispose', { reason: 'hotreload' });
    let restoreRoute!: () => void;
    mocks.restoreRoute.mockImplementationOnce(() => new Promise<void>((resolve) => (restoreRoute = resolve)));
    nsng.whenStable.mockImplementationOnce(() => new Promise(() => undefined));

    const settled = reboots.settled();
    nsng.emit('bootstrapped', { reason: 'hotreload', ref: { injector: injector('new') }, window: null });
    expect(mocks.restoreRoute).toHaveBeenCalledWith('primary', injector('new'));
    let done = false;
    void settled.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);

    restoreRoute();
    await expect(settled).resolves.toBeUndefined();
  });

  it('settles with the error of a failed bootstrap', async () => {
    reboots.prepare();
    nsng.emit('beforeDispose', { reason: 'hotreload' });
    nsng.whenStable.mockImplementationOnce(() => new Promise(() => undefined));

    const settled = reboots.settled();
    const error = new Error('boom');
    nsng.emit('bootstrapFailed', { reason: 'hotreload', error, window: null });

    await expect(settled).resolves.toEqual({ error });
  });

  it('settles with nsng’s error when no run bootstrapped in time', async () => {
    reboots.prepare();
    nsng.emit('beforeDispose', { reason: 'hotreload' });
    const error = new Error('The app did not finish bootstrapping within 5000ms.');
    nsng.stable = { error };

    await expect(reboots.settled()).resolves.toEqual({ error });
  });

  it('settles at once when the edited entry never started a new run', async () => {
    reboots.prepare();

    await expect(reboots.settled()).resolves.toBeUndefined();
    expect(nsng.whenStable).not.toHaveBeenCalled();
  });

  it('restores after a reboot started from nsng itself', () => {
    nsng.emit('bootstrapped', { reason: 'hotreload', ref: { injector: injector('new') }, window: null });
    expect(mocks.restoreRoute).toHaveBeenCalledWith('primary', injector('new'));
  });

  it('does not restore into an app that launched normally', () => {
    nsng.emit('bootstrapped', { reason: 'applaunch', ref: { injector: injector('new') }, window: null });
    expect(mocks.restoreRoute).not.toHaveBeenCalled();
  });
});
