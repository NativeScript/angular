import { inject } from '@angular/core';
import {
  ActivatedRoute,
  CanActivateFn,
  CanDeactivateFn,
  NavigationCancel,
  NavigationCancellationCode,
  NavigationError,
  NavigationSkipped,
  NavigationStart,
  ResolveFn,
  Routes,
  UrlSerializer,
} from '@angular/router';
import { createStackHarness, StackHarness } from '../testing/harness';

class PageA {}
class PageB {}
class PageC {}
class Shell {}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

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
    it('pushes the first entry through the upstream phases', async () => {
      h = createStackHarness([
        { path: 'a', component: PageA, canActivate: [activates('a')], resolve: { value: resolves('a') } },
      ]);

      await expect(h.stack.navigateByUrl('/a')).resolves.toBe(true);

      expect(urls()).toEqual(['/a']);
      expect(h.presenter.kinds).toEqual(['push']);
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

    it.todo('exposes a resolved title through snapshot.title (blocked: upstream does not export RouteTitleKey)');

    it('builds the entry state from the classes application code injects', async () => {
      h = createStackHarness([{ path: 'a', component: PageA, resolve: { value: resolves('a') } }]);
      await h.stack.navigateByUrl('/a');

      const route = h.stack.top!.state.root.firstChild!;
      expect(route).toBeInstanceOf(ActivatedRoute);
      expect(route.snapshot.data['value']).toBe('a');
      expect(route.component).toBe(PageA);
    });

    it('runs guards and resolvers again for a route the stack already shows', async () => {
      h = createStackHarness([
        { path: 'item/:id', component: PageA, canActivate: [activates('item')], resolve: { value: resolves('item') } },
      ]);

      await h.stack.navigateByUrl('/item/1');
      await h.stack.navigateByUrl('/item/2');

      expect(log).toEqual(['activate:item', 'resolve:item', 'activate:item', 'resolve:item']);
      const [first, second] = h.stack.entries;
      expect(first.state.root.firstChild).not.toBe(second.state.root.firstChild);
      expect(first.state.root.firstChild!.snapshot.params['id']).toBe('1');
      expect(second.state.root.firstChild!.snapshot.params['id']).toBe('2');
    });

    it('skips a navigation to the URL the stack already shows unless asked to reload', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');

      await expect(h.stack.navigateByUrl('/a')).resolves.toBe(false);
      expect(h.events[h.events.length - 1]).toBeInstanceOf(NavigationSkipped);
      expect(urls()).toEqual(['/a']);

      await expect(h.stack.navigateByUrl('/a', { onSameUrlNavigation: 'reload' })).resolves.toBe(true);
      expect(urls()).toEqual(['/a', '/a']);
    });

    it('replaces the top entry for replaceUrl', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      await h.stack.navigateByUrl('/c', { replaceUrl: true });

      expect(urls()).toEqual(['/a', '/c']);
      expect(h.presenter.kinds).toEqual(['push', 'push', 'replace']);
    });

    it('resets the stack for clearHistory', async () => {
      h = createStackHarness(plain);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      const [a, b] = h.stack.entries;
      await h.stack.navigateByUrl('/c', { clearHistory: true });

      expect(urls()).toEqual(['/c']);
      const reset = h.presenter.operations[2];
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
      expect(h.presenter.kinds).toEqual(['push', 'push', 'replace']);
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
      expect(h.presenter.kinds).toEqual(['push', 'push', 'pop']);
      expect(h.eventNames()).toEqual(['NavigationStart', 'NavigationEnd']);
      const start = h.events[0] as NavigationStart;
      expect(start.navigationTrigger).toBe('popstate');
      expect(start.restoredState).toEqual({ navigationId: destination.navigationId });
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
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.GuardRejected);

      allow = true;
      await expect(h.stack.back()).resolves.toBe(true);
      expect(urls()).toEqual(['/a']);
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
      expect(h.presenter.kinds).toEqual(['push']);
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.GuardRejected);
    });

    it('does not ask a route the destination shares with the entry being left', async () => {
      const guard = jest.fn(() => false);
      h = createStackHarness([
        {
          path: 'list',
          component: Shell,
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

      h.presenter.forcedBack(h.stack);

      expect(urls()).toEqual(['/a']);
      expect(log).toEqual([]);
      expect(h.eventNames()).toEqual(['NavigationStart', 'NavigationEnd']);
      expect((h.events[0] as NavigationStart).navigationTrigger).toBe('popstate');
      expect(h.presenter.kinds).toEqual(['push', 'push']);
    });

    it('is refused at its start by a synchronous canDeactivate guard', async () => {
      let allow = false;
      h = createStackHarness([
        { path: 'a', component: PageA },
        { path: 'b', component: PageB, canDeactivate: [() => allow] },
      ]);
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      expect(h.presenter.userBack(h.stack)).toBe(false);
      expect(urls()).toEqual(['/a', '/b']);

      allow = true;
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(h.presenter.userBack(h.stack)).toBe(true);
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

      expect(h.presenter.userBack(h.stack)).toBe(true);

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

      h.presenter.forcedBack(h.stack);

      expect(urls()).toEqual(['/a']);
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });

  describe('pending navigations', () => {
    function slowRoutes(gate: Promise<string>): Routes {
      return [...plain, { path: 'slow', component: PageC, resolve: { value: () => gate } }];
    }

    it('are cancelled when the entry they started from is removed natively', async () => {
      const gate = deferred<string>();
      h = createStackHarness(slowRoutes(gate.promise));
      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');

      const pending = h.stack.navigateByUrl('/slow');
      await flush();
      h.presenter.forcedBack(h.stack);

      await expect(pending).resolves.toBe(false);
      expect(urls()).toEqual(['/a']);
      expect(h.presenter.kinds).toEqual(['push', 'push']);
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.SupersededByNewNavigation);
    });

    it('are superseded by a newer navigation on the same stack', async () => {
      const gate = deferred<string>();
      h = createStackHarness(slowRoutes(gate.promise));
      await h.stack.navigateByUrl('/a');
      h.events.length = 0;

      const first = h.stack.navigateByUrl('/slow');
      await flush();
      const second = h.stack.navigateByUrl('/b');

      await expect(first).resolves.toBe(false);
      await expect(second).resolves.toBe(true);
      expect(urls()).toEqual(['/a', '/b']);
      const names = h.eventNames();
      expect(names.indexOf('NavigationCancel')).toBeLessThan(names.lastIndexOf('NavigationStart'));
    });

    it('commit without waiting for native, and native operations run one at a time', async () => {
      h = createStackHarness(plain);
      h.presenter.manual = true;

      await h.stack.navigateByUrl('/a');
      await h.stack.navigateByUrl('/b');
      await flush();

      expect(urls()).toEqual(['/a', '/b']);
      expect(h.presenter.kinds).toEqual(['push']);

      h.presenter.release();
      await flush();
      expect(h.presenter.kinds).toEqual(['push', 'push']);

      h.presenter.release();
      await h.stack.whenSettled();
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
      expect(lastCancel()?.code).toBe(NavigationCancellationCode.Redirect);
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

    it('fail the first navigation of a stack that cannot be empty', async () => {
      h = createStackHarness([{ path: 'private', component: PageA, canActivate: [() => false] }], { required: true });

      await expect(h.stack.navigateByUrl('/private')).rejects.toThrow(/cannot be empty/);

      expect(urls()).toEqual([]);
      expect(h.events[h.events.length - 1]).toBeInstanceOf(NavigationError);
    });
  });
});
