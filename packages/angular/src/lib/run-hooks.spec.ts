const core = vi.hoisted(() => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    listeners,
    launched: false,
    Application: {
      readyEvent: 'ready',
      hasLaunched: () => core.launched,
    },
    fire(event: string) {
      listeners.get(event)?.forEach((cb) => cb());
    },
  };
});
const windows = vi.hoisted(() => ({ supported: true }));

vi.mock('@nativescript/core', () => ({ Application: core.Application }));
vi.mock('./window', () => ({ getWindowApi: () => (windows.supported ? {} : null) }));
vi.mock('./bootstrap-sync', () => ({
  addApplicationListener: (event: string, cb: () => void) => {
    let set = core.listeners.get(event);
    if (!set) {
      set = new Set();
      core.listeners.set(event, set);
    }
    set.add(cb);
    return () => set.delete(cb);
  },
}));
vi.mock('./dev-api', () => ({ nsngRegistry: { initialized: false } }));
vi.mock('./platform-nativescript', () => ({ platformNativeScript: vi.fn(() => ({ destroyed: false })) }));

import type { PlatformRef } from '@angular/core';
import { nsngRegistry } from './dev-api';
import { createRunPlatform, runInitialize, whenReady } from './run-hooks';

describe('whenReady', () => {
  beforeEach(() => {
    core.listeners.clear();
    core.launched = false;
    windows.supported = true;
  });

  it('calls back at ready, not before', () => {
    const callback = vi.fn();
    whenReady(callback);
    expect(callback).not.toHaveBeenCalled();

    core.fire('ready');

    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('calls back right away when ready already fired', () => {
    core.launched = true;
    const callback = vi.fn();

    whenReady(callback);

    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('does not wait on cores without ready', () => {
    windows.supported = false;
    const callback = vi.fn();

    whenReady(callback);

    expect(core.listeners.get('ready')?.size ?? 0).toBe(0);
    expect(callback).not.toHaveBeenCalled();
  });

  it('stops waiting once removed', () => {
    const callback = vi.fn();
    whenReady(callback)();

    core.fire('ready');

    expect(callback).not.toHaveBeenCalled();
  });
});

describe('runInitialize', () => {
  beforeEach(() => {
    nsngRegistry.initialized = false;
  });

  it('runs initialize once per JS context, across runs', () => {
    const first = vi.fn();
    const second = vi.fn();

    runInitialize(first);
    runInitialize(first);
    runInitialize(second);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('leaves the context uninitialized when there is nothing to run', () => {
    runInitialize(undefined);

    expect(nsngRegistry.initialized).toBe(false);
  });
});

describe('createRunPlatform', () => {
  it('returns the platform the option creates', () => {
    const platform = { destroyed: false } as PlatformRef;

    expect(createRunPlatform(() => platform)).toBe(platform);
  });

  it('throws when the option returns a destroyed platform', () => {
    const platform = { destroyed: true } as PlatformRef;

    expect(() => createRunPlatform(() => platform)).toThrow(/must return a platform that is not destroyed/);
  });
});
