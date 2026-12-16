import { describe, expect, it } from 'vitest';
import { giveCreatedElementsHasAttribute } from './element-has-attribute.js';

const ATTRIBUTE = 'data-ng-source-location';

/** Stands in for `ɵViewUtil`: `createView` builds whatever class is registered for `name`. */
function viewUtilModule(registry: Record<string, new () => object>) {
  class ViewUtil {
    createView(name: string) {
      return Object.assign(new registry[name](), { nodeName: name });
    }
  }
  return { ViewUtil };
}

type Element = Record<string, unknown> & { hasAttribute(name: string): boolean };

describe('giveCreatedElementsHasAttribute', () => {
  it('gives an element whose class is not a ViewBase a hasAttribute that reads the attribute the renderer sets', () => {
    class Shape {}
    const module = viewUtilModule({ Shape });
    giveCreatedElementsHasAttribute(module);

    const shape = new module.ViewUtil().createView('Shape') as Element;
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
    giveCreatedElementsHasAttribute(module);

    const own = new module.ViewUtil().createView('Own') as Own;
    expect(own.hasAttribute()).toBe('own');
    expect(Object.hasOwn(own, 'hasAttribute')).toBe(false);
  });

  it('patches createView once however often the runtime module is evaluated', () => {
    class Shape {}
    const module = viewUtilModule({ Shape });
    giveCreatedElementsHasAttribute(module);
    const patched = module.ViewUtil.prototype.createView;
    giveCreatedElementsHasAttribute(module);

    expect(module.ViewUtil.prototype.createView).toBe(patched);
    expect((new module.ViewUtil().createView('Shape') as Element).hasAttribute(ATTRIBUTE)).toBe(false);
  });

  it('leaves a @nativescript/angular without ViewUtil.createView alone', () => {
    for (const module of [undefined, null, {}, { ViewUtil: {} }, { ViewUtil: class {} }]) {
      expect(() => giveCreatedElementsHasAttribute(module)).not.toThrow();
    }
  });
});
