import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigEnv, Plugin, ResolvedConfig, UserConfig } from 'vite';

const dependencyConfig = vi.hoisted(() => ({ current: undefined as ((config: UserConfig) => void) | undefined }));

vi.mock('@analogjs/vite-plugin-angular', () => ({
  default: vi.fn(() => []),
}));

vi.mock('@nativescript/vite/framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nativescript/vite/framework')>()),
  getCliFlags: vi.fn(() => ({})),
  baseConfig: vi.fn(() => ({})),
  getProjectTSConfigPath: vi.fn(() => '/app/tsconfig.app.json'),
  resolveProjectMainEntryPath: vi.fn(() => 'src/main.ts'),
  applyDependencyConfigs: vi.fn((config: UserConfig) => {
    dependencyConfig.current?.(config);
    return config;
  }),
}));

vi.mock('./template-source-locations.js', () => ({
  templateSourceLocationsTsconfig: vi.fn(() => '/app/node_modules/.ns-vite/tsconfig.angular-source-locations.json'),
}));

vi.mock('./serve-type-check.js', () => ({
  angularServeTypeCheckPlugin: vi.fn(() => ({ name: 'ns-angular-serve-type-check' })),
}));

import angular from '@analogjs/vite-plugin-angular';
import { getCliFlags } from '@nativescript/vite/framework';
import { angularConfig } from './angular-config.js';
import { angularServeTypeCheckPlugin } from './serve-type-check.js';
import { templateSourceLocationsTsconfig } from './template-source-locations.js';
import {
  type TemplateSourceLocationsApi,
  withElementHasAttributeShim,
} from '../hmr/template-source-locations-plugin.js';

const APP_TSCONFIG = '/app/tsconfig.app.json';
const WRAPPER = '/app/node_modules/.ns-vite/tsconfig.angular-source-locations.json';
const PLUGIN = 'ns-angular-template-source-locations';
const wrapper = vi.mocked(templateSourceLocationsTsconfig);

/** The dependency config the README shows a dev tool shipping as its `nativescript.vite.mjs`. */
const toolDependencyConfig = (config: UserConfig) => {
  const plugin = (
    (config.plugins as unknown[] | undefined)?.flat(Infinity) as ({
      name?: string;
      api?: TemplateSourceLocationsApi;
    } | null)[]
  ).find((p) => p?.name === PLUGIN);
  plugin?.api.requestTemplateSourceLocations();
};

const hmr = (on: boolean) => vi.mocked(getCliFlags).mockImplementation(() => (on ? { hmr: true } : {}));

afterEach(() => {
  dependencyConfig.current = undefined;
  hmr(false);
  wrapper.mockClear();
});

function build(
  options: Parameters<typeof angularConfig>[0],
  { requested = false, viteCommand = undefined as ConfigEnv['command'] | undefined } = {},
) {
  vi.mocked(angular).mockClear();
  dependencyConfig.current = requested ? toolDependencyConfig : undefined;
  const config = angularConfig(options);
  const analogOptions = vi.mocked(angular).mock.calls[0][0] ?? {};
  const tsconfig = analogOptions.tsconfig;
  const plugins = ((config.plugins ?? []) as unknown[]).flat(Infinity) as Plugin[];
  // Vite filters the plugins by `apply` before any hook, so before Analog reads its tsconfig.
  const command: ConfigEnv['command'] =
    viteCommand ?? (options.mode === 'development' && getCliFlags()?.hmr ? 'serve' : 'build');
  const applied = plugins.filter((p) =>
    typeof p?.apply === 'function' ? p.apply({}, { command, mode: options.mode }) : !p?.apply || p.apply === command,
  );
  const sourceLocations = applied.find((p) => p?.name === PLUGIN);
  if (sourceLocations) {
    (sourceLocations.configResolved as (config: ResolvedConfig) => void)({ root: '/app' } as ResolvedConfig);
  }
  const transformEntry = () =>
    (sourceLocations?.transform as ((this: unknown, code: string, id: string) => unknown) | undefined)?.call(
      { environment: { name: 'client' } },
      'export {};\n',
      '/app/src/main.ts',
    ) ?? null;
  return {
    analogOptions,
    resolvedTsconfig: typeof tsconfig === 'function' ? tsconfig() : tsconfig,
    names: applied.map((p) => p?.name),
    configured: plugins.some((p) => p?.name === PLUGIN),
    sourceLocations,
    transformEntry,
  };
}

