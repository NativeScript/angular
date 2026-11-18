import { Location } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import {
  ActivatedRoute,
  CanActivateFn,
  CanDeactivateFn,
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  NavigationStart,
  ResolveFn,
  Router,
  ROUTES,
  Routes,
  UrlSerializer,
} from '@angular/router';
import { of } from 'rxjs';
import { FakeHost } from '../testing/fake-host';
import { createStackHarness, StackHarness } from '../testing/harness';
import { GuardNavigation, NavigationContext } from './context';

class PageA {}
class PageB {}
class PageC {}
class Shell {}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

@Injectable({ providedIn: 'root' })
class RefusingGuard {
  canDeactivate(): boolean {
    return false;
  }
}
const never = new Promise<string>(() => undefined);

describe('NavigationStack', () => {
  let h: StackHarness;
  let log: string[];

  const activates =
    (name: string): CanActivateFn =>
    () => {
      log.push(`activate:${name}`);
      return true;
    };
  const resolves =
    (name: string): ResolveFn<string> =>
    () => {
      log.push(`resolve:${name}`);
      return name;
    };
  const mainEvents = () => h.eventNames().filter((name) => !name.includes('Activation'));
  const urls = () => h.stack.entries.map((entry) => h.manager.urlSerializer.serialize(entry.url));
  const lastCancel = () =>
    h.events.filter((event): event is NavigationCancel => event instanceof NavigationCancel).pop();

  const plain: Routes = [
    { path: 'a', component: PageA },
    { path: 'b', component: PageB },
    { path: 'c', component: PageC },
  ];

  beforeEach(() => {
    log = [];
  });

  afterEach(() => {
    h?.destroy();
    jest.restoreAllMocks();
  });

  describe('creating an entry', () => {
    it('pushes the first entry through the stock pipeline', async () => {
      h = createStackHarness([
        { path: 'a', component: PageA, canActivate: [activates('a')], resolve: { value: resolves('a') } },
      ]);

      await expect(h.stack.navigateByUrl('/a')).resolves.toBe(true);

      expect(urls()).toEqual(['/a']);
      expect(h.stack.url).toBe('/a');
      expect(h.host.kinds).toEqual(['push']);
      expect(log).toEqual(['activate:a', 'resolve:a']);
      expect(mainEvents()).toEqual([
        'NavigationStart',
        'RoutesRecognized',
        'GuardsCheckStart',
        'GuardsCheckEnd',
        'ResolveStart',
        'ResolveEnd',
        'NavigationEnd',
      ]);
    });

    it('is driven by a stock Router that application code can inject', async () => {
      h = createStackHarness([{ path: 'a', component: PageA, title: 'Page A', resolve: { value: resolves('a') } }]);
      await h.stack.navigateByUrl('/a');

      const router = h.stack.injector.get(Router);
      expect(router).toBe(h.stack.router);
      expect(router.url).toBe('/a');
      const route = router.routerState.root.firstChild!;
      expect(route).toBeInstanceOf(ActivatedRoute);
      expect(route.snapshot.data['value']).toBe('a');
      expect(route.snapshot.title).toBe('Page A');
      expect(h.stack.top!.state).toBe(router.routerState);
    });

    it('gives every page its own routes, also for a route the stack already shows', async () => {
      h = createStackHarness([
        { path: 'item/:id', component: PageA, canActivate: [activates('item')], resolve: { value: resolves('item') } },
      ]);

      await h.stack.navigateByUrl('/item/1');
      await h.stack.navigateByUrl('/item/2');

      expect(log).toEqual(['activate:item', 'resolve:item', 'activate:item', 'resolve:item']);
      expect(h.host.kinds).toEqual(['push', 'push']);
      const [first, second] = h.stack.entries;
      expect(first.state.root).not.toBe(second.state.root);
      expect(first.state.root.firstChild!.snapshot.params['id']).toBe('1');
      expect(second.state.root.firstChild!.snapshot.params['id']).toBe('2');
    });

    it('skips a navigation to the URL the stack already shows', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');

      await expect(h.stack.navigateByUrl('/a')).resolves.toBe(false);

      expect(h.events[h.events.length - 1]).toBeInstanceOf(NavigationSkipped);
      expect(urls()).toEqual(['/a']);
      expect(h.stack.top!.steps.length).toBe(1);
      expect(h.host.kinds).toEqual(['push']);
    });

    it('replaces the top entry for replaceUrl', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      await h.stack.navigateByUrl('/c', { replaceUrl: true });

      expect(urls()).toEqual(['/a', '/c']);
      expect(h.host.kinds).toEqual(['push', 'push', 'replace']);
    });

    it('resets the stack for clearHistory', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      const [a, b] = h.stack.entries;
      await h.stack.navigateByUrl('/c', { clearHistory: true });

      expect(urls()).toEqual(['/c']);
      const reset = h.host.operations[2];
      expect(reset.kind).toBe('reset');
      expect(reset.kind === 'reset' && reset.removed).toEqual([b, a]);
    });

    it('drops an entry created with skipLocationChange on the next forward navigation', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b', { skipLocationChange: true });
      expect(urls()).toEqual(['/a', '/b']);

      await h.stack.navigateByUrl('/c');

      expect(urls()).toEqual(['/a', '/c']);
      expect(h.host.kinds).toEqual(['push', 'push', 'replace']);
    });
  });

  describe('with its outlet', () => {
    it('shows the current entry in an outlet that appears after the first navigation', async () => {
      h = createStackHarness(plain, { attach: false });
      await h.stack.navigateByUrl('/a');
      expect(h.host.kinds).toEqual([]);

      h.stack.attachOutlet(h.host);
      await h.stack.whenSettled();

      expect(h.host.log).toEqual(['create:a']);
      expect(h.host.pages.get(h.stack.top!)).toBe(h.host.current);
      expect(h.host.kinds).toEqual(['push']);
    });

    it('creates the page of an entry that was covered before there was an outlet', async () => {
      h = createStackHarness(plain, { attach: false });
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      h.stack.attachOutlet(h.host);
      await h.stack.whenSettled();
      h.host.log.length = 0;

      await expect(h.stack.back()).resolves.toBe(true);

      expect(h.host.log).toEqual(['destroy:b', 'create:a']);
      expect(h.host.pages.get(h.stack.top!)).toBe(h.host.current);
    });

    it('tells the outlet which entry a page is created for', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      const [a, b] = h.stack.entries;
      expect(h.host.pages.get(a)!.label).toBe('a');
      expect(h.host.pages.get(b)!.label).toBe('b');
    });

    it('destroys a page that failed after it was created and puts the previous one back', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      const a = h.host.current;
      h.host.failNextActivation = 'after-create';

      await expect(h.stack.navigateByUrl('/b')).rejects.toThrow('activation failed');

      expect(h.host.log).toEqual(['create:a', 'detach:a', 'create:b', 'destroy:b', 'attach:a']);
      expect(h.host.current).toBe(a);
      expect(urls()).toEqual(['/a']);
      expect(h.host.kinds).toEqual(['push']);
    });

    it('recreates the page a failed replace had already destroyed', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      h.host.failNextActivation = 'before-create';

      await expect(h.stack.navigateByUrl('/b', { replaceUrl: true })).rejects.toThrow('activation failed');

      expect(urls()).toEqual(['/a']);
      expect(h.stack.router.url).toBe('/a');
      expect(h.host.current!.label).toBe('a');
      expect(h.host.current!.destroyed).toBe(false);
    });

    it('does not pop twice when the user goes back natively while a pop is still queued', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      await h.stack.whenSettled();
      h.host.manual = true;
      await h.stack.navigateByUrl('/c');
      await flush();
      const c = h.stack.top!;

      await expect(h.stack.back()).resolves.toBe(true);
      h.host.native.pop();
      h.stack.nativeRemoved([c]);
      h.host.release();
      await h.stack.whenSettled();

      expect(urls()).toEqual(['/a', '/b']);
      expect(h.host.native).toEqual([...h.stack.entries]);
      expect(h.host.kinds).toEqual(['push', 'push', 'push']);
      expect(h.host.skipped.map((operation) => operation.kind)).toEqual(['pop']);
    });

    it('queues operations again when its outlet goes away, and shows the current page in the next one', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      expect(h.stack.hasOutlet).toBe(true);

      h.stack.detachOutlet(h.host);
      expect(h.stack.hasOutlet).toBe(false);
      await h.stack.navigateByUrl('/b');
      await flush();
      expect(h.host.kinds).toEqual(['push']);

      const next = new FakeHost();
      next.stack = h.stack;
      h.stack.attachOutlet(next);
      await h.stack.whenSettled();

      expect(next.log).toEqual(['create:b']);
      expect(next.kinds).toEqual(['push']);
    });

    it('goes back when the stack is asked through Location', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      h.stack.injector.get(Location).back();
      await flush();

      expect(urls()).toEqual(['/a']);
    });
  });

  describe('keeping pages alive', () => {
    it('detaches the page that is covered and creates the new one', async () => {
      h = createStackHarness(plain);

      await h.stack.navigateByUrl('/a');
      const a = h.host.current;
      await h.stack.navigateByUrl('/b');

      expect(h.host.log).toEqual(['create:a', 'detach:a', 'create:b']);
      expect(a!.destroyed).toBe(false);
      expect(h.host.current!.label).toBe('b');
    });

    it('destroys the page that is left and re-attaches the one underneath when going back', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      const a = h.host.current;
      const aState = h.stack.router.routerState;
      await h.stack.navigateByUrl('/b');
      const b = h.host.current;
      h.host.log.length = 0;
      h.events.length = 0;

      await expect(h.stack.back()).resolves.toBe(true);

      expect(h.host.log).toEqual(['destroy:b', 'attach:a']);
      expect(b!.destroyed).toBe(true);
      expect(h.host.current).toBe(a);
      expect(h.stack.router.url).toBe('/a');
      expect(h.stack.router.routerState).toBe(aState);
      expect(h.host.activatedRoute).toBe(aState.root.firstChild);
      expect(h.eventNames()).toEqual(['NavigationStart', 'NavigationEnd']);
    });

    it('navigates forward again from an entry that was returned to', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      const a = h.host.current;
      await h.stack.navigateByUrl('/b');
      await h.stack.back();
      h.host.log.length = 0;

      await expect(h.stack.navigateByUrl('/c')).resolves.toBe(true);

      expect(urls()).toEqual(['/a', '/c']);
      expect(h.host.log).toEqual(['detach:a', 'create:c']);
      expect(a!.destroyed).toBe(false);
      expect(h.host.kinds).toEqual(['push', 'push', 'pop', 'push']);
    });

    it('destroys the pages a replace or a reset removes', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      const a = h.host.current;
      await h.stack.navigateByUrl('/b');
      const b = h.host.current;

      await h.stack.navigateByUrl('/c', { clearHistory: true });

      expect(a!.destroyed).toBe(true);
      expect(b!.destroyed).toBe(true);
      expect(h.host.current!.label).toBe('c');
    });

    it('follows a native removal: the removed page is destroyed, the one underneath re-attached', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      const a = h.host.current;
      await h.stack.navigateByUrl('/b');
      h.host.log.length = 0;

      h.host.forcedBack();

      expect(h.host.log).toEqual(['destroy:b', 'attach:a']);
      expect(h.host.current).toBe(a);
      expect(h.stack.router.url).toBe('/a');
    });

    it('puts the previous page back when the new one fails to activate', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      const a = h.host.current;
      h.host.failNextActivation = 'before-create';

      await expect(h.stack.navigateByUrl('/b')).rejects.toThrow('activation failed');

      expect(urls()).toEqual(['/a']);
      expect(h.host.kinds).toEqual(['push']);
      expect(h.stack.router.url).toBe('/a');
      expect(h.host.current).toBe(a);
      expect(a!.destroyed).toBe(false);
      expect(h.events[h.events.length - 1]).toBeInstanceOf(NavigationError);
    });
  });

  describe('navigations that stay on the page', () => {
    const nested: Routes = [
      {
        path: 'home',
        component: Shell,
        children: [
          { path: 'one', component: PageA },
          { path: 'two', component: PageB },
        ],
      },
      { path: 'other', component: PageC },
    ];

    it('add a step to the entry without a native operation', async () => {
      h = createStackHarness(nested);
      await h.stack.navigateByUrl('/home/one');
      const home = h.host.current;
      const homeRoute = h.stack.router.routerState.root.firstChild;

      await expect(h.stack.navigateByUrl('/home/two')).resolves.toBe(true);

      expect(h.stack.entries.length).toBe(1);
      expect(h.stack.top!.steps.length).toBe(2);
      expect(h.stack.url).toBe('/home/two');
      expect(h.host.kinds).toEqual(['push']);
      expect(h.host.current).toBe(home);
      expect(h.stack.router.routerState.root.firstChild).toBe(homeRoute);
    });

    it('are undone one at a time by back()', async () => {
      h = createStackHarness(nested);
      await h.stack.navigateByUrl('/home/one');
      await h.stack.navigateByUrl('/home/two');

      expect(h.stack.canGoBack()).toBe(true);
      await expect(h.stack.back()).resolves.toBe(true);

      expect(h.stack.url).toBe('/home/one');
      expect(h.stack.top!.steps.length).toBe(1);
      expect(h.stack.canGoBack()).toBe(false);
      expect(h.host.kinds).toEqual(['push']);
    });

    it('do not add a step for a reload of the URL already shown', async () => {
      h = createStackHarness(nested);
      await h.stack.navigateByUrl('/other');
      await h.stack.navigateByUrl('/home/one');

      await expect(h.stack.navigateByUrl('/home/one', { onSameUrlNavigation: 'reload' })).resolves.toBe(true);
      expect(h.stack.top!.steps.length).toBe(1);

      await expect(h.stack.back()).resolves.toBe(true);
      expect(urls()).toEqual(['/other']);
    });

    it('become a new page when the navigation clears the history', async () => {
      h = createStackHarness(nested);
      await h.stack.navigateByUrl('/other');
      await h.stack.navigateByUrl('/home/one');
      const home = h.host.current;

      await expect(h.stack.navigateByUrl('/home/two', { clearHistory: true })).resolves.toBe(true);

      expect(urls()).toEqual(['/home/two']);
      expect(h.host.kinds).toEqual(['push', 'push', 'reset']);
      expect(home!.destroyed).toBe(true);
      expect(h.host.current).not.toBe(home);
    });

    it('are removed together with the page', async () => {
      h = createStackHarness(nested);
      await h.stack.navigateByUrl('/other');
      await h.stack.navigateByUrl('/home/one');
      await h.stack.navigateByUrl('/home/two');

      await expect(h.stack.backToPreviousPage()).resolves.toBe(true);

      expect(urls()).toEqual(['/other']);
      expect(h.stack.url).toBe('/other');
      expect(h.host.current!.label).toBe('other');
    });
  });

  describe('next to other routers', () => {
    it('leaves a stock router at the root of the application working', async () => {
      h = createStackHarness(plain, { providers: [{ provide: ROUTES, multi: true, useValue: plain }] });
      const rootRouter = h.injector.get(Router);
      expect(rootRouter).not.toBe(h.stack.router);

      await expect(rootRouter.navigateByUrl('/a')).resolves.toBe(true);
      await expect(h.stack.navigateByUrl('/b')).resolves.toBe(true);
      await expect(rootRouter.navigateByUrl('/c')).resolves.toBe(true);

      expect(rootRouter.url).toBe('/c');
      expect(h.stack.url).toBe('/b');
    });

    it('destroys every page it holds when it is disposed', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      const a = h.host.current;
      await h.stack.navigateByUrl('/b');
      const b = h.host.current;

      h.manager.destroyStack(h.stack);

      expect(a!.destroyed).toBe(true);
      expect(b!.destroyed).toBe(true);
    });
  });

  describe('going back', () => {
    it('runs nothing for the entry that is returned to', async () => {
      h = createStackHarness([
        { path: 'a', component: PageA, canActivate: [activates('a')], resolve: { value: resolves('a') } },
        { path: 'b', component: PageB },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      const destination = h.stack.entries[0];
      log = [];
      h.events.length = 0;

      await expect(h.stack.back()).resolves.toBe(true);

      expect(log).toEqual([]);
      expect(urls()).toEqual(['/a']);
      expect(h.stack.top).toBe(destination);
      expect(h.host.kinds).toEqual(['push', 'push', 'pop']);
      expect(h.eventNames()).toEqual(['NavigationStart', 'NavigationEnd']);
      const start = h.events[0] as NavigationStart;
      expect(start.navigationTrigger).toBe('popstate');
      expect(start.restoredState).toEqual({ navigationId: destination.current.navigationId });
      const end = h.events[1] as NavigationEnd;
      expect(end.id).toBe(start.id);
      expect(end.id).toBeGreaterThan(h.stack.entries[0].current.navigationId);
    });

    it('is reflected by isActive, which link directives rely on', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      expect(h.stack.router.isActive('/b', true)).toBe(true);

      await h.stack.back();
      expect(h.stack.router.isActive('/a', true)).toBe(true);
      expect(h.stack.router.isActive('/b', true)).toBe(false);

      await h.stack.navigateByUrl('/c');
      expect(h.stack.router.isActive('/c', true)).toBe(true);
      expect(h.stack.router.isActive('/a', true)).toBe(false);
    });

    it('does nothing on a stack with a single entry', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');

      await expect(h.stack.back()).resolves.toBe(false);
      expect(urls()).toEqual(['/a']);
    });

    it('waits for an asynchronous canDeactivate guard', async () => {
      let allow = false;
      const guard: CanDeactivateFn<unknown> = () => Promise.resolve(allow);
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [guard] },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      await expect(h.stack.back()).resolves.toBe(false);
      expect(urls()).toEqual(['/a', '/b']);
      expect(h.stack.url).toBe('/b');
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.GuardRejected);

      allow = true;
      await expect(h.stack.back()).resolves.toBe(true);
      expect(urls()).toEqual(['/a']);
    });

    it.each([
      ['a class guard', RefusingGuard],
      ['a guard that answers with an observable', () => of(false)],
    ])('honours %s', async (_name, guard) => {
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [guard] },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      await expect(h.stack.back()).resolves.toBe(false);
      expect(h.host.userBack()).toBe(false);
      expect(urls()).toEqual(['/a', '/b']);
    });

    it('follows a redirect returned by a canDeactivate guard', async () => {
      // Redirecting unconditionally would redirect the redirect itself, forever, as it does on the web.
      const elsewhere: CanDeactivateFn<unknown> = (_component, _route, _current, next) =>
        next.url === '/c' ? true : inject(UrlSerializer).parse('/c');
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [elsewhere] },
        { path: 'c', component: PageC },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      await expect(h.stack.back()).resolves.toBe(true);

      expect(urls()).toEqual(['/a', '/b', '/c']);
      expect(
        h.events.some(
          (event) => event instanceof NavigationCancel && event.code === NavigationCancellationCode.Redirect,
        ),
      ).toBe(true);
    });

    it('passes the component of the page to its canDeactivate guard', async () => {
      const guard = jest.fn(() => true);
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [guard] },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      const component = h.host.component;

      await h.stack.back();

      expect(guard).toHaveBeenCalledTimes(1);
      expect((guard.mock.calls[0] as unknown[])[0]).toBe(component);
    });
  });

  describe('canDeactivate on a forward navigation', () => {
    it('prevents the navigation', async () => {
      h = createStackHarness([
        { path: 'a', component: PageA, canDeactivate: [() => false] },
        { path: 'b', component: PageB },
      ]);
      await h.stack.navigateByUrl('/a');

      await expect(h.stack.navigateByUrl('/b')).resolves.toBe(false);

      expect(urls()).toEqual(['/a']);
      expect(h.host.kinds).toEqual(['push']);
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.GuardRejected);
    });

    it('does not ask a route the destination shares with the entry being left', async () => {
      const guard = jest.fn(() => false);
      h = createStackHarness([
        {
          path: 'list',
          canDeactivate: [guard],
          children: [
            { path: '', component: PageA },
            { path: ':id', component: PageB },
          ],
        },
      ]);
      await h.stack.navigateByUrl('/list');

      await expect(h.stack.navigateByUrl('/list/5')).resolves.toBe(true);
      expect(guard).not.toHaveBeenCalled();
      expect(urls()).toEqual(['/list', '/list/5']);
    });
  });

  describe('native back', () => {
    it('follows a removal that already happened, synchronously and without running anything', async () => {
      h = createStackHarness([
        { path: 'a', component: PageA, canActivate: [activates('a')], resolve: { value: resolves('a') } },
        { path: 'b', component: PageB },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      log = [];
      h.events.length = 0;

      h.host.forcedBack();

      expect(urls()).toEqual(['/a']);
      expect(h.stack.url).toBe('/a');
      expect(log).toEqual([]);
      expect(h.eventNames()).toEqual(['NavigationStart', 'NavigationEnd']);
      expect((h.events[0] as NavigationStart).navigationTrigger).toBe('popstate');
      expect(h.host.kinds).toEqual(['push', 'push']);
    });

    it('is refused at its start by a synchronous canDeactivate guard', async () => {
      let allow = false;
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [() => allow] },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      expect(h.host.userBack()).toBe(false);
      expect(urls()).toEqual(['/a', '/b']);

      allow = true;
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(h.host.userBack()).toBe(true);
      expect(urls()).toEqual(['/a']);
      expect(warn).not.toHaveBeenCalled();
    });

    it('ignores a canDeactivate guard that does not answer synchronously, with a warning', async () => {
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [() => Promise.resolve(false)] },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      expect(h.host.userBack()).toBe(true);

      expect(urls()).toEqual(['/a']);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('warns when a guarded entry is removed without having been asked', async () => {
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [() => false] },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      h.host.forcedBack();

      expect(urls()).toEqual(['/a']);
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });

  describe('pending navigations', () => {
    const slow: Routes = [...plain, { path: 'slow', component: PageC, resolve: { value: () => never } }];

    it('are aborted when the entry they started from is removed natively', async () => {
      h = createStackHarness(slow);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      const pending = h.stack.navigateByUrl('/slow');
      await flush();
      h.host.forcedBack();

      await expect(pending).resolves.toBe(false);
      expect(urls()).toEqual(['/a']);
      expect(h.stack.url).toBe('/a');
      expect(h.host.kinds).toEqual(['push', 'push']);
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.Aborted);
    });

    it('are superseded by a newer navigation on the same stack', async () => {
      h = createStackHarness(slow);
      await h.stack.navigateByUrl('/a');
      h.events.length = 0;

      const first = h.stack.navigateByUrl('/slow');
      await flush();
      const second = h.stack.navigateByUrl('/b');

      await expect(first).resolves.toBe(false);
      await expect(second).resolves.toBe(true);
      expect(urls()).toEqual(['/a', '/b']);
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.SupersededByNewNavigation);
    });

    it('are aborted by back()', async () => {
      h = createStackHarness(slow);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      const pending = h.stack.navigateByUrl('/slow');
      await flush();
      await expect(h.stack.back()).resolves.toBe(true);

      await expect(pending).resolves.toBe(false);
      expect(urls()).toEqual(['/a']);
    });

    it('do not hold back navigations of another stack', async () => {
      h = createStackHarness(slow);
      const other = h.manager.createStack({ routes: plain });
      await h.stack.navigateByUrl('/a');

      const pending = h.stack.navigateByUrl('/slow');
      await flush();
      await expect(other.navigateByUrl('/b')).resolves.toBe(true);

      expect(other.url).toBe('/b');
      expect(h.stack.url).toBe('/a');
      expect(h.stack.router.currentNavigation()).not.toBeNull();
      h.manager.destroyStack(other);
      void pending;
    });

    it('commit without waiting for native, and native operations run one at a time', async () => {
      h = createStackHarness(plain);
      h.host.manual = true;

      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      await flush();

      expect(urls()).toEqual(['/a', '/b']);
      expect(h.host.kinds).toEqual(['push']);

      h.host.release();
      await flush();
      expect(h.host.kinds).toEqual(['push', 'push']);

      h.host.release();
      await h.stack.whenSettled();
    });
  });

  describe('the navigation context guards can inject', () => {
    const seen: Array<GuardNavigation | null> = [];
    const recording: CanDeactivateFn<unknown> = () => {
      seen.push(inject(NavigationContext).current);
      return true;
    };
    const asked = () =>
      seen.map((navigation) => navigation && { trigger: navigation.trigger, synchronous: navigation.synchronous });

    beforeEach(() => (seen.length = 0));

    it('tells forward navigations, router backs and native backs apart', async () => {
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [recording] },
        { path: 'c', component: PageC },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      await h.stack.navigateByUrl('/c');
      await h.stack.back();
      await h.stack.back();
      await h.stack.navigateByUrl('/b');
      h.host.userBack();

      expect(asked()).toEqual([
        { trigger: 'forward', synchronous: false },
        { trigger: 'back', synchronous: false },
        { trigger: 'native-back', synchronous: true },
      ]);
      expect(seen.every((navigation) => navigation?.stack === h.stack)).toBe(true);
      expect(h.stack.context.current).toBeNull();
    });

    it('reports undoing a step that stayed on the page as a back', async () => {
      h = createStackHarness([
        {
          path: 'home',
          component: Shell,
          children: [
            { path: 'one', component: PageA, canDeactivate: [recording] },
            { path: 'two', component: PageB, canDeactivate: [recording] },
          ],
        },
      ]);
      await h.stack.navigateByUrl('/home/one');
      await h.stack.navigateByUrl('/home/two');

      await h.stack.back();

      expect(asked()).toEqual([
        { trigger: 'forward', synchronous: false },
        { trigger: 'back', synchronous: false },
      ]);
    });
  });

  describe('rejections', () => {
    const toLogin: CanActivateFn = () => inject(UrlSerializer).parse('/login');

    it('follow a redirect returned by a guard', async () => {
      h = createStackHarness([
        { path: 'private', component: PageA, canActivate: [toLogin] },
        { path: 'login', component: PageB },
      ]);

      await expect(h.stack.navigateByUrl('/private')).resolves.toBe(true);

      expect(urls()).toEqual(['/login']);
      expect(h.host.kinds).toEqual(['push']);
    });

    it('let a guard navigate somewhere else itself', async () => {
      let redirected: Promise<boolean> | undefined;
      h = createStackHarness([
        {
          path: 'private',
          component: PageA,
          canActivate: [
            () => {
              redirected = h.stack.navigateByUrl('/login');
              return false;
            },
          ],
        },
        { path: 'login', component: PageB },
      ]);

      await expect(h.stack.navigateByUrl('/private')).resolves.toBe(false);
      await expect(redirected).resolves.toBe(true);
      expect(urls()).toEqual(['/login']);
    });

    it('cancel the first navigation of a stack that may stay empty', async () => {
      h = createStackHarness([{ path: 'private', component: PageA, canActivate: [() => false] }]);

      await expect(h.stack.navigateByUrl('/private')).resolves.toBe(false);

      expect(urls()).toEqual([]);
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.GuardRejected);
    });

    it('report the first navigation of a stack that cannot be empty as an error', async () => {
      h = createStackHarness([{ path: 'private', component: PageA, canActivate: [() => false] }], { required: true });
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(h.stack.router.navigateByUrl('/private')).resolves.toBe(false);
      await flush();

      expect(urls()).toEqual([]);
      expect(h.eventNames().slice(-2)).toEqual(['NavigationCancel', 'NavigationError']);
      expect(error).toHaveBeenCalledTimes(1);
    });
  });
});
