import { CanDeactivateFn, Routes } from '@angular/router';
import { FakeHost } from '../testing/fake-host';
import { createStackHarness, StackHarness } from '../testing/harness';
import { StackEntry } from './model';

class Shell {}
class PageA {}
class PageB {}
class Other {}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

describe('frames inside pages', () => {
  let h: StackHarness;
  /** The frame each page of the stack's own frame shows inside it, when its template has one. */
  let frames: Map<StackEntry, FakeHost>;
  /** When false, pages create their frame only once asked to with {@link attachLate}. */
  let eager: boolean;
  let refuse: boolean;

  const leaveB: CanDeactivateFn<unknown> = () => !refuse;
  const routes: Routes = [
    {
      path: 'shell',
      component: Shell,
      children: [
        { path: '', pathMatch: 'full', redirectTo: 'a' },
        { path: 'a', component: PageA },
        {
          path: 'b/:id',
          component: PageB,
          canDeactivate: [leaveB],
          children: [
            { path: 'x', outlet: 'tabs', component: PageA },
            { path: 'y', outlet: 'tabs', component: PageA },
          ],
        },
      ],
    },
    {
      path: 'bare',
      component: Shell,
      children: [{ path: 'c', component: PageA }],
    },
    { path: 'other', component: Other },
  ];

  const serialize = (entry: StackEntry) => h.manager.urlSerializer.serialize(entry.url);
  const urls = (entries: readonly StackEntry[]) => entries.map(serialize);
  /** The URL of the stack without the stacks its pages show. */
  const own = () => serialize(h.stack.chain[h.stack.chain.length - 1]);
  const frameOf = (entry: StackEntry | undefined) => {
    const frame = entry && frames.get(entry);
    if (!frame) {
      throw new Error('That page shows no frame');
    }
    return frame;
  };
  const attachLate = (entry: StackEntry) => {
    const frame = new FakeHost();
    frame.stack = h.stack;
    frame.created = (page) => {
      if (serialize(page).startsWith('/shell/b/')) {
        const tabs = h.manager.createStack({ routes: h.manager.routesFor('tabs', page)!, name: 'tabs', host: page });
        const outlet = new FakeHost();
        outlet.stack = tabs;
        tabs.attachOutlet(outlet);
        void tabs.start('x');
      }
    };
    frames.set(entry, frame);
    h.stack.attachChildFrame(entry, frame);
    return frame;
  };

  beforeEach(() => {
    frames = new Map();
    eager = true;
    refuse = false;
    h = createStackHarness(routes);
    h.host.created = (entry) => {
      if (eager && /^\/(shell|bare)/.test(serialize(entry))) {
        attachLate(entry);
      }
    };
  });

  afterEach(() => h.destroy());

  it("shows the page below a page in the frame inside it, as that frame's first page", async () => {
    await h.stack.navigateByUrl('/shell/a');
    await flush();

    const [shell] = h.stack.entries;
    const frame = frameOf(shell);
    expect(h.host.kinds).toEqual(['push']);
    expect(frame.kinds).toEqual(['push']);
    expect(urls(shell.children)).toEqual(['/shell/a']);
    expect(frame.log).toEqual(['create:a']);
  });

  it('pushes in the frame whose page changes, and only there', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await h.stack.navigateByUrl('/shell/b/2');
    await flush();

    const [shell] = h.stack.entries;
    const frame = frameOf(shell);
    expect(h.stack.entries.length).toBe(1);
    expect(h.host.kinds).toEqual(['push']);
    expect(urls(shell.children)).toEqual(['/shell/a', '/shell/b/1', '/shell/b/2']);
    expect(frame.kinds).toEqual(['push', 'push', 'push']);
    expect(frame.log).toEqual(['create:a', 'detach:a', 'create:b/1', 'detach:b/1', 'create:b/2']);
    expect(own()).toBe('/shell/b/2');
  });

  it('goes back in the innermost frame that can, without running anything for the page returned to', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await flush();
    const [shell] = h.stack.entries;
    const frame = frameOf(shell);

    await expect(h.stack.back()).resolves.toBe(true);
    await flush();

    expect(urls(shell.children)).toEqual(['/shell/a']);
    expect(frame.kinds).toEqual(['push', 'push', 'pop']);
    expect(frame.log.slice(-2)).toEqual(['destroy:b/1', 'attach:a']);
    expect(own()).toBe('/shell/a');
    expect(h.stack.canGoBack()).toBe(false);
  });

  it('asks the canDeactivate guards of the page a frame leaves on a router back', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    refuse = true;

    await expect(h.stack.back()).resolves.toBe(false);

    expect(urls(h.stack.entries[0].children)).toEqual(['/shell/a', '/shell/b/1']);
    expect(own()).toBe('/shell/b/1');
  });

  it('follows a native back in a frame synchronously', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await flush();
    const [shell] = h.stack.entries;
    const frame = frameOf(shell);

    expect(frame.userBack()).toBe(true);

    expect(urls(shell.children)).toEqual(['/shell/a']);
    expect(own()).toBe('/shell/a');
    expect(frame.current?.label).toBe('a');
  });

  it('lets a synchronous canDeactivate refuse a native back in a frame', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await flush();
    refuse = true;

    expect(frameOf(h.stack.entries[0]).userBack()).toBe(false);
    expect(own()).toBe('/shell/b/1');
  });

  it("pushes a new page in the stack's own frame, which takes the frame and its pages with it when it goes", async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await h.stack.navigateByUrl('/other');
    await flush();
    const [shell] = h.stack.entries;

    expect(h.host.kinds).toEqual(['push', 'push']);
    expect(urls(h.stack.entries)).toEqual(['/shell/b/1', '/other']);

    await h.stack.back();
    await flush();
    expect(own()).toBe('/shell/b/1');
    expect(frameOf(shell).current?.label).toBe('b/1');

    await h.stack.navigateByUrl('/other', { clearHistory: true });
    await flush();
    expect(urls(h.stack.entries)).toEqual(['/other']);
    expect(shell.children).toEqual([]);
  });

  it("navigates from a page inside a frame to a page of the stack's own frame with an absolute URL", async () => {
    await h.stack.navigateByUrl('/shell/b/1');
    await h.stack.router.navigateByUrl('/other');
    await flush();

    expect(urls(h.stack.entries)).toEqual(['/shell/b/1', '/other']);
  });

  it('clears the history of the frame a navigation lands in with clearHistory', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await h.stack.navigateByUrl('/shell/b/2', { clearHistory: true });
    await flush();

    const [shell] = h.stack.entries;
    expect(h.stack.entries.length).toBe(1);
    expect(urls(shell.children)).toEqual(['/shell/b/2']);
    expect(frameOf(shell).kinds).toEqual(['push', 'push', 'reset']);
  });

  it('takes the page already shown below a page as the first page of a frame that appears later', async () => {
    eager = false;
    await h.stack.navigateByUrl('/shell/a');
    const [shell] = h.stack.entries;
    expect(shell.children).toEqual([]);

    const frame = attachLate(shell);
    await h.stack.navigateByUrl('/shell/b/1');
    await flush();

    expect(urls(shell.children)).toEqual(['/shell/a', '/shell/b/1']);
    expect(frame.kinds).toEqual(['push', 'push']);
  });

  it('keeps changes below a page that shows no frame as steps of that page', async () => {
    eager = false;
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');

    const [shell] = h.stack.entries;
    expect(h.stack.entries.length).toBe(1);
    expect(shell.steps.length).toBe(2);
    await expect(h.stack.back()).resolves.toBe(true);
    expect(own()).toBe('/shell/a');
  });

  it("puts the snapshots of the routes a frame's pages share back when a page is returned to", async () => {
    await h.stack.navigateByUrl('/shell/a?x=1');
    await h.stack.navigateByUrl('/shell/b/1?x=2');
    const shellRoute = h.host.activatedRoute!;
    const seen: unknown[] = [];
    shellRoute.queryParams.subscribe((params) => seen.push(params['x']));

    await h.stack.back();

    expect(shellRoute.snapshot).toBe(h.stack.router.routerState.snapshot.root.firstChild);
    expect(shellRoute.snapshot.queryParams).toEqual({ x: '1' });
    expect(shellRoute.firstChild?.snapshot.url.map(String)).toEqual(['a']);
    expect(seen).toEqual(['2', '1']);
  });

  it('replaces the page that shows a frame when a navigation leaves that frame without a page', async () => {
    await h.stack.navigateByUrl('/bare/c');
    await h.stack.navigateByUrl('/bare');
    await flush();

    expect(urls(h.stack.entries)).toEqual(['/bare/c', '/bare']);
    expect(h.stack.entries[1].children).toEqual([]);
  });

  it('starts a frame that is created again from the page it showed last', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await flush();
    const [shell] = h.stack.entries;
    h.stack.detachChildFrame(frameOf(shell));

    const frame = attachLate(shell);
    await flush();

    expect(urls(shell.children)).toEqual(['/shell/b/1']);
    expect(frame.kinds).toEqual(['push']);
    expect(frame.current?.label).toBe('b/1');
  });

  it('shows the page a frame had again when activating a new page in it fails', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await flush();
    const [shell] = h.stack.entries;
    const frame = frameOf(shell);
    frame.failNextActivation = 'after-create';

    await expect(h.stack.navigateByUrl('/shell/b/1')).rejects.toThrow('activation failed');
    await flush();

    expect(urls(shell.children)).toEqual(['/shell/a']);
    expect(frame.kinds).toEqual(['push']);
    expect(frame.current?.label).toBe('a');
    expect(own()).toBe('/shell/a');
  });

  it('hands the stacks a page inside a frame declares the parts of a URL that name them', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.router.navigateByUrl('/shell/b/1/(tabs:y)');
    await flush();

    const page = h.stack.entries[0].children[1];
    const [tabs] = page.embedded;
    expect(urls(tabs.entries)).toEqual(['/y']);
    expect(h.stack.router.url).toBe('/shell/b/1/(tabs~' + tabs.id + ':y)');

    await h.stack.router.navigateByUrl('/shell/b/1/(tabs:x)');
    expect(urls(tabs.entries)).toEqual(['/y', '/x']);
    expect(urls(h.stack.entries[0].children)).toEqual(['/shell/a', '/shell/b/1']);
  });

  it('refuses a second frame in the same page', async () => {
    await h.stack.navigateByUrl('/shell/a');
    const other = new FakeHost();
    other.stack = h.stack;

    expect(() => h.stack.attachChildFrame(h.stack.entries[0], other)).toThrow(/already shows a frame/);
  });

  it('can go back to a previous page while any frame has one', async () => {
    await h.stack.navigateByUrl('/shell/a');
    expect(h.stack.canGoBackToPreviousPage()).toBe(false);
    await h.stack.navigateByUrl('/shell/b/1');
    expect(h.stack.canGoBackToPreviousPage()).toBe(true);
  });

  it('makes a stack declared by a page inside a frame the active one', async () => {
    await h.stack.router.navigateByUrl('/shell/b/1/(tabs:y)');
    await flush();
    const [tabs] = h.stack.entries[0].children[0].embedded;

    expect(h.manager.active).toBe(tabs);
  });

  it('finds the stack of a route of a covered page inside a frame', async () => {
    await h.stack.navigateByUrl('/shell/a');
    const route = frameOf(h.stack.entries[0]).activatedRoute!;
    await h.stack.navigateByUrl('/shell/b/1');
    await h.stack.navigateByUrl('/other');

    expect(h.stack.allEntries.length).toBe(4);
    expect(h.manager.stackForRoute(route)).toBe(h.stack);
  });

  describe('the target of a platform back', () => {
    it('is the frame inside the page after returning to that page, not the frame that went back', async () => {
      await h.stack.navigateByUrl('/other');
      await h.stack.navigateByUrl('/shell/a');
      await h.stack.navigateByUrl('/shell/b/1');
      await h.stack.navigateByUrl('/other');
      await h.stack.back();
      await flush();

      const shell = h.stack.entries[1];
      expect(h.manager.nativeBackTarget()).toEqual({ stack: h.stack, presenter: frameOf(shell) });
    });

    it("is the stack's own frame once the frame inside the page is at its first page", async () => {
      await h.stack.navigateByUrl('/other');
      await h.stack.navigateByUrl('/shell/a');
      await flush();

      expect(h.manager.nativeBackTarget()).toEqual({ stack: h.stack, presenter: h.host });
    });

    it('goes out to the stack hosting the active one when that one cannot go back', async () => {
      await h.stack.navigateByUrl('/shell/a');
      await h.stack.router.navigateByUrl('/shell/b/1/(tabs:y)');
      await flush();
      const [tabs] = h.stack.entries[0].children[1].embedded;
      expect(h.manager.active).toBe(tabs);

      expect(h.manager.nativeBackTarget()).toEqual({ stack: h.stack, presenter: frameOf(h.stack.entries[0]) });

      await tabs.navigateByUrl('x');
      expect(h.manager.nativeBackTarget()?.stack).toBe(tabs);
    });

    it('is nothing when no frame can go back', async () => {
      await h.stack.navigateByUrl('/shell/a');
      await flush();

      expect(h.manager.nativeBackTarget()).toBeNull();
    });
  });
});