describe('angularConfig template source locations', () => {
  it('builds what it builds with them refused when nothing requests them', () => {
    for (const [mode, withHmr] of [
      ['production', false],
      ['development', false],
      ['development', true],
    ] as const) {
      hmr(withHmr);
      const refused = build({ mode, templateSourceLocations: false });
      const unrequested = build({ mode });

      expect(refused.analogOptions.tsconfig).toBe(APP_TSCONFIG);
      expect(refused.configured).toBe(false);
      // Under HMR the plugin is configured for a tool to find, and Vite drops it unrequested.
      expect(unrequested.configured).toBe(withHmr);
      expect(unrequested.sourceLocations).toBeUndefined();
      expect(unrequested.names).toEqual(refused.names);
      expect(unrequested.resolvedTsconfig).toBe(APP_TSCONFIG);
      expect({ ...unrequested.analogOptions, tsconfig: unrequested.resolvedTsconfig }).toEqual(refused.analogOptions);
      if (!withHmr) {
        // Release builds and `--no-hmr` hand Analog the same string.
        expect(unrequested.analogOptions.tsconfig).toBe(APP_TSCONFIG);
      }
    }
    expect(wrapper).not.toHaveBeenCalled();
  });

  it('compiles with the wrapping tsconfig and adds the shim on request under HMR', () => {
    hmr(true);
    const { resolvedTsconfig, transformEntry } = build({ mode: 'development' }, { requested: true });

    expect(resolvedTsconfig).toBe(WRAPPER);
    expect(wrapper).toHaveBeenCalledExactlyOnceWith(APP_TSCONFIG, process.cwd(), expect.any(Function));
    expect(transformEntry()).toEqual({ code: withElementHasAttributeShim('export {};\n'), map: null });
  });

  it('ignores a request in `vite build` with --env.hmr', () => {
    hmr(true);
    const { resolvedTsconfig, sourceLocations, configured } = build(
      { mode: 'development' },
      { requested: true, viteCommand: 'build' },
    );

    expect(configured).toBe(true);
    expect(sourceLocations).toBeUndefined();
    expect(resolvedTsconfig).toBe(APP_TSCONFIG);
    expect(wrapper).not.toHaveBeenCalled();
  });

  it('ignores a request in a release build, with --no-hmr, and with templateSourceLocations: false', () => {
    const cases: [Parameters<typeof angularConfig>[0], boolean][] = [
      [{ mode: 'production' }, false],
      [{ mode: 'production' }, true],
      [{ mode: 'development' }, false],
      [{ mode: 'development', templateSourceLocations: false }, true],
    ];
    for (const [options, withHmr] of cases) {
      hmr(withHmr);
      const unrequested = build(options);
      const requested = build(options, { requested: true });

      expect(requested.analogOptions).toEqual(unrequested.analogOptions);
      expect(requested.analogOptions.tsconfig).toBe(APP_TSCONFIG);
      expect(requested.names).toEqual(unrequested.names);
      expect(requested.sourceLocations).toBeUndefined();
    }
    expect(wrapper).not.toHaveBeenCalled();
  });

  it("type-checks the app's own tsconfig on request", () => {
    hmr(true);
    const serveCheck = vi.mocked(angularServeTypeCheckPlugin);
    serveCheck.mockClear();

    const { resolvedTsconfig } = build({ mode: 'development', hmrTypeCheck: 'program' }, { requested: true });

    expect(resolvedTsconfig).toBe(WRAPPER);
    expect(serveCheck.mock.calls[0][0].tsconfig).toBe(APP_TSCONFIG);
  });
});
