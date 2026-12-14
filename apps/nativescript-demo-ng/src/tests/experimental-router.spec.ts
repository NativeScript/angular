import { Component, Directive, ElementRef, inject, NO_ERRORS_SCHEMA, OnDestroy, ViewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CanActivateFn, ResolveFn, Router, Routes } from '@angular/router';
import {
  NativeScriptCommonModule,
  NativeScriptModule,
  NavigationManager,
  NavigationStack,
  PageStackOutlet,
  provideExperimentalNativeScriptRouter,
  StackEntry,
  StackNavigationExtras,
} from '@nativescript/angular';
import { Frame, Page } from '@nativescript/core';
import { waitUntil } from './test-utils.spec';

const log: string[] = [];
const created: TrackedPage[] = [];

@Directive()
abstract class TrackedPage implements OnDestroy {
  readonly page = inject(Page);
  readonly entry = inject(StackEntry);
  destroyed = false;

  constructor() {
    created.push(this);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}

@Component({
  template: `<Label text="first"></Label>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
class FirstPage extends TrackedPage {}

@Component({
  template: `<Label text="second"></Label>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
class SecondPage extends TrackedPage {}

@Component({
  template: `<Label text="third"></Label>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
class ThirdPage extends TrackedPage {}

@Component({
  template: `<page-router-outlet></page-router-outlet>`,
  imports: [PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class RouterHost {
  @ViewChild(PageStackOutlet, { static: true }) outlet: PageStackOutlet;
  @ViewChild(PageStackOutlet, { static: true, read: ElementRef }) element: ElementRef<Frame>;
}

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

const LAUNCH_TIMEOUT = 20000;

const routes: Routes = [
  { path: '', redirectTo: 'first', pathMatch: 'full' },
  { path: 'first', component: FirstPage, canActivate: [activates('first')], resolve: { value: resolves('first') } },
  { path: 'second', component: SecondPage },
  { path: 'third', component: ThirdPage },
];

describe('experimental router on a Frame', () => {
  let fixture: ComponentFixture<RouterHost>;
  let router: Router;
  let stack: NavigationStack;
  let frame: Frame;

  const live = <T extends TrackedPage>(type: new () => T): T[] =>
    created.filter((page): page is T => page instanceof type && !page.destroyed);
  const pageOf = (entry: StackEntry) => created.find((page) => page.entry === entry && !page.destroyed)?.page;
  const framePages = () => [...frame.backStack.map((entry) => entry.resolvedPage), frame.currentPage];
  const urls = () => stack.entries.map((entry) => router.serializeUrl(entry.url));

  async function start(): Promise<FirstPage> {
    router.initialNavigation();
    await waitUntil(() => stack.entries.length === 1);
    await stack.whenSettled();
    return live(FirstPage)[0];
  }

  async function navigate(url: string, extras?: StackNavigationExtras): Promise<void> {
    expect(await router.navigateByUrl(url, extras)).toBe(true);
    await stack.whenSettled();
  }

  beforeEach(async () => {
    log.length = 0;
    created.length = 0;
    // Right after launch the test runner's own frame is still navigating, and a fixture created then
    // lands on the page it is leaving, which takes this outlet's frame off screen.
    await waitUntil(() => Frame.topmost().navigationQueueIsEmpty(), LAUNCH_TIMEOUT - 1000);
    TestBed.configureTestingModule({
      imports: [NativeScriptModule, RouterHost],
      providers: [provideExperimentalNativeScriptRouter(routes)],
    });
    fixture = TestBed.createComponent(RouterHost);
    fixture.detectChanges();
    router = TestBed.inject(Router);
    stack = TestBed.inject(NavigationManager).root;
    frame = fixture.componentInstance.element.nativeElement;
    // A frame only performs navigations once it is loaded.
    await waitUntil(() => frame.isLoaded, LAUNCH_TIMEOUT - 1000);
  }, LAUNCH_TIMEOUT);

  afterEach(async () => {
    await Promise.race([stack.whenSettled(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    fixture.destroy();
    // `navigate` makes this frame the topmost one, and the test root view of later fixtures is
    // looked up through the topmost frame.
    await waitUntil(() => Frame.topmost() !== frame, 2000).catch(() => (frame as any)._removeFromFrameStack());
  });

  it('shows the page of the initial navigation in the frame', async () => {
    const first = await start();

    expect(first).toBeDefined();
    expect(router.url).toBe('/first');
    expect(frame.currentPage).toBe(first.page);
    expect(frame.backStack.length).toBe(0);
    expect(fixture.componentInstance.outlet.component).toBe(first);
    expect(log).toEqual(['activate:first', 'resolve:first']);
  });

  it('pushes a page for a forward navigation and keeps the covered one alive', async () => {
    const first = await start();

    await navigate('/second');

    const [second] = live(SecondPage);
    expect(frame.currentPage).toBe(second.page);
    expect(framePages()).toEqual([first.page, second.page]);
    expect(first.destroyed).toBe(false);
    expect(urls()).toEqual(['/first', '/second']);
  });

  it('returns to the same page on a router-initiated back without running its guards or resolvers', async () => {
    const first = await start();
    await navigate('/second');
    const [second] = live(SecondPage);
    log.length = 0;

    expect(await stack.back()).toBe(true);
    // The page being left is still animating away.
    expect(second.destroyed).toBe(false);
    await stack.whenSettled();

    expect(frame.currentPage).toBe(first.page);
    expect(frame.backStack.length).toBe(0);
    expect(fixture.componentInstance.outlet.component).toBe(first);
    expect(first.destroyed).toBe(false);
    expect(second.destroyed).toBe(true);
    expect(router.url).toBe('/first');
    expect(urls()).toEqual(['/first']);
    expect(log).toEqual([]);
  });

  it('follows a native back that the router did not ask for', async () => {
    const first = await start();
    await navigate('/second');
    const [second] = live(SecondPage);
    log.length = 0;

    frame.goBack();
    await waitUntil(() => stack.entries.length === 1);
    await stack.whenSettled();

    expect(urls()).toEqual(['/first']);
    expect(router.url).toBe('/first');
    expect(frame.currentPage).toBe(first.page);
    expect(fixture.componentInstance.outlet.component).toBe(first);
    expect(first.destroyed).toBe(false);
    expect(second.destroyed).toBe(true);
    expect(log).toEqual([]);
  });

  it('clears the history for clearHistory and replaces the top page for replaceUrl', async () => {
    const first = await start();
    await navigate('/second');
    const [second] = live(SecondPage);

    await navigate('/third', { clearHistory: true });

    const [third] = live(ThirdPage);
    expect(urls()).toEqual(['/third']);
    expect(frame.canGoBack()).toBe(false);
    expect(framePages()).toEqual([third.page]);
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(true);

    await navigate('/second');
    const [covering] = live(SecondPage);
    await navigate('/first', { replaceUrl: true });

    const [replacement] = live(FirstPage);
    expect(urls()).toEqual(['/third', '/first']);
    expect(framePages()).toEqual([third.page, replacement.page]);
    expect(covering.destroyed).toBe(true);
    expect(frame.canGoBack()).toBe(true);
  });

  it('ends consistent after two quick forward navigations and an immediate back', async () => {
    await start();

    expect(await router.navigateByUrl('/second')).toBe(true);
    expect(await router.navigateByUrl('/third')).toBe(true);
    expect(await stack.back()).toBe(true);
    await stack.whenSettled();

    const [second] = live(SecondPage);
    expect(urls()).toEqual(['/first', '/second']);
    expect(router.url).toBe('/second');
    expect(live(ThirdPage)).toEqual([]);
    expect(frame.currentPage).toBe(second.page);
    expect(framePages()).toEqual(stack.entries.map(pageOf));
    expect(fixture.componentInstance.outlet.component).toBe(second);
  });

  it('keeps the page underneath when replacing an entry that never reached the frame', async () => {
    router.initialNavigation();
    await waitUntil(() => stack.entries.length === 1);

    expect(await router.navigateByUrl('/second')).toBe(true);
    expect(await router.navigateByUrl('/third', { replaceUrl: true })).toBe(true);
    await stack.whenSettled();

    const [first] = live(FirstPage);
    const [third] = live(ThirdPage);
    expect(urls()).toEqual(['/first', '/third']);
    expect(live(SecondPage)).toEqual([]);
    expect(framePages()).toEqual([first.page, third.page]);
  });
});
