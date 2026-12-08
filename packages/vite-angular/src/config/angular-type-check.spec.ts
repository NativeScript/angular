import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@analogjs/vite-plugin-angular', () => ({
  default: vi.fn(() => []),
}));

vi.mock('@nativescript/vite/framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nativescript/vite/framework')>()),
  getCliFlags: vi.fn(() => ({})),
  baseConfig: vi.fn(() => ({})),
}));

import { angularConfig } from './angular-config.js';
import angular from '@analogjs/vite-plugin-angular';
import { getCliFlags } from '@nativescript/vite/framework';

const angularPluginFactory = vi.mocked(angular);

function analogDisableTypeChecking(...args: Parameters<typeof angularConfig>): unknown {
  angularPluginFactory.mockClear();
  angularConfig(...args);
  expect(angularPluginFactory).toHaveBeenCalledTimes(1);
  return angularPluginFactory.mock.calls[0][0]?.disableTypeChecking;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(getCliFlags).mockImplementation(() => ({}));
});

describe('angularConfig type checking', () => {
  it('is on by default in every mode, with and without HMR', () => {
    for (const mode of ['development', 'production']) {
      expect(analogDisableTypeChecking({ mode })).toBe(false);
    }
    vi.mocked(getCliFlags).mockImplementation(() => ({ hmr: true }));
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(false);
  });

  it('turns off with typeCheck: false', () => {
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: false })).toBe(true);
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: true })).toBe(false);
  });

  it.each(['off', 'false', 'disabled', 'OFF'])('turns off with NS_VITE_TYPECHECK=%s', (value) => {
    vi.stubEnv('NS_VITE_TYPECHECK', value);
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(true);
  });

  it.each(['error', 'true', 'strict', 'warn'])('stays on with NS_VITE_TYPECHECK=%s', (value) => {
    vi.stubEnv('NS_VITE_TYPECHECK', value);
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(false);
  });

  it('ignores an unrecognised NS_VITE_TYPECHECK value', () => {
    vi.stubEnv('NS_VITE_TYPECHECK', 'maybe');
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(false);
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: false })).toBe(true);
  });

  it.each(['typecheck', 'type-check', 'typeCheck'])('turns off with --env.%s=false', (flag) => {
    vi.mocked(getCliFlags).mockImplementation(() => ({ [flag]: 'false' }));
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(true);
  });

  it('lets the environment override the option and the CLI flag override both', () => {
    vi.stubEnv('NS_VITE_TYPECHECK', 'error');
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: false })).toBe(false);

    vi.stubEnv('NS_VITE_TYPECHECK', 'off');
    vi.mocked(getCliFlags).mockImplementation(() => ({ typecheck: 'error' }));
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(false);

    vi.stubEnv('NS_VITE_TYPECHECK', 'error');
    vi.mocked(getCliFlags).mockImplementation(() => ({ typecheck: 'off' }));
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(true);
  });
});
