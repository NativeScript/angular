import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@analogjs/vite-plugin-angular', () => ({
  default: vi.fn(() => []),
}));

vi.mock('@nativescript/vite/framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nativescript/vite/framework')>()),
  getCliFlags: vi.fn(() => ({})),
  baseConfig: vi.fn(() => ({})),
}));

vi.mock('./build-type-check.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./build-type-check.js')>();
  return { ...actual, angularBuildTypeCheckPlugin: vi.fn(actual.angularBuildTypeCheckPlugin) };
});

import { angularConfig } from './angular-config.js';
import { angularBuildTypeCheckPlugin } from './build-type-check.js';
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

const hmr = () => vi.mocked(getCliFlags).mockImplementation(() => ({ hmr: true }));

function typeCheckers(...args: Parameters<typeof angularConfig>) {
  const analog = analogDisableTypeChecking(...args) === false;
  const plugins = (angularConfig(...args).plugins ?? []).flat() as { name?: string }[];
  const build = plugins.filter((p) => p?.name === 'ns-angular-type-check').length;
  return { analog, build };
}

describe('angularConfig type checking', () => {
  it('runs one checker per mode, on by default', () => {
    for (const mode of ['production', 'development']) {
      expect(typeCheckers({ mode })).toEqual({ analog: false, build: 1 });
    }
    hmr();
    expect(typeCheckers({ mode: 'development' })).toEqual({ analog: true, build: 0 });
  });

  it('leaves Analog off in a production build even with the hmr flag', () => {
    hmr();
    expect(typeCheckers({ mode: 'production' })).toEqual({ analog: false, build: 1 });
  });

  it('turns off with typeCheck: false', () => {
    hmr();
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: false })).toBe(true);
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: true })).toBe(false);
  });

  it.each(['off', 'false', 'disabled', 'OFF'])('turns off with NS_VITE_TYPECHECK=%s', (value) => {
    hmr();
    vi.stubEnv('NS_VITE_TYPECHECK', value);
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(true);
  });

  it.each(['error', 'true', 'strict', 'warn'])('stays on with NS_VITE_TYPECHECK=%s', (value) => {
    hmr();
    vi.stubEnv('NS_VITE_TYPECHECK', value);
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(false);
  });

  it('ignores an unrecognised NS_VITE_TYPECHECK value', () => {
    hmr();
    vi.stubEnv('NS_VITE_TYPECHECK', 'maybe');
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(false);
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: false })).toBe(true);
  });

  it.each(['typecheck', 'type-check', 'typeCheck'])('turns off with --env.%s=false', (flag) => {
    vi.mocked(getCliFlags).mockImplementation(() => ({ hmr: true, [flag]: 'false' }));
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(true);
  });

  it('lets the environment override the option and the CLI flag override both', () => {
    hmr();
    vi.stubEnv('NS_VITE_TYPECHECK', 'error');
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: false })).toBe(false);

    vi.stubEnv('NS_VITE_TYPECHECK', 'off');
    vi.mocked(getCliFlags).mockImplementation(() => ({ hmr: true, typecheck: 'error' }));
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(false);

    vi.stubEnv('NS_VITE_TYPECHECK', 'error');
    vi.mocked(getCliFlags).mockImplementation(() => ({ hmr: true, typecheck: 'off' }));
    expect(analogDisableTypeChecking({ mode: 'development' })).toBe(true);
  });
});

describe('angularConfig build type check', () => {
  function buildTypeCheckPlugins(...args: Parameters<typeof angularConfig>) {
    const plugins = (angularConfig(...args).plugins ?? []).flat() as { name?: string; apply?: unknown }[];
    return plugins.filter((p) => p?.name === 'ns-angular-type-check');
  }

  it('is added for vite build by default, in release and --no-hmr development', () => {
    for (const mode of ['production', 'development']) {
      const plugins = buildTypeCheckPlugins({ mode });
      expect(plugins).toHaveLength(1);
      expect(plugins[0].apply).toBe('build');
    }
  });

  it('is left out under HMR, where Analog checks on the dev server', () => {
    hmr();
    expect(buildTypeCheckPlugins({ mode: 'development' })).toHaveLength(0);
  });

  it('is left out when type checking is turned off', () => {
    expect(typeCheckers({ mode: 'production', typeCheck: false })).toEqual({ analog: false, build: 0 });

    vi.stubEnv('NS_VITE_TYPECHECK', 'off');
    expect(buildTypeCheckPlugins({ mode: 'production' })).toHaveLength(0);
    vi.unstubAllEnvs();

    vi.mocked(getCliFlags).mockImplementation(() => ({ typecheck: 'false' }));
    expect(buildTypeCheckPlugins({ mode: 'production' })).toHaveLength(0);
  });

  it('fails the build on type errors, warn included', () => {
    const factory = vi.mocked(angularBuildTypeCheckPlugin);
    for (const value of [undefined, 'warn']) {
      vi.unstubAllEnvs();
      if (value) vi.stubEnv('NS_VITE_TYPECHECK', value);
      factory.mockClear();
      angularConfig({ mode: 'production' });
      expect(factory).toHaveBeenCalledTimes(1);
      expect(factory.mock.calls[0][0].failOnError ?? true).toBe(true);
    }
  });

  it('checks with the file replacements resolved against the workspace root', () => {
    const factory = vi.mocked(angularBuildTypeCheckPlugin);
    factory.mockClear();
    angularConfig({
      mode: 'production',
      workspaceRoot: '/repo',
      fileReplacements: [
        { replace: 'apps/app/src/environment.ts', with: 'apps/app/src/environment.prod.ts' },
        { replace: '/abs/config.ts', with: '/abs/config.prod.ts' },
        { replace: 'apps/app/src/server.ts', with: '', ssr: 'apps/app/src/server.prod.ts' },
      ],
    });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory.mock.calls[0][0].fileReplacements).toEqual([
      {
        replace: path.resolve('/repo/apps/app/src/environment.ts'),
        with: path.resolve('/repo/apps/app/src/environment.prod.ts'),
      },
      { replace: path.resolve('/abs/config.ts'), with: path.resolve('/abs/config.prod.ts') },
    ]);
  });
});
