import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  settled: vi.fn(() => Promise.resolve()),
  HmrReboots: vi.fn(),
  installExternalStyles: vi.fn(),
}));
vi.mock('./reboot.js', () => ({
  HmrReboots: mocks.HmrReboots.mockImplementation(function (this: object) {
    Object.assign(this, { prepare: mocks.prepare, settled: mocks.settled });
  }),
}));
vi.mock('./styles.js', () => ({ installExternalStyles: mocks.installExternalStyles }));

afterEach(() => {
  delete (globalThis as { nsng?: unknown }).nsng;
  vi.resetModules();
  vi.clearAllMocks();
});

describe('runtime entry', () => {
  it('drives the entry boundary through nsng', async () => {
    const nsng = { apiVersion: 1 };
    (globalThis as { nsng?: unknown }).nsng = nsng;

    const runtime = await import('./index.js');
    runtime.prepareHmrReboot();
    await runtime.whenHmrRebootSettled();

    expect(mocks.HmrReboots).toHaveBeenCalledWith(nsng);
    expect(mocks.installExternalStyles).toHaveBeenCalledWith(nsng, expect.any(String));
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
    warn.mockRestore();
  });
});
