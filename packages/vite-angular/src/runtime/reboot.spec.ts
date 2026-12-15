import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ resetCompiledComponents: vi.fn() }));
vi.mock('@angular/core', () => ({ ɵresetCompiledComponents: mocks.resetCompiledComponents }));
vi.mock('@nativescript/core', () => ({ Application: { getRootView: () => null } }));

import { HmrReboots, type HmrRebootHook } from './reboot.js';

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

function fakeHook(name = 'hook') {
  return {
    name,
    capture: vi.fn(),
    restore: vi.fn((): Promise<void> | void => undefined),
  } satisfies HmrRebootHook;
}

const injector = (name: string) => ({ name });

describe('HmrReboots', () => {
  let nsng: ReturnType<typeof fakeNsng>;
  let reboots: HmrReboots;
  let hook: ReturnType<typeof fakeHook>;

  beforeEach(() => {
    vi.clearAllMocks();
    nsng = fakeNsng();
    reboots = new HmrReboots(nsng as any);
    hook = fakeHook();
    reboots.addHook(hook);
  });

  it('clears the compiled component ids before the entry is evaluated again', () => {
    reboots.prepare();

    expect(mocks.resetCompiledComponents).toHaveBeenCalledTimes(1);
  });

  it('captures every window when the running app is disposed for a reboot', () => {
    nsng.windows = [
      { window: { id: 'w1', isPrimary: true }, ref: { injector: injector('main') } },
      { window: { id: 'w2', isPrimary: false }, ref: { injector: injector('second') } },
      { window: { id: 'w3', isPrimary: false }, ref: null },
    ];

    reboots.prepare();
    nsng.emit('beforeDispose', { reason: 'hotreload' });

    expect(hook.capture).toHaveBeenCalledTimes(2);
    expect(hook.capture).toHaveBeenCalledWith(expect.objectContaining({ key: 'primary', injector: injector('main') }));
    expect(hook.capture).toHaveBeenCalledWith(expect.objectContaining({ key: 'w2', injector: injector('second') }));
  });

  it('ignores a dispose that is not a reboot', () => {
    nsng.windows = [{ window: null, ref: { injector: injector('main') } }];
    nsng.emit('beforeDispose', { reason: 'appexit' });
    expect(hook.capture).not.toHaveBeenCalled();
  });

  it('keeps capturing with the other hooks when one throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    hook.capture.mockImplementation(() => {
      throw new Error('boom');
    });
    const next = fakeHook('next');
    reboots.addHook(next);
    nsng.windows = [{ window: null, ref: { injector: injector('main') } }];

    nsng.emit('beforeDispose', { reason: 'hotreload' });

    expect(next.capture).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('hook'), expect.any(Error));
    warn.mockRestore();
  });

  it('restores into the rebooted app and settles once it is done', async () => {
    nsng.windows = [{ window: null, ref: { injector: injector('old') } }];
    reboots.prepare();
    nsng.emit('beforeDispose', { reason: 'hotreload' });
    let finishRestore!: () => void;
    hook.restore.mockImplementationOnce(() => new Promise<void>((resolve) => (finishRestore = resolve)));
    nsng.whenStable.mockImplementationOnce(() => new Promise(() => undefined));

    const settled = reboots.settled();
    nsng.emit('bootstrapped', { reason: 'hotreload', ref: { injector: injector('new') }, window: null });
    expect(hook.restore).toHaveBeenCalledWith(expect.objectContaining({ key: 'primary', injector: injector('new') }));
    let done = false;
    void settled.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);

    finishRestore();
    await expect(settled).resolves.toBeUndefined();
  });

  it('restores with one hook after the other, in the order they were added', async () => {
    const order: string[] = [];
    let finishFirst!: () => void;
    hook.restore.mockImplementationOnce(() => {
      order.push('first started');
      return new Promise<void>((resolve) => (finishFirst = resolve));
    });
    const second = fakeHook('second');
    second.restore.mockImplementationOnce(() => void order.push('second started'));
    reboots.addHook(second);

    nsng.emit('bootstrapped', { reason: 'hotreload', ref: { injector: injector('new') }, window: null });
    await Promise.resolve();
    expect(order).toEqual(['first started']);

    finishFirst();
    await vi.waitFor(() => expect(order).toEqual(['first started', 'second started']));
  });

  it('runs the next hook when a restore fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    hook.restore.mockImplementationOnce(() => Promise.reject(new Error('boom')));
    const next = fakeHook('next');
    reboots.addHook(next);

    nsng.emit('bootstrapped', { reason: 'hotreload', ref: { injector: injector('new') }, window: null });

    await vi.waitFor(() => expect(next.restore).toHaveBeenCalledOnce());
    warn.mockRestore();
  });

  it('replaces a hook added again under the same name', () => {
    const replacement = fakeHook('hook');
    reboots.addHook(replacement);
    nsng.windows = [{ window: null, ref: { injector: injector('main') } }];

    nsng.emit('beforeDispose', { reason: 'hotreload' });

    expect(hook.capture).not.toHaveBeenCalled();
    expect(replacement.capture).toHaveBeenCalledOnce();
  });

  it('stops running a removed hook', () => {
    const removed = fakeHook('removed');
    reboots.addHook(removed)();
    nsng.windows = [{ window: null, ref: { injector: injector('main') } }];

    nsng.emit('beforeDispose', { reason: 'hotreload' });

    expect(removed.capture).not.toHaveBeenCalled();
    expect(hook.capture).toHaveBeenCalledOnce();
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
    expect(hook.restore).toHaveBeenCalledOnce();
  });

  it('does not restore into an app that launched normally', () => {
    nsng.emit('bootstrapped', { reason: 'applaunch', ref: { injector: injector('new') }, window: null });
    expect(hook.restore).not.toHaveBeenCalled();
  });
});
