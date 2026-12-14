import { describe, expect, it } from 'vitest';
import {
  angularComponentRegistryPlugin,
  componentRegistrationCode,
  definedComponentClasses,
} from './component-registry-plugin.js';
import {
  COMPONENT_KEYS_SYMBOL,
  COMPONENT_REGISTRY_SYMBOL,
  componentKey,
  latestComponent,
} from '../runtime/component-registry.js';

const COMPILED = `import * as i0 from '@angular/core';
export class HomeComponent {
	static ɵfac = function HomeComponent_Factory(t) { return new (t || HomeComponent)(); };
	static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: HomeComponent, selectors: [['ns-home']], decls: 1, vars: 0, template: function () {} });
}
class InnerComponent {
	static ɵcmp = i0.ɵɵdefineComponent({
		type: InnerComponent,
		selectors: [['ns-inner']],
	});
}
`;

function transform(code: string, id: string): string | null {
  const result = (angularComponentRegistryPlugin().transform as (code: string, id: string) => { code: string } | null)(
    code,
    id,
  );
  return result?.code ?? null;
}

describe('component registry plugin', () => {
  it('finds the classes an Angular-compiled module defines', () => {
    expect(definedComponentClasses(COMPILED)).toEqual(['HomeComponent', 'InnerComponent']);
    expect(definedComponentClasses('export class Plain {}')).toEqual([]);
  });

  it('registers each component under its module and class name when the module evaluates under HMR', () => {
    const code = transform(COMPILED, '/app/src/home.component.ts?v=1')!;
    expect(code.startsWith(COMPILED)).toBe(true);
    const g = globalThis as unknown as Record<symbol, Map<string, unknown>>;
    delete g[COMPONENT_REGISTRY_SYMBOL];
    delete g[COMPONENT_KEYS_SYMBOL];
    const registration = code.slice(COMPILED.length).replace('import.meta.hot', 'true');
    const evaluate = new Function('HomeComponent', 'InnerComponent', registration);
    class FirstHome {}
    evaluate(FirstHome, class InnerComponent {});
    evaluate(class HomeComponent {}, class InnerComponent {});
    expect([...g[COMPONENT_REGISTRY_SYMBOL].keys()]).toEqual([
      '/app/src/home.component.ts#HomeComponent',
      '/app/src/home.component.ts#InnerComponent',
    ]);
    const home = latestComponent('/app/src/home.component.ts#HomeComponent');
    expect(home).not.toBe(FirstHome);
    expect(componentKey(home)).toBe('/app/src/home.component.ts#HomeComponent');
    expect(componentKey(FirstHome)).toBe('/app/src/home.component.ts#HomeComponent');
  });

  it('leaves modules without components, declarations and packages alone', () => {
    expect(transform('export const x = 1;', '/app/src/util.ts')).toBeNull();
    expect(transform(COMPILED, '/app/node_modules/lib/home.component.ts')).toBeNull();
    expect(transform(COMPILED, '/app/src/types.d.ts')).toBeNull();
    expect(transform(COMPILED, '/app/src/home.component.html')).toBeNull();
    expect(componentRegistrationCode('/x.ts', [])).toBe('');
  });
});
