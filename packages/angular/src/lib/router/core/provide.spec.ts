import { ApplicationRef } from '@angular/core';
import { NavigationEnd, Router, Routes } from '@angular/router';
import { FakeHost } from '../testing/fake-host';
import { createRootInjector } from '../testing/harness';
import { NavigationManager } from './manager';
import { provideStackRouter } from './provide';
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
});
