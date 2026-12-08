const STYLE_URL = '/src/app/settings.component.css?ngcomp=ng-c1&e=0';

jest.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  inject: (token: unknown) => {
    if (token === 'NATIVESCRIPT_ROOT_MODULE_ID') return 'root';
    if (token === 'NATIVESCRIPT_STYLE_BASE_URL') return 'http://localhost:5173';
    return typeof token === 'function' ? new (token as new () => unknown)() : null;
  },
  RendererStyleFlags2: {},
  ViewEncapsulation: { Emulated: 0, None: 2 },
}));

jest.mock('@nativescript/core', () => ({
  addTaggedAdditionalCSS: jest.fn(),
  removeTaggedAdditionalCSS: jest.fn(),
  Application: { addCss: jest.fn(), getRootView: jest.fn(), getWindows: jest.fn() },
  Http: { request: jest.fn() },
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
  NATIVESCRIPT_STYLE_BASE_URL: 'NATIVESCRIPT_STYLE_BASE_URL',
  PREVENT_CHANGE_EVENTS_DURING_CD: 'PREVENT_CHANGE_EVENTS_DURING_CD',
  PREVENT_SPECIFIC_EVENTS_DURING_CD: 'PREVENT_SPECIFIC_EVENTS_DURING_CD',
  WRAP_CD_IN_TRANSACTION: 'WRAP_CD_IN_TRANSACTION',
}));
jest.mock('./element-registry', () => ({ isKnownView: () => true }));
jest.mock('./property-filter', () => ({ NAMESPACE_FILTERS: 'NAMESPACE_FILTERS' }));
jest.mock('./trace', () => ({ NativeScriptDebug: { enabled: false, rendererError: jest.fn() } }));
jest.mock('./view-util', () => ({ ViewUtil: class {} }));
jest.mock('./views', () => ({ getFirstNativeLikeView: jest.fn(), TextNode: class {} }));

import { type RendererType2, ViewEncapsulation } from '@angular/core';
import { addTaggedAdditionalCSS, Application, Http, type View } from '@nativescript/core';
import { EmulatedRenderer } from './nativescript-renderer';

const CSS = '.title[_ngcontent-ng-c1] { color: red; }';

interface FakeRoot {
  name: string;
  _onCssStateChange: jest.Mock;
  _getRootModalViews: jest.Mock;
}

let modals: FakeRoot[] = [];

function fakeRoot(name: string): FakeRoot {
  return { name, _onCssStateChange: jest.fn(), _getRootModalViews: jest.fn(() => modals) };
}

function createRenderer() {
  const type: RendererType2 = {
    id: 'ng-c1',
    encapsulation: ViewEncapsulation.Emulated,
    styles: [],
    data: {},
    getExternalStyles: () => [STYLE_URL],
  };
  return new EmulatedRenderer(type, {} as View);
}

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('EmulatedRenderer external styles', () => {
  let mainRoot: FakeRoot;
  let modal: FakeRoot;
  let nestedModal: FakeRoot;

  beforeEach(() => {
    jest.clearAllMocks();
    mainRoot = fakeRoot('main');
    modal = fakeRoot('modal');
    nestedModal = fakeRoot('nested modal');
    modals = [modal, nestedModal];
    (Application.getRootView as jest.Mock).mockReturnValue(mainRoot);
    (Application.getWindows as jest.Mock).mockReturnValue([{ rootView: mainRoot }]);
    (Http.request as jest.Mock).mockResolvedValue({ statusCode: 200, content: { toString: () => CSS } });
  });

  it('restyles the main root and every modal root once the sheets load', async () => {
    createRenderer();
    await flushPromises();

    expect(addTaggedAdditionalCSS).toHaveBeenCalledWith(CSS, 'root:ng_c1');
    expect(mainRoot._onCssStateChange).toHaveBeenCalledTimes(1);
    expect(modal._onCssStateChange).toHaveBeenCalledTimes(1);
    expect(nestedModal._onCssStateChange).toHaveBeenCalledTimes(1);
  });

  it('restyles modal roots when a style update reloads the sheets', async () => {
    const renderer = createRenderer();
    await flushPromises();
    jest.clearAllMocks();

    expect(renderer.externalStyleChanged('/src/app/settings.component.css', 42)).toBe(true);
    await flushPromises();

    expect(Http.request).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('t=42') }));
    expect(modal._onCssStateChange).toHaveBeenCalledTimes(1);
    expect(nestedModal._onCssStateChange).toHaveBeenCalledTimes(1);
  });

  it('restyles the root view of every window', async () => {
    const secondRoot = fakeRoot('second window');
    (Application.getWindows as jest.Mock).mockReturnValue([{ rootView: mainRoot }, { rootView: secondRoot }, {}]);

    createRenderer();
    await flushPromises();

    expect(mainRoot._onCssStateChange).toHaveBeenCalledTimes(1);
    expect(secondRoot._onCssStateChange).toHaveBeenCalledTimes(1);
    expect(modal._onCssStateChange).toHaveBeenCalledTimes(1);
  });

  it('restyles the root and modal roots on a core without the window registry', async () => {
    (Application as { getWindows?: unknown }).getWindows = undefined;
    try {
      createRenderer();
      await flushPromises();
    } finally {
      (Application as { getWindows?: unknown }).getWindows = jest.fn();
    }

    expect(mainRoot._onCssStateChange).toHaveBeenCalledTimes(1);
    expect(modal._onCssStateChange).toHaveBeenCalledTimes(1);
  });
});
