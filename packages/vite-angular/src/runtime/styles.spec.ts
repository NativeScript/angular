import { describe, expect, it, vi } from 'vitest';

vi.mock('@nativescript/core', () => ({ Http: { request: vi.fn() } }));

import { devServerOrigin, ExternalStylesheets, installExternalStyles } from './styles.js';

const ORIGIN = 'http://192.168.1.4:5173';

describe('devServerOrigin', () => {
  it('is the origin of a module served over http', () => {
    expect(devServerOrigin(`${ORIGIN}/node_modules/.vite/deps/runtime.js?v=1`)).toBe(ORIGIN);
  });

  it('is null outside a dev server', () => {
    expect(devServerOrigin('file:///app/bundle.mjs')).toBeNull();
    expect(devServerOrigin('not a url')).toBeNull();
  });
});

describe('ExternalStylesheets', () => {
  it('requests stylesheet URLs from the dev server', async () => {
    const request = vi.fn(async () => '.a {}');
    const sheets = new ExternalStylesheets(ORIGIN, request);

    await expect(sheets.load('/abc.css?ngcomp=ng-c1&e=0')).resolves.toBe('.a {}');
    expect(request).toHaveBeenCalledWith(`${ORIGIN}/abc.css?ngcomp=ng-c1&e=0`);
  });

  it('reloads the stylesheets a css-update changed, past every cache', async () => {
    const request = vi.fn(async () => '');
    const sheets = new ExternalStylesheets(ORIGIN, request);
    const api = { reloadExternalStyles: vi.fn() };

    sheets.applyUpdates(api as any, [
      { type: 'js-update', path: '/src/main.ts' },
      { type: 'css-update', path: '/abc.css', timestamp: 42 },
    ]);

    expect(api.reloadExternalStyles).toHaveBeenCalledTimes(1);
    const matches = api.reloadExternalStyles.mock.calls[0][0];
    expect(matches('/abc.css?ngcomp=ng-c1&e=0')).toBe(true);
    expect(matches('/other.css?ngcomp=ng-c2&e=0')).toBe(false);

    await sheets.load('/abc.css?ngcomp=ng-c1&e=0');
    expect(request).toHaveBeenLastCalledWith(`${ORIGIN}/abc.css?ngcomp=ng-c1&e=0&t=42`);
  });

  it('reloads nothing for updates without stylesheets', () => {
    const api = { reloadExternalStyles: vi.fn() };
    new ExternalStylesheets(ORIGIN).applyUpdates(api as any, [{ type: 'js-update', path: '/src/main.ts' }]);
    expect(api.reloadExternalStyles).not.toHaveBeenCalled();
  });
});

describe('installExternalStyles', () => {
  it('sets the loader and listens for stylesheet updates', async () => {
    const on = vi.fn();
    const createHotContext = vi.fn(() => ({ on }));
    const api = { setExternalStyleLoader: vi.fn(), reloadExternalStyles: vi.fn() };

    installExternalStyles(api as any, `${ORIGIN}/runtime.js`, async () => ({ createHotContext }));
    await vi.waitFor(() => expect(on).toHaveBeenCalledWith('vite:beforeUpdate', expect.any(Function)));

    expect(api.setExternalStyleLoader).toHaveBeenCalledWith(expect.any(Function));
  });

  it('does nothing outside a dev server', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const api = { setExternalStyleLoader: vi.fn() };

    installExternalStyles(api as any, 'file:///app/bundle.mjs', vi.fn());

    expect(api.setExternalStyleLoader).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('warns when @nativescript/angular predates the loader', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    installExternalStyles({} as any, `${ORIGIN}/runtime.js`, vi.fn());

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cannot load external component styles'));
    warn.mockRestore();
  });
});
