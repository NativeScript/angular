/* eslint-disable @typescript-eslint/no-explicit-any */
import 'zone.js';
import './core';

type Fn = (...args: any[]) => any;
type PatchMethod = _ZonePrivate['patchMethod'];
type Delegate = Parameters<Parameters<PatchMethod>[2]>[0];

let patchMethod: PatchMethod;
Zone.__load_patch('zone_js_spec_api', (global, zone, api) => {
  patchMethod = api.patchMethod;
});

function upperCaseFirstArg(delegate: Delegate) {
  return (self: any, args: any[]) => delegate.apply(self, [String(args[0]).toUpperCase()]);
}

// Spec-compliant ES module namespace: null prototype, getter-only exports,
// non-extensible.
function createModuleNamespace(exports: Record<string, Fn>) {
  const ns = Object.setPrototypeOf({}, null);
  defineGetters(ns, exports);
  return Object.preventExtensions(ns);
}

// webpack-style namespace: plain object with getter-only exports.
function createWebpackNamespace(exports: Record<string, Fn>) {
  return defineGetters({}, exports);
}

function defineGetters(ns: any, exports: Record<string, Fn>) {
  for (const name of Object.keys(exports)) {
    Object.defineProperty(ns, name, { get: () => exports[name], enumerable: true });
  }
  Object.defineProperty(ns, Symbol.toStringTag, { value: 'Module' });
  return ns;
}

describe('api.patchMethod', () => {
  it('patches the prototype that owns the method when given an instance', () => {
    class Greeter {
      greet(name: string) {
        return `hi ${name}`;
      }
    }
    const original = Greeter.prototype.greet;

    const delegate = patchMethod(new Greeter(), 'greet', upperCaseFirstArg);

    expect(delegate).toBe(original);
    expect(Greeter.prototype.greet).not.toBe(original);
    expect(Greeter.prototype[Zone.__symbol__('greet')]).toBe(original);
    expect(new Greeter().greet('ns')).toBe('hi NS');
  });

  it('does not patch the same method twice', () => {
    class Greeter {
      greet(name: string) {
        return `hi ${name}`;
      }
    }
    patchMethod(Greeter.prototype, 'greet', upperCaseFirstArg);
    const patched = Greeter.prototype.greet;

    expect(patchMethod(Greeter.prototype, 'greet', upperCaseFirstArg)).toBeNull();
    expect(Greeter.prototype.greet).toBe(patched);
  });

  it('patches a writable method on a null-prototype object', () => {
    const target = Object.create(null);
    target.greet = (name: string) => `hi ${name}`;

    expect(() => patchMethod(target, 'greet', upperCaseFirstArg)).not.toThrow();
    expect(target.greet('ns')).toBe('hi NS');
  });

  it('leaves a non-extensible module namespace untouched', () => {
    const greet = (name: string) => `hi ${name}`;
    const ns = createModuleNamespace({ greet });
    const patchFn = jest.fn(upperCaseFirstArg);

    expect(() => patchMethod(ns, 'greet', patchFn)).not.toThrow();
    expect(patchFn).not.toHaveBeenCalled();
    expect(ns.greet).toBe(greet);
  });

  it('leaves getter-only exports of a webpack-style namespace untouched', () => {
    const greet = (name: string) => `hi ${name}`;
    const ns = createWebpackNamespace({ greet });
    const patchFn = jest.fn(upperCaseFirstArg);

    expect(() => patchMethod(ns, 'greet', patchFn)).not.toThrow();
    expect(patchFn).not.toHaveBeenCalled();
    expect(ns.greet).toBe(greet);
  });
});
