import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@nativescript/vite/framework', () => ({
  resolveProjectMainEntryPath: () => 'src/main.ts',
}));

vi.mock('../config/template-source-locations.js', () => ({
  templateSourceLocationsTsconfig: vi.fn(() => '/app/node_modules/.ns-vite/tsconfig.angular-source-locations.json'),
}));

import type { ConfigEnv, ResolvedConfig, UserConfig } from 'vite';
import { templateSourceLocationsTsconfig } from '../config/template-source-locations.js';
import {
  angularTemplateSourceLocations,
  ELEMENT_HAS_ATTRIBUTE_SHIM,
  withElementHasAttributeShim,
} from './template-source-locations-plugin.js';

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
  new Function('__nsNgAngular', ELEMENT_HAS_ATTRIBUTE_SHIM)(module);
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
    expect(wrapper).toHaveBeenCalledExactlyOnceWith(APP_TSCONFIG, '/app', expect.any(Function));
    expect(transform('/app/src/main.ts?t=1')).toEqual({ code: withElementHasAttributeShim('export {};\n'), map: null });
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

  it("is left out of a build, which compiles with the app's tsconfig", () => {
    const { tsconfig, plugin, start } = setup();
    plugin.api.requestTemplateSourceLocations();

    expect(start('build')).toBe(false);
    expect(tsconfig()).toBe(APP_TSCONFIG);
    expect(wrapper).not.toHaveBeenCalled();
  });

  it('stays off, warning once with the reason, when the tsconfig cannot be wrapped', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      wrapper.mockImplementation((_tsconfig, _projectRoot, onOff) => {
        onOff?.('TypeScript reads other compiler options through it: rootDir');
        return undefined;
      });
      const { tsconfig, plugin, start, transform } = setup();
      plugin.api.requestTemplateSourceLocations();
      expect(start()).toBe(true);

      expect(tsconfig()).toBe(APP_TSCONFIG);
      expect(transform('/app/src/main.ts')).toBeNull();
      expect(tsconfig()).toBe(APP_TSCONFIG);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        '[@nativescript/vite-angular] Template source locations were requested but are off: TypeScript reads other compiler options through it: rootDir.',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('compiles with the app tsconfig when Analog reads it before Vite filters the plugins', () => {
    const { tsconfig, plugin, start, transform } = setup();
    plugin.api.requestTemplateSourceLocations();

    expect(tsconfig()).toBe(APP_TSCONFIG);
    expect(start()).toBe(true);
    expect(tsconfig()).toBe(APP_TSCONFIG);
    expect(transform('/app/src/main.ts')).toBeNull();
    expect(wrapper).not.toHaveBeenCalled();
  });
});

describe('ELEMENT_HAS_ATTRIBUTE_SHIM', () => {
  it("keeps the entry's lines, with the shim on its first and the import after its last", () => {
    expect(ELEMENT_HAS_ATTRIBUTE_SHIM).not.toContain('\n');
    expect(ELEMENT_HAS_ATTRIBUTE_SHIM).not.toMatch(/\bimport\b/);

    const entry = "import './polyfills';\nbootstrap();\n";
    const lines = withElementHasAttributeShim(entry).split('\n');
    expect(lines).toEqual([
      `${ELEMENT_HAS_ATTRIBUTE_SHIM}import './polyfills';`,
      'bootstrap();',
      '',
      "import * as __nsNgAngular from '@nativescript/angular';",
      '',
    ]);
  });

  it("patches after every import of the entry has evaluated and before the entry's body runs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vite-angular-shim-order-'));
    try {
      const files: Record<string, string> = {
        'polyfills.mjs': "globalThis.order = ['polyfills'];\n",
        'zone.mjs': "globalThis.order.push('zone');\n",
        'ns-angular.mjs': [
          "globalThis.order.push('@nativescript/angular');",
          'class ViewUtil { createView(name) { return { nodeName: name }; } }',
          'globalThis.ViewUtil = ViewUtil;',
          'export const ɵViewUtil = { ViewUtil };',
          '',
        ].join('\n'),
        'main.mjs': withElementHasAttributeShim(
          [
            "import './polyfills.mjs';",
            "import './zone.mjs';",
            "globalThis.order.push('bootstrap: hasAttribute is a ' + typeof new globalThis.ViewUtil().createView('Label').hasAttribute);",
            'console.log(JSON.stringify(globalThis.order));',
            '',
          ].join('\n'),
        ).replace("'@nativescript/angular'", "'./ns-angular.mjs'"),
      };
      for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);

      const order = JSON.parse(execFileSync(process.execPath, [path.join(dir, 'main.mjs')], { encoding: 'utf8' }));

      expect(order.at(-1)).toBe('bootstrap: hasAttribute is a function');
      expect(order.slice(0, -1).sort()).toEqual(['@nativescript/angular', 'polyfills', 'zone']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

  it('warns once per process, naming the cause, when @nativescript/angular has no ViewUtil.createView', () => {
    const warned = Symbol.for('@nativescript/vite-angular:createView.hasAttribute.warned');
    const global = globalThis as Record<symbol, unknown>;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const module of [{}, { ɵViewUtil: {} }, { ɵViewUtil: { ViewUtil: class {} } }]) {
        delete global[warned];
        warn.mockClear();
        expect(() => installShim(module)).not.toThrow();
        expect(() => installShim(module)).not.toThrow();
        expect(warn).toHaveBeenCalledOnce();
        expect(warn.mock.calls[0][0]).toMatch(
          /installed @nativescript\/angular does not export ɵViewUtil\.ViewUtil\.prototype\.createView.*hasAttribute is not a function/,
        );
      }
    } finally {
      delete global[warned];
      warn.mockRestore();
    }
  });
});
