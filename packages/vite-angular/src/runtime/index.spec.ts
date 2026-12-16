import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  settled: vi.fn(() => Promise.resolve()),
  addHook: vi.fn<(hook: { name: string }) => () => void>(() => () => undefined),
  HmrReboots: vi.fn(),
  ViewUtil: class {
    createView(): object {
      return {};
    }
  },
}));
vi.mock('./reboot.js', () => ({
  HmrReboots: mocks.HmrReboots.mockImplementation(function (this: object) {
    Object.assign(this, { prepare: mocks.prepare, settled: mocks.settled, addHook: mocks.addHook });
  }),
}));
vi.mock('@nativescript/angular', () => ({ ɵViewUtil: { ViewUtil: mocks.ViewUtil } }));
vi.mock('./experimental/route.js', () => ({ routeRestoration: { name: 'route restoration' } }));
vi.mock('./experimental/dialog.js', () => ({ dialogRestoration: { name: 'dialog restoration' } }));

afterEach(() => {
  delete (globalThis as { nsng?: unknown }).nsng;
  vi.resetModules();
  vi.clearAllMocks();
});

async function loadWithNsng() {
  const nsng = { apiVersion: 1 };
  (globalThis as { nsng?: unknown }).nsng = nsng;
  return { nsng, runtime: await import('./index.js') };
}

const addedHooks = () => mocks.addHook.mock.calls.map(([hook]) => hook.name);

describe('runtime entry', () => {
  it('drives the entry boundary through nsng', async () => {
    const { nsng, runtime } = await loadWithNsng();
    runtime.prepareHmrReboot();
    await runtime.whenHmrRebootSettled();

    expect(mocks.HmrReboots).toHaveBeenCalledWith(nsng);
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(mocks.settled).toHaveBeenCalledOnce();
  });

  it('warns and settles at once without nsng', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const runtime = await import('./index.js');
    runtime.prepareHmrReboot();

    await expect(runtime.whenHmrRebootSettled()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('globalThis.nsng'));
    expect(mocks.HmrReboots).not.toHaveBeenCalled();
    expect(runtime.addHmrRebootHook({ name: 'hook' })).toBeTypeOf('function');
    warn.mockRestore();
  });

  it("gives the elements @nativescript/angular's ViewUtil creates hasAttribute", async () => {
    await import('./index.js');

    const element = new mocks.ViewUtil().createView() as { hasAttribute?: unknown };
    expect(element.hasAttribute).toBeTypeOf('function');
  });

  it('loads no restoration unless enabled', async () => {
    const { runtime } = await loadWithNsng();

    await runtime.enableExperimentalHmrRestoration({});

    expect(mocks.addHook).not.toHaveBeenCalled();
  });

  it('adds the enabled restorations, the route before the dialogs', async () => {
    const { runtime } = await loadWithNsng();

    await runtime.enableExperimentalHmrRestoration({ dialog: true, route: true });

    expect(addedHooks()).toEqual(['route restoration', 'dialog restoration']);
  });

  it('adds each restoration once, however often the rebooted entry enables it', async () => {
    const { runtime } = await loadWithNsng();

    await runtime.enableExperimentalHmrRestoration({ route: true });
    await runtime.enableExperimentalHmrRestoration({ route: true, dialog: true });
    await runtime.enableExperimentalHmrRestoration({ route: true, dialog: true });

    expect(addedHooks()).toEqual(['route restoration', 'dialog restoration']);
  });
});
