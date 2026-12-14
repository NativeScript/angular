import { Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  NavigationEnd: class {},
  NavigationCancel: class {},
  NavigationError: class {},
  Router: class {},
}));
vi.mock('@angular/router', () => ({
  NavigationEnd: mocks.NavigationEnd,
  NavigationCancel: mocks.NavigationCancel,
  NavigationError: mocks.NavigationError,
  Router: mocks.Router,
}));

let route: typeof import('./route.js');

function fakeRouter(url: string, { navigated = true } = {}) {
  const events = new Subject<unknown>();
  let current: object | null = null;
  const router = {
    url,
    config: [] as unknown[],
    navigated,
    events,
    getCurrentNavigation: () => current,
    navigateByUrl: vi.fn((target: string) => {
      router.url = target;
      return Promise.resolve(true);
    }),
    /** Marks a navigation the app started on its own as in progress. */
    startNavigation: () => (current = {}),
    settle: () => {
      current = null;
      events.next(new mocks.NavigationEnd());
    },
  };
  const injector = { get: (token: unknown) => (token === mocks.Router ? router : null) } as any;
  return { router, injector };
}

beforeEach(async () => {
  vi.resetModules();
  route = await import('./route.js');
});

describe('route restore', () => {
  it('replays the saved URL in the rebooted app, without animation', async () => {
    const old = fakeRouter('/settings/profile');
    expect(route.captureRoute('primary', old.injector)).toBe('/settings/profile');

    const next = fakeRouter('/');
    await route.restoreRoute('primary', next.injector);

    expect(next.router.navigateByUrl).toHaveBeenCalledWith('/settings/profile', { animated: false });
  });

  it('waits for the initial navigation before replaying', async () => {
    route.captureRoute('primary', fakeRouter('/tabs/(home:feed//search:results)').injector);
    const { router, injector } = fakeRouter('/', { navigated: false });

    const restored = route.restoreRoute('primary', injector);
    await Promise.resolve();
    expect(router.navigateByUrl).not.toHaveBeenCalled();

    router.settle();
    await restored;
    expect(router.navigateByUrl).toHaveBeenCalledWith('/tabs/(home:feed//search:results)', { animated: false });
  });

  it('does not navigate when the app already shows the saved URL', async () => {
    route.captureRoute('primary', fakeRouter('/').injector);
    const { router, injector } = fakeRouter('/');

    await route.restoreRoute('primary', injector);

    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('replays again when the app supersedes the replay with its own navigation', async () => {
    route.captureRoute('primary', fakeRouter('/tabs/(home:feed)').injector);
    const { router, injector } = fakeRouter('/tabs');
    router.navigateByUrl
      .mockImplementationOnce(() => {
        router.startNavigation();
        return Promise.resolve(false);
      })
      .mockImplementationOnce(() => Promise.resolve(true));

    const restored = route.restoreRoute('primary', injector);
    await vi.waitFor(() => expect(router.navigateByUrl).toHaveBeenCalledTimes(1));
    router.settle();
    await restored;

    expect(router.navigateByUrl).toHaveBeenCalledTimes(2);
  });

  it('does not replay again when the replay is rejected', async () => {
    route.captureRoute('primary', fakeRouter('/guarded').injector);
    const { router, injector } = fakeRouter('/');
    router.navigateByUrl.mockImplementation(() => Promise.resolve(false));

    await route.restoreRoute('primary', injector);

    expect(router.navigateByUrl).toHaveBeenCalledTimes(1);
  });

  it('keeps the saved URL until an app restores it, across failed reboots', async () => {
    route.captureRoute('primary', fakeRouter('/detail/1').injector);

    // The next app never bootstrapped; nothing restored the URL.
    const { router, injector } = fakeRouter('/');
    await route.restoreRoute('primary', injector);
    expect(router.navigateByUrl).toHaveBeenCalledWith('/detail/1', { animated: false });

    await route.restoreRoute('primary', fakeRouter('/').injector);
    expect(router.navigateByUrl).toHaveBeenCalledTimes(1);
  });

  it('keeps the restore target when rebooting mid-restore', async () => {
    route.captureRoute('primary', fakeRouter('/a/(side:panel)').injector);
    const midRestore = fakeRouter('/', { navigated: false });
    void route.restoreRoute('primary', midRestore.injector);

    expect(route.captureRoute('primary', midRestore.injector)).toBe('/a/(side:panel)');
  });

  it('keeps each window’s URL apart', async () => {
    route.captureRoute('primary', fakeRouter('/one').injector);
    route.captureRoute('w2', fakeRouter('/two').injector);
    const second = fakeRouter('/');

    await route.restoreRoute('w2', second.injector);

    expect(second.router.navigateByUrl).toHaveBeenCalledWith('/two', { animated: false });
  });

  it('saves nothing for an app without a router', () => {
    expect(route.captureRoute('primary', { get: () => null } as any)).toBeUndefined();
  });
});

describe('clearRouteConfigCaches', () => {
  it('drops router-private caches, destroying cached injectors, and keeps public config', () => {
    const destroy = vi.fn();
    const lazyChild: Record<string, unknown> = { path: 'lazy', _loadedComponent: class {} };
    const config: Record<string, unknown> = {
      path: 'a',
      data: { title: 'A' },
      _injector: { destroy },
      _loadedRoutes: [lazyChild],
      children: [{ path: 'b', _loadedComponent: class {} }],
    };

    route.clearRouteConfigCaches([config]);

    expect(destroy).toHaveBeenCalled();
    expect(config).toEqual({ path: 'a', data: { title: 'A' }, children: [{ path: 'b' }] });
    expect(lazyChild).toEqual({ path: 'lazy' });
  });
});
