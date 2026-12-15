import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@analogjs/vite-plugin-angular', () => ({
  default: vi.fn(() => []),
}));

vi.mock('@nativescript/vite/framework', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nativescript/vite/framework')>();
  return {
    ...actual,
    getCliFlags: vi.fn(() => ({})),
    baseConfig: vi.fn(() => ({})),
    // The real resolver reads NS_VITE_TYPECHECK; its CLI flags are cached, so tests stub the result instead.
    resolveTypeCheckMode: vi.fn(actual.resolveTypeCheckMode),
  };
});

vi.mock('./build-type-check.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./build-type-check.js')>();
  return { ...actual, angularBuildTypeCheckPlugin: vi.fn(actual.angularBuildTypeCheckPlugin) };
});

import { angularConfig } from './angular-config.js';
import { angularBuildTypeCheckPlugin } from './build-type-check.js';
import angular from '@analogjs/vite-plugin-angular';
import { getCliFlags, resolveTypeCheckMode } from '@nativescript/vite/framework';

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

  it('lets the environment override the option', () => {
    hmr();
    vi.stubEnv('NS_VITE_TYPECHECK', 'error');
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: false })).toBe(false);
    vi.stubEnv('NS_VITE_TYPECHECK', 'off');
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: true })).toBe(true);
  });

  it('resolves the option with @nativescript/vite, CLI flags included', () => {
    hmr();
    const resolve = vi.mocked(resolveTypeCheckMode);
    resolve.mockClear();
    resolve.mockReturnValueOnce('off');
    expect(analogDisableTypeChecking({ mode: 'development', typeCheck: 'warn' })).toBe(true);
    expect(resolve).toHaveBeenCalledWith('warn');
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

    vi.mocked(resolveTypeCheckMode).mockReturnValueOnce('off');
    expect(buildTypeCheckPlugins({ mode: 'production' })).toHaveLength(0);
  });

  it('fails the build on type errors by default; warn reports without failing', () => {
    const factory = vi.mocked(angularBuildTypeCheckPlugin);
    for (const [env, failOnError] of [
      [undefined, true],
      ['error', true],
      ['warn', false],
    ] as const) {
      vi.unstubAllEnvs();
      if (env) vi.stubEnv('NS_VITE_TYPECHECK', env);
      factory.mockClear();
      angularConfig({ mode: 'production' });
      expect(factory).toHaveBeenCalledTimes(1);
      expect(factory.mock.calls[0][0].failOnError).toBe(failOnError);
    }
    vi.unstubAllEnvs();
    factory.mockClear();
    angularConfig({ mode: 'production', typeCheck: 'warn' });
    expect(factory.mock.calls[0][0].failOnError).toBe(false);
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

describe('angularConfig hmrTypeCheck', () => {
  function serveCheckers(...args: Parameters<typeof angularConfig>) {
    const plugins = (angularConfig(...args).plugins ?? []).flat() as { name?: string; apply?: unknown }[];
    return plugins.filter((p) => p?.name === 'ns-angular-serve-type-check');
  }

  it('leaves the dev server to Analog’s per-file check by default', () => {
    hmr();
    expect(serveCheckers({ mode: 'development' })).toHaveLength(0);
    expect(analogDisableTypeChecking({ mode: 'development', hmrTypeCheck: 'file' })).toBe(false);
  });

  it('checks the whole program on the dev server instead of Analog with program', () => {
    hmr();
    const plugins = serveCheckers({ mode: 'development', hmrTypeCheck: 'program' });
    expect(plugins).toHaveLength(1);
    expect(plugins[0].apply).toBe('serve');
    expect(analogDisableTypeChecking({ mode: 'development', hmrTypeCheck: 'program' })).toBe(true);
  });

  it('runs no checker with program when type checking is off, or outside HMR', () => {
    hmr();
    expect(serveCheckers({ mode: 'development', hmrTypeCheck: 'program', typeCheck: false })).toHaveLength(0);
    vi.mocked(getCliFlags).mockImplementation(() => ({}));
    expect(typeCheckers({ mode: 'development', hmrTypeCheck: 'program' })).toEqual({ analog: false, build: 1 });
    expect(serveCheckers({ mode: 'development', hmrTypeCheck: 'program' })).toHaveLength(0);
  });
});
