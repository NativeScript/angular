(globalThis as { __APPLE__?: boolean }).__APPLE__ = false;

jest.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  inject: (token: unknown) => {
    if (token === 'NATIVESCRIPT_ROOT_MODULE_ID') return 'root';
    if (token === 'APP_ROOT_VIEW') return {};
    return typeof token === 'function' ? new (token as new () => unknown)() : null;
  },
  Injector: 'Injector',
  runInInjectionContext: (_injector: unknown, fn: () => void) => fn(),
  RendererStyleFlags2: {},
  ViewEncapsulation: { Emulated: 0, None: 2 },
}));

jest.mock('@nativescript/core', () => ({
  addTaggedAdditionalCSS: jest.fn(),
  removeTaggedAdditionalCSS: jest.fn(),
  Application: { addCss: jest.fn() },
  ContentView: class {},
  Observable: class {},
  View: class {},
  getViewById: jest.fn(),
  // Used both as `profile(name, fn)` and as the `@profile` method decorator.
  profile: (...args: unknown[]) => (typeof args[0] === 'string' ? args[1] : args[2]),
}));

jest.mock('./tokens', () => ({
  APP_ROOT_VIEW: 'APP_ROOT_VIEW',
  ENABLE_REUSABE_VIEWS: 'ENABLE_REUSABE_VIEWS',
  NATIVESCRIPT_ROOT_MODULE_ID: 'NATIVESCRIPT_ROOT_MODULE_ID',
  PREVENT_CHANGE_EVENTS_DURING_CD: 'PREVENT_CHANGE_EVENTS_DURING_CD',
  PREVENT_SPECIFIC_EVENTS_DURING_CD: 'PREVENT_SPECIFIC_EVENTS_DURING_CD',
  WRAP_CD_IN_TRANSACTION: 'WRAP_CD_IN_TRANSACTION',
}));
jest.mock('./element-registry', () => ({ isKnownView: () => true }));
jest.mock('./property-filter', () => ({ NAMESPACE_FILTERS: 'NAMESPACE_FILTERS' }));
jest.mock('./trace', () => ({ NativeScriptDebug: { enabled: false } }));
jest.mock('./view-util', () => ({ ViewUtil: class {} }));
jest.mock('./views', () => ({ getFirstNativeLikeView: jest.fn(), TextNode: class {} }));

import { type RendererType2, ViewEncapsulation } from '@angular/core';
import { addTaggedAdditionalCSS, removeTaggedAdditionalCSS } from '@nativescript/core';
import { EmulatedRenderer, NativeScriptRendererFactory } from './nativescript-renderer';

function componentType(id: string, encapsulation: ViewEncapsulation, css: string): RendererType2 {
  return { id, encapsulation, styles: [css], data: {} };
}

const host = () => ({ setAttribute: jest.fn() });

describe('NativeScriptRendererFactory', () => {
  let factory: NativeScriptRendererFactory;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(EmulatedRenderer.prototype, 'applyToHost').mockImplementation(() => undefined);
    factory = new NativeScriptRendererFactory();
  });

  it('tags each component’s styles separately', () => {
    factory.createRenderer(host(), componentType('ng-c1', ViewEncapsulation.Emulated, '.a { color: red; }'));
    factory.createRenderer(host(), componentType('ng-c2', ViewEncapsulation.None, '.b { color: blue; }'));

    expect(addTaggedAdditionalCSS).toHaveBeenCalledWith('.a { color: red; }', 'root:ng_c1');
    expect(addTaggedAdditionalCSS).toHaveBeenCalledWith('.b { color: blue; }', 'root:ng_c2');
  });

  it('removes a replaced component’s styles and applies its new ones', () => {
    const before = componentType('ng-c1', ViewEncapsulation.Emulated, '.a { color: red; }');
    const first = factory.createRenderer(host(), before);

    factory.componentReplaced('ng-c1');

    expect(removeTaggedAdditionalCSS).toHaveBeenCalledTimes(1);
    expect(removeTaggedAdditionalCSS).toHaveBeenCalledWith('root:ng_c1');

    const after = componentType('ng-c1', ViewEncapsulation.Emulated, '.a { color: green; }');
    const second = factory.createRenderer(host(), after);

    expect(second).not.toBe(first);
    expect(addTaggedAdditionalCSS).toHaveBeenLastCalledWith('.a { color: green; }', 'root:ng_c1');
  });

  it('ignores components it never rendered', () => {
    factory.componentReplaced('ng-c9');

    expect(removeTaggedAdditionalCSS).not.toHaveBeenCalled();
  });

  it('removes every component’s styles when destroyed', () => {
    factory.createRenderer(host(), componentType('ng-c1', ViewEncapsulation.Emulated, '.a {}'));
    factory.createRenderer(host(), componentType('ng-c2', ViewEncapsulation.None, '.b {}'));

    factory.ngOnDestroy();

    expect(removeTaggedAdditionalCSS).toHaveBeenCalledWith('root:ng_c1');
    expect(removeTaggedAdditionalCSS).toHaveBeenCalledWith('root:ng_c2');
  });
});
