vi.mock('@nativescript/core', () => ({
  addTaggedAdditionalCSS: vi.fn(),
  removeTaggedAdditionalCSS: vi.fn(),
}));
vi.mock('./trace', () => ({ NativeScriptDebug: { rendererError: vi.fn() } }));
vi.mock('./window', () => ({ restyleRootViews: vi.fn() }));

import { addTaggedAdditionalCSS, removeTaggedAdditionalCSS } from '@nativescript/core';
import { restyleRootViews } from './window';
import {
  addExternalStyles,
  reloadExternalStyles,
  removeExternalStyles,
  setExternalStyleLoader,
} from './external-styles';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const upper = (css: string) => css.toUpperCase();

describe('external styles', () => {
  const removeAfter: ReturnType<typeof addExternalStyles>[] = [];
  const add = (...args: Parameters<typeof addExternalStyles>) => {
    const sheets = addExternalStyles(...args);
    removeAfter.push(sheets);
    return sheets;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setExternalStyleLoader(null);
  });

  afterEach(() => {
    removeAfter.splice(0).forEach(removeExternalStyles);
  });

  it('ignores components without external styles', () => {
    expect(add([], 'tag', upper)).toBeNull();
    expect(add(undefined, 'tag', upper)).toBeNull();
  });

  it('applies loaded sheets under their tag and restyles the roots', async () => {
    setExternalStyleLoader(async (url) => `.${url}{}`);

    add(['a', 'b'], 'root:c1:external', upper);
    await flush();

    expect(addTaggedAdditionalCSS).toHaveBeenCalledWith('.A{}', 'root:c1:external');
    expect(addTaggedAdditionalCSS).toHaveBeenCalledWith('.B{}', 'root:c1:external');
    expect(restyleRootViews).toHaveBeenCalled();
  });

  it('warns once and applies nothing without a loader', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    add(['a'], 't1', upper);
    add(['b'], 't2', upper);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(addTaggedAdditionalCSS).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reloads only the sheets whose URL matches, replacing their CSS', async () => {
    let version = 1;
    setExternalStyleLoader(async (url) => `${url}${version}`);
    add(['a.css'], 'ta', upper);
    add(['b.css'], 'tb', upper);
    await flush();
    vi.clearAllMocks();

    version = 2;
    reloadExternalStyles((url) => url === 'b.css');
    await flush();

    expect(removeTaggedAdditionalCSS).toHaveBeenCalledWith('tb');
    expect(removeTaggedAdditionalCSS).not.toHaveBeenCalledWith('ta');
    expect(addTaggedAdditionalCSS).toHaveBeenCalledTimes(1);
    expect(addTaggedAdditionalCSS).toHaveBeenCalledWith('B.CSS2', 'tb');
  });

  it('keeps the newest of two overlapping loads', async () => {
    const pending: ((css: string) => void)[] = [];
    setExternalStyleLoader(() => new Promise<string>((resolve) => pending.push(resolve)));
    add(['a'], 'ta', (css) => css);
    reloadExternalStyles();

    pending[1]('new');
    pending[0]('old');
    await flush();

    expect(addTaggedAdditionalCSS).toHaveBeenCalledTimes(1);
    expect(addTaggedAdditionalCSS).toHaveBeenCalledWith('new', 'ta');
  });

  it('drops a load that finishes after the styles were removed', async () => {
    let resolve: (css: string) => void = () => undefined;
    setExternalStyleLoader(() => new Promise<string>((r) => (resolve = r)));
    const sheets = add(['a'], 'ta', upper);

    removeExternalStyles(sheets);
    resolve('late');
    await flush();

    expect(removeTaggedAdditionalCSS).toHaveBeenCalledWith('ta');
    expect(addTaggedAdditionalCSS).not.toHaveBeenCalled();
  });
});
