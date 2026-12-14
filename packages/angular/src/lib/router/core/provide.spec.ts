import { ApplicationRef } from '@angular/core';
import { NavigationEnd, Router, Routes } from '@angular/router';
import { FakeHost } from '../testing/fake-host';
import { createRootInjector } from '../testing/harness';
import { NavigationManager } from './manager';
import { provideRouteSet, provideStackRouter } from './provide';
import { StackRouter } from './stack-router';

class Home {}
class Detail {}

const routes: Routes = [
  { path: '', component: Home },
  { path: 'detail', component: Detail },
];

describe('provideStackRouter', () => {
  function bootstrap() {
    // `provideRouter` looks the application up when it registers its bootstrap listener.
    const injector = createRootInjector([
      provideStackRouter(routes),
      { provide: ApplicationRef, useValue: { components: [] } },
    ]);
    const router = injector.get(Router);
    const manager = injector.get(NavigationManager);
    return { injector, router, manager };
  }

  it('makes the root Router the router of the root stack', () => {
    const { injector, router, manager } = bootstrap();

    expect(router).toBeInstanceOf(StackRouter);
    expect(router).toBe(manager.root.router);
    expect(manager.root.injector.get(Router)).toBe(router);
    injector.destroy();
  });

  it('runs the initial navigation and shows it in an outlet that registers afterwards', async () => {
    const { injector, router, manager } = bootstrap();
    const ended = new Promise<void>((resolve) =>
      router.events.subscribe((event) => event instanceof NavigationEnd && resolve()),
    );

    router.initialNavigation();
    await ended;
    const host = new FakeHost();
    host.stack = manager.root;
    manager.root.attachOutlet(host);
    await manager.root.whenSettled();

    expect(manager.root.entries.length).toBe(1);
    expect(host.log).toEqual(['create:']);
    expect(host.kinds).toEqual(['push']);

    await expect(router.navigateByUrl('/detail')).resolves.toBe(true);
    expect(router.url).toBe('/detail');
    expect(manager.root.entries.length).toBe(2);
    expect(manager.stackForRoute(router.routerState.root.firstChild!)).toBe(manager.root);
    injector.destroy();
  });

  it('resolves the routes of a named stack from registered sets, then from the root config', () => {
    const picker: Routes = [{ path: 'pick', component: Detail }];
    const injector = createRootInjector([
      provideStackRouter([...routes, { path: 'sheet', component: Detail, outlet: 'sheet' }]),
      provideRouteSet('picker', picker),
      { provide: ApplicationRef, useValue: { components: [] } },
    ]);
    const manager = injector.get(NavigationManager);

    expect(manager.routesFor('picker')).toEqual(picker);
    expect(manager.routesFor('sheet')).toEqual([{ path: 'sheet', component: Detail }]);
    expect(manager.routesFor('unknown')).toBeUndefined();
    injector.destroy();
  });

  it('tracks the stack that was active last, falling back when it is destroyed', async () => {
    const { injector, router, manager } = bootstrap();
    await router.navigateByUrl('/detail');
    expect(manager.active).toBe(manager.root);

    const modal = manager.createStack({ routes });
    await modal.navigateByUrl('/detail');
    expect(manager.active).toBe(modal);

    manager.destroyStack(modal);
    expect(manager.active).toBe(manager.root);
    injector.destroy();
  });

  it('reports the events of every stack on the root Router, and only their own on the others', async () => {
    const { injector, router, manager } = bootstrap();
    const modal = manager.createStack({ routes });
    const atRoot: string[] = [];
    const inModal: string[] = [];
    router.events.subscribe((event) => event instanceof NavigationEnd && atRoot.push(event.url));
    modal.router.events.subscribe((event) => event instanceof NavigationEnd && inModal.push(event.url));

    await router.navigateByUrl('/detail');
    await modal.navigateByUrl('/detail');

    expect(atRoot).toEqual(['/detail', '/detail']);
    expect(inModal).toEqual(['/detail']);
    injector.destroy();
  });
});
