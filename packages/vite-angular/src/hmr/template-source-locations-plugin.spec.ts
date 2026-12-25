import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@nativescript/vite/framework', () => ({
  resolveProjectMainEntryPath: () => 'src/main.ts',
}));

vi.mock('../config/template-source-locations.js', () => ({
  templateSourceLocationsTsconfig: vi.fn(() => '/app/node_modules/.ns-vite/tsconfig.angular-source-locations.json'),
}));

import type { ConfigEnv, ResolvedConfig, UserConfig } from 'vite';
import { templateSourceLocationsTsconfig } from '../config/template-source-locations.js';
import { angularTemplateSourceLocations, ELEMENT_HAS_ATTRIBUTE_SHIM } from './template-source-locations-plugin.js';

const APP_TSCONFIG = '/app/tsconfig.app.json';
const WRAPPER = '/app/node_modules/.ns-vite/tsconfig.angular-source-locations.json';
const ATTRIBUTE = 'data-ng-source-location';
const wrapper = vi.mocked(templateSourceLocationsTsconfig);

afterEach(() => {
  wrapper.mockReset().mockReturnValue(WRAPPER);
});

function setup() {
  const { tsconfig, plugin } = angularTemplateSourceLocations({ tsconfig: APP_TSCONFIG, projectRoot: '/app' });
  /** What Vite does with the plugin: keeps it if `apply` says so, then resolves the config. */
  const start = (command: ConfigEnv['command'] = 'serve') => {
    const apply = plugin.apply as (config: UserConfig, env: ConfigEnv) => boolean;
    const applied = apply({}, { command, mode: 'development' });
    if (applied) (plugin.configResolved as (config: ResolvedConfig) => void)({ root: '/app' } as ResolvedConfig);
    return applied;
  };
  const transform = (id: string, environment = 'client') =>
    (plugin.transform as (this: unknown, code: string, id: string) => unknown).call(
      { environment: { name: environment } },
      'export {};\n',
      id,
    );
  return { tsconfig, plugin, start, transform };
}

/** Runs the shim with `module` in place of `@nativescript/angular`. */
function installShim(module: unknown): void {
  const importLine = "import * as __nsNgAngular from '@nativescript/angular';";
  expect(ELEMENT_HAS_ATTRIBUTE_SHIM.startsWith(importLine)).toBe(true);
  new Function('__nsNgAngular', ELEMENT_HAS_ATTRIBUTE_SHIM.slice(importLine.length))(module);
}

/** Stands in for `ɵViewUtil`: `createView` builds whatever class is registered for `name`. */
function viewUtilModule(registry: Record<string, new () => object>) {
  class ViewUtil {
    createView(name: string): unknown {
      return Object.assign(new registry[name](), { nodeName: name });
    }
  }
  return { ɵViewUtil: { ViewUtil } };
}

type Element = Record<string, unknown> & { hasAttribute(name: string): boolean };

describe('angularTemplateSourceLocations', () => {
  it("compiles with the app's tsconfig and changes no module without a request", () => {
    const { tsconfig, start, transform } = setup();

    expect(start()).toBe(false);
    expect(tsconfig()).toBe(APP_TSCONFIG);
    expect(transform('/app/src/main.ts')).toBeNull();
    expect(wrapper).not.toHaveBeenCalled();
  });

  it('compiles with the wrapping tsconfig and adds the shim to the app entry once requested', () => {
    const { tsconfig, plugin, start, transform } = setup();
    plugin.api.requestTemplateSourceLocations();

    expect(start()).toBe(true);
    expect(tsconfig()).toBe(WRAPPER);
    expect(wrapper).toHaveBeenCalledExactlyOnceWith(APP_TSCONFIG, '/app');
    expect(transform('/app/src/main.ts?t=1')).toEqual({ code: `${ELEMENT_HAS_ATTRIBUTE_SHIM}export {};\n`, map: null });
    expect(transform('/app/src/app/app.component.ts')).toBeNull();
    expect(transform('/app/src/main.ts', 'ssr')).toBeNull();
    expect(tsconfig()).toBe(WRAPPER);
    expect(wrapper).toHaveBeenCalledOnce();
  });

  it('ignores a request made after the compiler read its tsconfig', () => {
    const { tsconfig, plugin, start, transform } = setup();
    expect(tsconfig()).toBe(APP_TSCONFIG);
    plugin.api.requestTemplateSourceLocations();

    expect(start()).toBe(false);
    expect(tsconfig()).toBe(APP_TSCONFIG);
    expect(transform('/app/src/main.ts')).toBeNull();
    expect(wrapper).not.toHaveBeenCalled();
  });

  it('ignores a request made after Vite filtered the plugins', () => {
    const { tsconfig, plugin, start } = setup();
    expect(start()).toBe(false);
    plugin.api.requestTemplateSourceLocations();

    expect(tsconfig()).toBe(APP_TSCONFIG);
    expect(wrapper).not.toHaveBeenCalled();
  });

  it('is left out of a build', () => {
    const { plugin, start } = setup();
    plugin.api.requestTemplateSourceLocations();

    expect(start('build')).toBe(false);
  });

  it('stays off when the tsconfig cannot be wrapped', () => {
    wrapper.mockReturnValue(undefined);
    const { tsconfig, plugin, start, transform } = setup();
    plugin.api.requestTemplateSourceLocations();
    expect(start()).toBe(true);

    expect(tsconfig()).toBe(APP_TSCONFIG);
    expect(transform('/app/src/main.ts')).toBeNull();
  });
});

describe('ELEMENT_HAS_ATTRIBUTE_SHIM', () => {
  it('is one line', () => {
    expect(ELEMENT_HAS_ATTRIBUTE_SHIM).not.toContain('\n');
  });

  it('gives each created element without one a hasAttribute that reads the property the renderer sets', () => {
    class Shape {}
    const module = viewUtilModule({ Shape });
    installShim(module);

    const shape = new module.ɵViewUtil.ViewUtil().createView('Shape') as Element;
    expect(shape.hasAttribute(ATTRIBUTE)).toBe(false);
    shape[ATTRIBUTE] = 'src/app/app.component.html@o:0,l:0,c:0';
    expect(shape.hasAttribute(ATTRIBUTE)).toBe(true);
    expect(Object.keys(shape)).not.toContain('hasAttribute');
    expect(Object.keys(Shape.prototype)).toEqual([]);
  });

  it("keeps an element's own hasAttribute", () => {
    class Own {
      hasAttribute() {
        return 'own';
      }
    }
    const module = viewUtilModule({ Own });
    installShim(module);

    const own = new module.ɵViewUtil.ViewUtil().createView('Own') as Own;
    expect(own.hasAttribute()).toBe('own');
    expect(Object.hasOwn(own, 'hasAttribute')).toBe(false);
  });

  it('patches createView once however often the entry is evaluated', () => {
    class Shape {}
    const module = viewUtilModule({ Shape });
    installShim(module);
    const patched = module.ɵViewUtil.ViewUtil.prototype.createView;
    installShim(module);

    expect(module.ɵViewUtil.ViewUtil.prototype.createView).toBe(patched);
    expect((new module.ɵViewUtil.ViewUtil().createView('Shape') as Element).hasAttribute(ATTRIBUTE)).toBe(false);
  });

  it('leaves a @nativescript/angular without ViewUtil.createView alone', () => {
    for (const module of [{}, { ɵViewUtil: {} }, { ɵViewUtil: { ViewUtil: class {} } }]) {
      expect(() => installShim(module)).not.toThrow();
    }
  });
});
