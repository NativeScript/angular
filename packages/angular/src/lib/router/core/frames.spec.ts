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
        { path: 'b/:id', component: PageB, canDeactivate: [leaveB] },
      ],
    },
    { path: 'other', component: Other },
  ];

  const serialize = (entry: StackEntry) => h.manager.urlSerializer.serialize(entry.url);
  const urls = (entries: readonly StackEntry[]) => entries.map(serialize);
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
      if (eager && serialize(entry).startsWith('/shell')) {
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
    expect(h.stack.url).toBe('/shell/b/2');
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
    expect(h.stack.url).toBe('/shell/a');
    expect(h.stack.canGoBack()).toBe(false);
  });

  it('asks the canDeactivate guards of the page a frame leaves on a router back', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    refuse = true;

    await expect(h.stack.back()).resolves.toBe(false);

    expect(urls(h.stack.entries[0].children)).toEqual(['/shell/a', '/shell/b/1']);
    expect(h.stack.url).toBe('/shell/b/1');
  });

  it('follows a native back in a frame synchronously', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await flush();
    const [shell] = h.stack.entries;
    const frame = frameOf(shell);

    expect(frame.userBack()).toBe(true);

    expect(urls(shell.children)).toEqual(['/shell/a']);
    expect(h.stack.url).toBe('/shell/a');
    expect(frame.current?.label).toBe('a');
  });

  it('lets a synchronous canDeactivate refuse a native back in a frame', async () => {
    await h.stack.navigateByUrl('/shell/a');
    await h.stack.navigateByUrl('/shell/b/1');
    await flush();
    refuse = true;

    expect(frameOf(h.stack.entries[0]).userBack()).toBe(false);
    expect(h.stack.url).toBe('/shell/b/1');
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
    expect(h.stack.url).toBe('/shell/b/1');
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
    expect(h.stack.url).toBe('/shell/a');
  });
});
