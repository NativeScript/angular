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
  Application: { addCss: vi.fn(), getRootView: vi.fn() },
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
vi.mock('./trace', () => ({ NativeScriptDebug: { enabled: false, rendererError: vi.fn() } }));
vi.mock('./view-util', () => ({ ViewUtil: class {} }));
vi.mock('./window', () => ({ restyleRootViews: vi.fn() }));
vi.mock('./views', () => ({ getFirstNativeLikeView: vi.fn(), TextNode: class {} }));

import { type RendererType2, ViewEncapsulation } from '@angular/core';
import { addTaggedAdditionalCSS, removeTaggedAdditionalCSS } from '@nativescript/core';
import { EmulatedRenderer, NativeScriptRendererFactory } from './nativescript-renderer';
import { setExternalStyleLoader } from './external-styles';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function withExternal(id: string, encapsulation: ViewEncapsulation, urls: string[]) {
  const getExternalStyles = vi.fn((_id?: string) => urls);
  const type: RendererType2 = { id, encapsulation, styles: [], data: {}, getExternalStyles };
  return { type, getExternalStyles };
}

const host = () => ({ setAttribute: vi.fn() });

describe('NativeScriptRendererFactory external runtime styles', () => {
  let factory: NativeScriptRendererFactory;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(EmulatedRenderer.prototype, 'applyToHost').mockImplementation(() => undefined);
    factory = new NativeScriptRendererFactory();
    setExternalStyleLoader(async (url) => `.x { color: ${url}; }`);
  });

  afterEach(() => {
    factory.ngOnDestroy();
    setExternalStyleLoader(null);
  });

  it('asks for emulated sheets scoped to the sanitized component id', async () => {
    const { type, getExternalStyles } = withExternal('ng-c1', ViewEncapsulation.Emulated, ['red']);
    factory.createRenderer(host(), type);
    await flush();

    expect(getExternalStyles).toHaveBeenCalledWith('ng_c1');
    expect(addTaggedAdditionalCSS).toHaveBeenCalledWith('.x { color: red; }', 'root:ng-c1:external');
  });

  it('asks for unscoped sheets when the component is not encapsulated', () => {
    const { type, getExternalStyles } = withExternal('ng-c2', ViewEncapsulation.None, ['blue']);
    factory.createRenderer(host(), type);

    expect(getExternalStyles).toHaveBeenCalledWith(undefined);
  });

  it('removes them when the component is replaced', async () => {
    factory.createRenderer(host(), withExternal('ng-c1', ViewEncapsulation.None, ['red']).type);
    await flush();

    factory.componentReplaced('ng-c1');

    expect(removeTaggedAdditionalCSS).toHaveBeenCalledWith('root:ng-c1:external');
  });
});
