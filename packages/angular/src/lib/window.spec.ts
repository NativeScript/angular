import { beforeEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({
  windows: undefined as unknown[] | undefined,
  rootView: undefined as unknown,
}));

vi.mock('@nativescript/core', () => ({
  Application: {
    getRootView: () => core.rootView,
    get setWindowContentResolver() {
      return core.windows ? () => undefined : undefined;
    },
    get getWindows() {
      return core.windows ? () => core.windows : undefined;
    },
  },
}));

import { getRootViews } from './window';

function view(name: string, modals: unknown[] = [], window?: unknown) {
  return { name, _getRootModalViews: () => modals, getNativeWindow: () => window };
}

describe('getRootViews', () => {
  beforeEach(() => {
    core.windows = undefined;
    core.rootView = undefined;
  });

  it('lists each modal once, after the root of the window it is presented in', () => {
    const modals: unknown[] = [];
    const first = { rootView: view('first', modals) };
    const second = { rootView: view('second', modals) };
    modals.push(view('over-second', [], second), view('over-first', [], first), view('unresolved'));
    core.windows = [first, second];

    expect(getRootViews().map((v) => (v as { name: string }).name)).toEqual([
      'first',
      'over-first',
      'second',
      'over-second',
      'unresolved',
    ]);
  });

  it('lists the application root and every modal without the window API', () => {
    core.rootView = view('root', [view('modal')]);

    expect(getRootViews().map((v) => (v as { name: string }).name)).toEqual(['root', 'modal']);
  });
});
