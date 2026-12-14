vi.mock('@angular/core', () => ({
  ApplicationRef: class ApplicationRef {},
  ɵresetCompiledComponents: vi.fn(),
}));
vi.mock('@nativescript/core', () => ({ Application: { getRootView: vi.fn() } }));
vi.mock('./window', () => ({ restyleRootViews: vi.fn() }));
vi.mock('./external-styles', () => ({ setExternalStyleLoader: vi.fn(), reloadExternalStyles: vi.fn() }));

import { ApplicationRef } from '@angular/core';
import { NsNgApplicationInfo, NsNgRun, nsngRegistry } from './dev-api';

function run(overrides: Partial<NsNgRun> = {}): NsNgRun {
  return {
    disposeModules: vi.fn(),
    disposePlatform: vi.fn(),
    bootstrap: vi.fn(),
    detach: vi.fn(),
    settled: () => Promise.resolve({}),
    applications: () => [],
    windows: () => [],
    ...overrides,
  };
}

function appRef(whenStable: () => Promise<void>): ApplicationRef {
  return Object.assign(new (ApplicationRef as new () => ApplicationRef)(), { whenStable });
}

const never = () => new Promise<never>(() => undefined);

describe('nsng.whenStable', () => {
  beforeEach(() => {
    nsngRegistry.dispose();
  });

  it('resolves to an error when no run starts after dispose()', async () => {
    const result = await nsngRegistry.whenStable({ timeout: 10 });

    expect(result.error).toBeInstanceOf(Error);
  });

  it('waits for the run that starts after dispose()', async () => {
    const pending = nsngRegistry.whenStable({ timeout: 1000 });
    nsngRegistry.register(run());

    await expect(pending).resolves.toEqual({});
  });

  it('resolves to an error when the bootstrap is still pending at the deadline', async () => {
    nsngRegistry.register(run({ settled: never }));

    const result = await nsngRegistry.whenStable({ timeout: 10 });

    expect(result.error).toBeInstanceOf(Error);
  });

  it('resolves to the bootstrap result when the apps are not stable at the deadline', async () => {
    const error = new Error('bootstrap failed');
    const apps: NsNgApplicationInfo[] = [{ role: 'main', ref: appRef(never) }];
    nsngRegistry.register(run({ settled: () => Promise.resolve({ error }), applications: () => apps }));

    await expect(nsngRegistry.whenStable({ timeout: 10 })).resolves.toEqual({ error });
  });

  it('waits for the ApplicationRef of an NgModule app', async () => {
    let stable: () => void;
    const whenStable = vi.fn(() => new Promise<void>((resolve) => (stable = resolve)));
    const moduleRef = { injector: { get: () => appRef(whenStable) } };
    const apps = [{ role: 'main', ref: moduleRef }] as unknown as NsNgApplicationInfo[];
    nsngRegistry.register(run({ applications: () => apps }));

    let done = false;
    const pending = nsngRegistry.whenStable({ timeout: 1000 }).then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(whenStable).toHaveBeenCalledTimes(1);
    expect(done).toBe(false);
    stable();
    await pending;
    expect(done).toBe(true);
  });
});

describe('nsng beforeDispose', () => {
  beforeEach(() => {
    nsngRegistry.dispose();
  });

  it.each([
    ['dispose()', () => nsngRegistry.dispose()],
    ['a re-evaluated entry', () => nsngRegistry.register(run())],
  ])('lets listeners read the disposed run through %s', (_, disposeRun) => {
    const window = { window: null, componentRef: null, ref: appRef(never) };
    nsngRegistry.register(run({ windows: () => [window] }));
    const seen: unknown[] = [];
    const off = nsngRegistry.on('beforeDispose', () => seen.push(...nsngRegistry.current!.windows()));

    disposeRun();
    off();

    expect(seen).toEqual([window]);
  });
});
