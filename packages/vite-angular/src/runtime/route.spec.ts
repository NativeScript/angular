import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  NavigationEnd: class {},
  NavigationCancel: class {},
  NavigationError: class {},
  Router: class {},
  NSRouteReuseStrategy: class {},
}));
vi.mock('@angular/router', () => ({
  NavigationEnd: mocks.NavigationEnd,
  NavigationCancel: mocks.NavigationCancel,
  NavigationError: mocks.NavigationError,
  Router: mocks.Router,
}));
vi.mock('@nativescript/angular', () => ({ NSRouteReuseStrategy: mocks.NSRouteReuseStrategy }));

let route: typeof import('./route.js');

function fakeRouter(url: string) {
  const events = new Subject<unknown>();
  const router = {
    url,
    config: [] as unknown[],
    navigated: false,
    events,
    getCurrentNavigation: () => null,
    navigateByUrl: vi.fn(() => Promise.resolve(true)),
  };
  const reuse = { clearAllCaches: vi.fn() };
  const injector = {
    get: (token: unknown) => (token === mocks.Router ? router : token === mocks.NSRouteReuseStrategy ? reuse : null),
  } as any;
  return { router, reuse, injector };
}

/** The old app's participant saves; returns the snapshot state. */
function reboot(url: string) {
  return route.routeParticipant(fakeRouter(url).injector).save();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  route = await import('./route.js');
});

afterEach(() => vi.useRealTimers());

describe('route restore', () => {
  it('has nothing to restore before a reboot', () => {
    expect(route.hmrStartPath()).toBeUndefined();
    expect(route.restoringRoute()).toBeNull();
  });

  it('boots at the URL saved before the reboot, until a booted app restores it', async () => {
    const { reuse, injector } = fakeRouter('/settings/profile');
    expect(route.routeParticipant(injector).save()).toBe('/settings/profile');
    expect(reuse.clearAllCaches).toHaveBeenCalled();

    // A failed bootstrap asks again.
    expect(route.hmrStartPath()).toBe('/settings/profile');
    expect(route.hmrStartPath()).toBe('/settings/profile');
    expect(route.restoringRoute()).toBe('/settings/profile');

    const next = fakeRouter('/settings/profile');
    next.router.navigated = true;
    await route.routeParticipant(next.injector).restore('/settings/profile');
    expect(route.hmrStartPath()).toBeUndefined();
  });

  it('boots named-outlet URLs at / and replays them after the initial navigation', async () => {
    reboot('/tabs/(home:feed//search:results)');
    expect(route.hmrStartPath()).toBe('/');

    const { router, injector } = fakeRouter('/');
    route.routeParticipant(injector).restore(undefined);
    expect(router.navigateByUrl).not.toHaveBeenCalled();

    router.events.next(new mocks.NavigationEnd());
    await Promise.resolve();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/tabs/(home:feed//search:results)');
  });

  it('replays a named-outlet URL again when the app supersedes it with its own navigation', async () => {
    reboot('/tabs/(home:feed//search:results)');
    route.hmrStartPath();
    const { router, injector } = fakeRouter('/tabs');
    router.navigated = true;
    let current: object | null = null;
    router.getCurrentNavigation = () => current;
    router.navigateByUrl
      .mockImplementationOnce(() => {
        current = {};
        return Promise.resolve(false);
      })
      .mockImplementationOnce(() => Promise.resolve(true));

    route.routeParticipant(injector).restore(undefined);
    await vi.waitFor(() => expect(router.navigateByUrl).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(router.navigateByUrl).toHaveBeenCalledTimes(1);

    current = null;
    router.events.next(new mocks.NavigationEnd());
    await vi.waitFor(() => expect(router.navigateByUrl).toHaveBeenCalledTimes(2));
    expect(router.navigateByUrl).toHaveBeenLastCalledWith('/tabs/(home:feed//search:results)');
  });

  it('does not replay again when the replayed URL is rejected', async () => {
    reboot('/tabs/(home:feed)');
    route.hmrStartPath();
    const { router, injector } = fakeRouter('/tabs');
    router.navigated = true;
    router.navigateByUrl.mockImplementation(() => Promise.resolve(false));

    route.routeParticipant(injector).restore(undefined);
    await vi.waitFor(() => expect(router.navigateByUrl).toHaveBeenCalledTimes(1));
    router.events.next(new mocks.NavigationEnd());
    await Promise.resolve();
    expect(router.navigateByUrl).toHaveBeenCalledTimes(1);
  });

  it('keeps the restore window open until shortly after navigation settles', async () => {
    reboot('/detail/1');
    route.hmrStartPath();
    const { router, injector } = fakeRouter('/detail/1');
    router.navigated = true;

    route.routeParticipant(injector).restore(undefined);
    await Promise.resolve();
    expect(route.restoringRoute()).toBe('/detail/1');

    vi.advanceTimersByTime(1000);
    expect(route.restoringRoute()).toBeNull();
  });

  it('keeps the restore target when rebooting mid-restore', () => {
    reboot('/a/(side:panel)');
    route.hmrStartPath();

    expect(reboot('/')).toBe('/a/(side:panel)');
    expect(route.hmrStartPath()).toBe('/');
    expect(route.restoringRoute()).toBe('/a/(side:panel)');
  });

  it('ends the restore window if navigation never settles', () => {
    reboot('/x');
    route.hmrStartPath();
    vi.advanceTimersByTime(10000);
    expect(route.restoringRoute()).toBeNull();
  });

  it('still saves the URL when the route reuse caches fail to clear', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { reuse, injector } = fakeRouter('/talk/(todayTab:today//libraryTab:library)');
    reuse.clearAllCaches.mockImplementation(() => {
      throw new Error('No componentRef found in DetachedRouteHandle');
    });

    expect(route.routeParticipant(injector).save()).toBe('/talk/(todayTab:today//libraryTab:library)');
    expect(warn).toHaveBeenCalled();
    expect(route.hmrStartPath()).toBe('/');
    expect(route.restoringRoute()).toBe('/talk/(todayTab:today//libraryTab:library)');
    warn.mockRestore();
  });

  it('saves nothing for an app without a router', () => {
    expect(route.routeParticipant({ get: () => null } as any).save()).toBeUndefined();
    expect(route.hmrStartPath()).toBeUndefined();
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
