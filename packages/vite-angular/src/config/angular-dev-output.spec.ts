import { describe, expect, it, vi } from 'vitest';

vi.mock('@analogjs/vite-plugin-angular', () => ({
  default: vi.fn(() => []),
}));

vi.mock('@nativescript/vite/framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nativescript/vite/framework')>()),
  getCliFlags: vi.fn(() => ({})),
  applyDependencyConfigs: vi.fn((config) => config),
  baseConfig: vi.fn(() => ({
    build: {
      rolldownOptions: {
        output: {
          chunkFileNames: '[name]-[hash].mjs',
        },
      },
    },
  })),
}));

import { angularConfig } from './angular-config.js';
import angular from '@analogjs/vite-plugin-angular';
import { applyDependencyConfigs, baseConfig, getCliFlags } from '@nativescript/vite/framework';

const angularPluginFactory = vi.mocked(angular);

describe('angularConfig baseConfig option', () => {
  it('passes it on to baseConfig, and applies the dependency configs itself, last', () => {
    const config = angularConfig({
      mode: 'development',
      baseConfig: { offlineFallback: 'build', dependencyConfigs: { exclude: ['some-plugin'] } },
    });

    expect(baseConfig).toHaveBeenLastCalledWith({
      mode: 'development',
      flavor: 'angular',
      offlineFallback: 'build',
      dependencyConfigs: 'last',
    });
    expect(applyDependencyConfigs).toHaveBeenLastCalledWith(config, {
      mode: 'development',
      flavor: 'angular',
      dependencyConfigs: { exclude: ['some-plugin'] },
    });
  });
});

describe('angularConfig non-HMR development output', () => {
  it('leaves Analog on its default compiler', () => {
    for (const mode of ['development', 'production']) {
      angularPluginFactory.mockClear();

      angularConfig({ mode });

      expect(angularPluginFactory).toHaveBeenCalledTimes(1);
      const options = angularPluginFactory.mock.calls[0][0];
      expect(options).not.toHaveProperty('compilation');
      expect(options).not.toHaveProperty('fastCompile');
    }
  });

  it('keeps component styles inline, with and without HMR', () => {
    for (const hmr of [false, true]) {
      angularPluginFactory.mockClear();
      vi.mocked(getCliFlags).mockReturnValueOnce({ hmr } as any);

      angularConfig({ mode: 'development' });

      expect(angularPluginFactory.mock.calls[0][0]).toMatchObject({ externalizeStyles: false });
    }
  });

  it('disables chunk splitting for development rebuilds', () => {
    const config = angularConfig({ mode: 'development' });
    const output = (config.build as any).rolldownOptions.output;

    expect(output.codeSplitting).toBe(false);
    expect('chunkFileNames' in output).toBe(false);
  });

  it('keeps chunk splitting for the HMR build even when NODE_ENV is production', () => {
    vi.mocked(getCliFlags).mockReturnValueOnce({ hmr: true } as any);
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const config = angularConfig({ mode: 'development' });
      const output = (config.build as any).rolldownOptions.output;

      expect(output.codeSplitting).toBeUndefined();
      expect(output.chunkFileNames).toBe('[name]-[hash].mjs');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps the base chunking strategy outside development no-HMR mode', () => {
    const config = angularConfig({ mode: 'production' });
    const output = (config.build as any).rolldownOptions.output;

    expect(output.codeSplitting).toBeUndefined();
    expect(output.chunkFileNames).toBe('[name]-[hash].mjs');
  });
});

describe('angularConfig worker plugins', () => {
  it('adds its own after those of the base config', () => {
    vi.mocked(baseConfig).mockReturnValueOnce({ worker: { plugins: () => [{ name: 'base-worker-plugin' }] } });
    const plugins = angularConfig({ mode: 'production' }).worker?.plugins?.() ?? [];
    expect(plugins.flat().map((plugin: any) => plugin?.name)).toEqual([
      'base-worker-plugin',
      'ns-angular-worker-typescript',
      'ns-angular-worker-linker',
    ]);
  });
});

describe('angularConfig optimizeDeps', () => {
  it('leaves the dev dependency policy to the base config', () => {
    const config = angularConfig({ mode: 'development' });
    expect(config.optimizeDeps).toBeUndefined();
    expect((config.plugins ?? []).flat().map((p: any) => p?.name)).not.toContain('ns-disable-optimize-deps');
  });
});

describe('angularConfig resolve aliases', () => {
  it('leaves @angular/animations to resolve to the real packages', () => {
    const aliases = (angularConfig({ mode: 'production' }).resolve?.alias ?? []) as { find: RegExp }[];
    for (const id of [
      '@angular/animations',
      '@angular/animations/browser',
      '@angular/platform-browser/animations',
      '@angular/platform-browser/animations/async',
    ]) {
      expect(aliases.filter(({ find }) => find.test(id))).toEqual([]);
    }
  });
});
