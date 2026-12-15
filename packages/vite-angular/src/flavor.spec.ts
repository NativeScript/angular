import { describe, expect, it } from 'vitest';
import { getFrameworkFlavor } from '@nativescript/vite/framework';
import { angularConfig } from './index.js';

describe('angular flavor', () => {
  it('registers with @nativescript/vite when the package loads', () => {
    expect(typeof angularConfig).toBe('function');
    const flavor = getFrameworkFlavor('angular');
    expect(flavor?.server?.entryBoundary).toEqual({
      module: '@nativescript/vite-angular/runtime',
      dispose: 'prepareHmrReboot',
      settled: 'whenHmrRebootSettled',
    });
    expect(flavor?.server?.volatilePatterns?.()).toEqual(['/@ng/component']);
    expect(flavor?.server?.gatedEvents).toEqual(['angular:component-update']);
  });

  it('declares the flavor and its build dependency for nativescript-vite init', async () => {
    const pkg = (await import('../package.json', { with: { type: 'json' } })).default as any;
    expect(pkg.nativescript.vite.flavor).toBe('angular');
    expect(pkg.nativescript.vite.config).toEqual({ import: 'angularConfig', from: pkg.name });
    expect(pkg.exports['./runtime']).toBeDefined();
  });
});
