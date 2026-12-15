import { afterEach, describe, expect, it } from 'vitest';
import { getFrameworkFlavor } from '@nativescript/vite/framework';
import { registerAngularFlavor, VIEW_HAS_ATTRIBUTE_SHIM } from './flavor.js';
import { angularConfig } from './index.js';

const bootImports = (context: { isDevMode: boolean; hmrActive: boolean }) =>
  getFrameworkFlavor('angular')?.bootImports?.({ platform: 'ios', ...context }) ?? '';

/** Runs the shim against `ViewBase` in place of `@nativescript/core`'s. */
function installShim(ViewBase: abstract new () => object): void {
  const body = VIEW_HAS_ATTRIBUTE_SHIM.replace(/^import .*\n/, '');
  new Function('__nsNgViewBase', body)(ViewBase);
}

afterEach(() => registerAngularFlavor());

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

  it('adds nothing to the boot module unless the app is compiled with template source locations', () => {
    for (const context of [
      { isDevMode: true, hmrActive: true },
      { isDevMode: true, hmrActive: false },
      { isDevMode: false, hmrActive: false },
    ]) {
      expect(bootImports(context)).toBe('');
    }
  });

  it('gives NativeScript views hasAttribute under HMR when the app is compiled with template source locations', () => {
    registerAngularFlavor({ templateSourceLocations: true });
    expect(bootImports({ isDevMode: true, hmrActive: true })).toBe(VIEW_HAS_ATTRIBUTE_SHIM);
    expect(VIEW_HAS_ATTRIBUTE_SHIM).toMatch(/^import \{ ViewBase as __nsNgViewBase \} from '@nativescript\/core';\n/);
    expect(bootImports({ isDevMode: true, hmrActive: false })).toBe('');
    expect(bootImports({ isDevMode: false, hmrActive: false })).toBe('');
    // The flavor keeps the rest of its definition.
    expect(getFrameworkFlavor('angular')?.server?.gatedEvents).toEqual(['angular:component-update']);
  });

  it('answers hasAttribute from the view property the renderer sets, without overriding one', () => {
    class ViewBase {}
    class Span extends ViewBase {}
    installShim(ViewBase);
    const span = new Span() as Record<string, unknown> & { hasAttribute(name: string): boolean };
    expect(span.hasAttribute('data-ng-source-location')).toBe(false);
    span['data-ng-source-location'] = 'src/app/app.component.html@o:0,l:0,c:0';
    expect(span.hasAttribute('data-ng-source-location')).toBe(true);
    expect(Object.keys(ViewBase.prototype)).toEqual([]);

    class Own {
      hasAttribute() {
        return 'own';
      }
    }
    installShim(Own);
    expect(new Own().hasAttribute()).toBe('own');
  });

  it('declares the flavor and its build dependency for nativescript-vite init', async () => {
    const pkg = (await import('../package.json', { with: { type: 'json' } })).default as any;
    expect(pkg.nativescript.vite.flavor).toBe('angular');
    expect(pkg.nativescript.vite.config).toEqual({ import: 'angularConfig', from: pkg.name });
    expect(pkg.exports['./runtime']).toBeDefined();
  });
});
