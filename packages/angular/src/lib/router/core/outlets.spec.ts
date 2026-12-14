import { EnvironmentInjector } from '@angular/core';
import { CanActivateFn, ROUTES, Routes } from '@angular/router';
import { FakeHost } from '../testing/fake-host';
import { createRootInjector } from '../testing/harness';
import { NavigationManager } from './manager';
import { StackEntry } from './model';
import { NavigationStack } from './stack';

class Page {}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

/**
 * A parent routing the stacks shown in its pages through named outlets, as legacy apps write it:
 * `/home/(feed:post/3)`, `{ outlets: { feed: [...] } }`. Scenario E3 of docs/router-scenarios.md.
 */
describe('a parent routing its child stacks', () => {
  let injector: EnvironmentInjector;
  let manager: NavigationManager;
  let ran: string[];

  const counted =
    (name: string): CanActivateFn =>
    () => {
      ran.push(name);
      return true;
    };

  const routes: Routes = [
    { path: '', redirectTo: '/home/(feed:list//side:a)', pathMatch: 'full' },
    { path: 'other', component: Page },
    {
      path: 'home',
      component: Page,
      children: [
        { path: 'list', component: Page, outlet: 'feed', canActivate: [counted('feed list')] },
        { path: 'post/:id', component: Page, outlet: 'feed' },
        { path: 'a', component: Page, outlet: 'side' },
        { path: 'b', component: Page, outlet: 'side' },
      ],
    },
  ];

  function open(options: { routes: Routes; host?: StackEntry; name?: string }): NavigationStack {
    const stack = manager.createStack(options);
    const host = new FakeHost();
    host.stack = stack;
    stack.attachOutlet(host);
    return stack;
  }

  /** The stacks the home page's template declares: `feed` and `side`, as a real page would create them. */
  function homeDeclares(root: NavigationStack, outlets: Array<{ name: string; initialUrl: string }>) {
    const created: NavigationStack[] = [];
    const host = (root as unknown as { presenter: FakeHost }).presenter;
    host.created = (entry) => {
      if (!root.router.serializeUrl(entry.url).startsWith('/home')) {
        return;
      }
      for (const { name, initialUrl } of outlets) {
        const stack = open({ routes: manager.routesFor(name, entry)!, name, host: entry });
        created.push(stack);
        void stack.start(initialUrl);
      }
    };
    return created;
  }

  beforeEach(() => {
    ran = [];
    injector = createRootInjector([{ provide: ROUTES, multi: true, useValue: routes }]);
    manager = new NavigationManager(injector);
  });

  afterEach(() => {
    for (const stack of manager.stacks) {
      manager.destroyStack(stack);
    }
    injector.destroy();
  });

  async function home() {
    const root = open({ routes });
    await root.navigateByUrl('/other');
    const created = homeDeclares(root, [
      { name: 'feed', initialUrl: 'list' },
      { name: 'side', initialUrl: 'a' },
    ]);
    await root.navigateByUrl('/home/(feed:post/3)');
    await flush();
    const [feed, side] = created;
    return { root, feed, side };
  }

  it('finds the routes of a named stack where Angular expects them, below the page route', async () => {
    const { feed } = await home();
    expect(feed.routes.map((route) => route.path)).toEqual(['list', 'post/:id']);
    expect(feed.routes.every((route) => route.outlet === undefined)).toBe(true);
  });

  it('starts the stacks of a new page at the outlets of the URL it was navigated with', async () => {
    const { root, feed, side } = await home();

    expect(root.entries.map((entry) => root.router.serializeUrl(entry.url))).toEqual(['/other', '/home']);
    expect(feed.router.url).toBe('/post/3');
    expect(side.router.url).toBe('/a');
    expect(root.router.url).toBe(`/home/(feed~${feed.id}:post/3//side~${side.id}:a)`);
  });

  it('routes a stack of the current page without navigating the parent', async () => {
    const { root, feed, side } = await home();

    await expect(root.router.navigate(['/home', { outlets: { feed: ['post', 4] } }])).resolves.toBe(true);

    expect(feed.entries.map((entry) => feed.router.serializeUrl(entry.url))).toEqual(['/post/3', '/post/4']);
    expect(root.entries.length).toBe(2);
    expect(side.router.url).toBe('/a');
    expect(root.router.url).toBe(`/home/(feed~${feed.id}:post/4//side~${side.id}:a)`);
  });

  it('accepts outlet commands relative to the page route', async () => {
    const { root, feed } = await home();
    const page = root.router.routerState.root.firstChild!;

    await expect(root.router.navigate([{ outlets: { feed: ['list'] } }], { relativeTo: page })).resolves.toBe(true);

    expect(feed.router.url).toBe('/list');
  });

  it('is one navigation from the caller: a new page whose tab starts at the outlet URL', async () => {
    const root = open({ routes });
    await root.navigateByUrl('/other');
    const created = homeDeclares(root, [{ name: 'feed', initialUrl: 'list' }]);

    await expect(root.router.navigate(['/home', { outlets: { feed: ['post', 7] } }])).resolves.toBe(true);
    await flush();

    const [feed] = created;
    expect(feed.entries.map((entry) => feed.router.serializeUrl(entry.url))).toEqual(['/post/7']);
  });

  it('applies per-outlet options to the navigation of the stack an outlet addresses', async () => {
    const { root, feed } = await home();
    await root.router.navigateByUrl('/home/(feed:post/4)');
    expect(feed.entries.length).toBe(2);

    await root.router.navigate(['/home', { outlets: { feed: ['list'] } }], {
      outletExtras: { feed: { clearHistory: true } },
    } as object);

    expect(feed.entries.map((entry) => feed.router.serializeUrl(entry.url))).toEqual(['/list']);
  });

  it('keeps the stacks a URL leaves out', async () => {
    const { root, feed, side } = await home();
    await side.navigateByUrl('/b');

    await root.router.navigateByUrl('/home/(feed:post/9)');

    expect(feed.router.url).toBe('/post/9');
    expect(side.router.url).toBe('/b');
  });

  it('fails a navigation that names a stack the page does not show, and moves nothing', async () => {
    const { root, feed } = await home();

    await expect(root.router.navigateByUrl('/home/(feed:post/5//missing:x)')).rejects.toThrow(/no stack.*'missing'/);

    expect(feed.router.url).toBe('/post/3');
    expect(root.entries.length).toBe(2);
  });

  it('picks one of several stacks of the same name by its id', async () => {
    const root = open({ routes });
    const created = homeDeclares(root, [
      { name: 'feed', initialUrl: 'list' },
      { name: 'feed', initialUrl: 'list' },
    ]);
    await root.navigateByUrl('/home');
    await flush();
    const [first, second] = created;

    await root.router.navigateByUrl(`/home/(feed~${first.id}:post/1)`);
    expect(first.router.url).toBe('/post/1');
    expect(second.router.url).toBe('/list');

    await root.router.navigateByUrl(`/home/(feed:post/2)`);
    expect(first.router.url).toBe('/post/2');
  });

  it('routes outlets that a configured redirect adds, without running their guards in the parent', async () => {
    const root = open({ routes });
    const created = homeDeclares(root, [
      { name: 'feed', initialUrl: 'post/0' },
      { name: 'side', initialUrl: 'b' },
    ]);

    await root.navigateByUrl('/');
    await flush();
    const [feed, side] = created;

    expect(root.router.serializeUrl(root.top!.url)).toBe('/home');
    expect(feed.router.url).toBe('/list');
    expect(side.router.url).toBe('/a');
    expect(ran).toEqual(['feed list']);
  });

  it('routes outlets written at the root of the URL to named stacks that are not in a page', async () => {
    const tabs: Routes = [
      { path: '', redirectTo: '/(one:a//two:b)', pathMatch: 'full' },
      { path: 'a', component: Page, outlet: 'one' },
      { path: 'b', component: Page, outlet: 'two' },
      { path: 'c', component: Page, outlet: 'two' },
    ];
    injector.destroy();
    injector = createRootInjector([{ provide: ROUTES, multi: true, useValue: tabs }]);
    manager = new NavigationManager(injector);
    const root = manager.root;

    await root.navigateByUrl('/');
    const one = open({ routes: manager.routesFor('one')!, name: 'one' });
    const two = open({ routes: manager.routesFor('two')!, name: 'two' });
    await one.start();
    await two.start();

    expect(one.router.url).toBe('/a');
    expect(two.router.url).toBe('/b');
    expect(root.router.url).toBe(`/(one~${one.id}:a//two~${two.id}:b)`);

    await expect(root.router.navigateByUrl('/(two:c)')).resolves.toBe(true);
    expect(two.router.url).toBe('/c');
    expect(one.router.url).toBe('/a');
  });
});
