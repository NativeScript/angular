(globalThis as { __APPLE__?: boolean }).__APPLE__ = false;

vi.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  inject: (token: unknown) => {
    if (token === 'NATIVESCRIPT_ROOT_MODULE_ID') return 'root';
    if (token === 'APP_ROOT_VIEW') return {};
    return typeof token === 'function' ? new (token as new () => unknown)() : null;
  },
  Injector: 'Injector',
  runInInjectionContext: (_injector: unknown, fn: () => void) => fn(),
  RendererStyleFlags2: {},
  RendererType2: class {},
  ViewEncapsulation: { Emulated: 0, None: 2 },
}));

vi.mock('@nativescript/core', () => ({
  addTaggedAdditionalCSS: vi.fn(),
  removeTaggedAdditionalCSS: vi.fn(),
  Application: { addCss: vi.fn() },
  ContentView: class {},
  Observable: class {},
  View: class {},
  getViewById: vi.fn(),
  // Used both as `profile(name, fn)` and as the `@profile` method decorator.
  profile: (...args: unknown[]) => (typeof args[0] === 'string' ? args[1] : args[2]),
}));

vi.mock('./tokens', () => ({
  APP_ROOT_VIEW: 'APP_ROOT_VIEW',
  ENABLE_REUSABE_VIEWS: 'ENABLE_REUSABE_VIEWS',
  NATIVESCRIPT_ROOT_MODULE_ID: 'NATIVESCRIPT_ROOT_MODULE_ID',
  PREVENT_CHANGE_EVENTS_DURING_CD: 'PREVENT_CHANGE_EVENTS_DURING_CD',
  PREVENT_SPECIFIC_EVENTS_DURING_CD: 'PREVENT_SPECIFIC_EVENTS_DURING_CD',
  WRAP_CD_IN_TRANSACTION: 'WRAP_CD_IN_TRANSACTION',
}));
vi.mock('./element-registry', () => ({ isKnownView: () => true }));
vi.mock('./property-filter', () => ({ NAMESPACE_FILTERS: 'NAMESPACE_FILTERS' }));
vi.mock('./trace', () => ({ NativeScriptDebug: { enabled: false } }));
vi.mock('./view-util', () => ({ ViewUtil: class {} }));
vi.mock('./views', () => ({ getFirstNativeLikeView: vi.fn(), TextNode: class {} }));

import { type RendererType2, ViewEncapsulation } from '@angular/core';
import { addTaggedAdditionalCSS, removeTaggedAdditionalCSS } from '@nativescript/core';
import { EmulatedRenderer, NativeScriptRendererFactory } from './nativescript-renderer';

function componentType(id: string, encapsulation: ViewEncapsulation, css: string): RendererType2 {
  return { id, encapsulation, styles: [css], data: {} };
}

const host = () => ({ setAttribute: vi.fn() });

describe('NativeScriptRendererFactory', () => {
  let factory: NativeScriptRendererFactory;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(EmulatedRenderer.prototype, 'applyToHost').mockImplementation(() => undefined);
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
