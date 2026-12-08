import {
  getAngularHmrRestoringRoute,
  isAngularHmrRestoringRoute,
  ɵgetNativeScriptHmrExtension,
  ɵsetNativeScriptHmrExtension,
} from './hmr-extension';

afterEach(() => ɵsetNativeScriptHmrExtension(null));

describe('HMR extension', () => {
  it('reports no route restore without an extension', () => {
    expect(ɵgetNativeScriptHmrExtension()).toBeNull();
    expect(isAngularHmrRestoringRoute()).toBe(false);
    expect(getAngularHmrRestoringRoute()).toBeNull();
  });

  it('reports the route the installed extension is restoring', () => {
    let restoring: string | null = '/detail/1';
    ɵsetNativeScriptHmrExtension({ restoringRoute: () => restoring });
    expect(isAngularHmrRestoringRoute()).toBe(true);
    expect(getAngularHmrRestoringRoute()).toBe('/detail/1');
    restoring = null;
    expect(isAngularHmrRestoringRoute()).toBe(false);
  });

  it('treats an extension without restoringRoute as idle', () => {
    ɵsetNativeScriptHmrExtension({});
    expect(isAngularHmrRestoringRoute()).toBe(false);
  });
});
