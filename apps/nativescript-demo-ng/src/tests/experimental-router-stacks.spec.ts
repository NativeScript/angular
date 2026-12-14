import {
  ChangeDetectorRef,
  Component,
  Directive,
  ElementRef,
  EnvironmentProviders,
  inject,
  Injector,
  Input,
  NO_ERRORS_SCHEMA,
  OnDestroy,
  Provider,
  ViewChild,
  ViewContainerRef,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  NavigationCancel,
  Router,
  RouterFeatures,
  Routes,
  withComponentInputBinding,
} from '@angular/router';
import {
  NativeDialogRef,
  NativeDialogService,
  NativeScriptCommonModule,
  NativeScriptModule,
  NavigationManager,
  NavigationStack,
  NSLocationStrategy,
  NSRouterLink,
  NSRouterLinkActive,
  PageStackOutlet,
  provideExperimentalNativeScriptRouter,
  provideRouteSet,
  provideStackRoutes,
  RouterExtensions,
  STACK_ROUTES,
  StackEntry,
} from '@nativescript/angular';
import { TRANSITION_TIMEOUT_MS } from '@nativescript/angular/lib/router/page-stack-outlet';
import { Application, Frame, isAndroid, NavigationEntry, Page, TabView, View } from '@nativescript/core';
import { filter, firstValueFrom } from 'rxjs';
import { closeRemainingModals, topRootModalView, waitUntil } from './test-utils.spec';

const created: TrackedPage[] = [];
const LAUNCH_TIMEOUT = 20000;
const SPEC_TIMEOUT = 20000;

@Directive()
abstract class TrackedPage implements OnDestroy {
  readonly page = inject(Page);
  readonly frame = inject(Frame);
  readonly entry = inject(StackEntry);
  readonly stack = inject(NavigationStack);
  readonly router = inject(Router);
  readonly extensions = inject(RouterExtensions);
  readonly injector = inject(Injector);
  destroyed = false;

  constructor() {
    created.push(this);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}

const simple = (text: string) => ({
  template: `<Label text="${text}"></Label>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
});

@Component({
  template: `<StackLayout>
    <Label nsRouterLink="/other" text="to other"></Label>
    <Label #homeLink [nsRouterLink]="['/home']" nsRouterLinkActive="active" text="home"></Label>
  </StackLayout>`,
  imports: [NativeScriptCommonModule, NSRouterLink, NSRouterLinkActive],
  schemas: [NO_ERRORS_SCHEMA],
})
class HomePage extends TrackedPage {
  readonly dialog = inject(NativeDialogService);
  readonly vcRef = inject(ViewContainerRef);
  @ViewChild(NSRouterLink) toOther: NSRouterLink;
  @ViewChild('homeLink', { read: ElementRef }) homeLink: ElementRef<View>;
}

@Component(simple('other'))
class OtherPage extends TrackedPage {}

@Component(simple('cover'))
class CoverPage extends TrackedPage {}

@Component(simple('m1'))
class ModalOne extends TrackedPage {}
@Component(simple('m2'))
class ModalTwo extends TrackedPage {}
@Component(simple('m3'))
class ModalThree extends TrackedPage {}

@Component(simple('c1'))
class ChildOne extends TrackedPage {}
@Component(simple('c2'))
class ChildTwo extends TrackedPage {}
@Component(simple('c3'))
class ChildThree extends TrackedPage {}

@Component(simple('s1'))
class SideOne extends TrackedPage {}

@Component(simple('plain'))
class PlainDialog {}

const modalRoutes: Routes = [
  { path: 'm1', component: ModalOne },
  { path: 'm2', component: ModalTwo },
  { path: 'm3', component: ModalThree },
];

const childRoutes: Routes = [
  { path: 'c1', component: ChildOne },
  { path: 'c2', component: ChildTwo },
  { path: 'c3', component: ChildThree },
];

@Component({
  template: `<GridLayout><page-router-outlet [routes]="routes" initialUrl="m1"></page-router-outlet></GridLayout>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class ModalHost {
  readonly ref = inject(NativeDialogRef<ModalHost>);
  readonly routes = modalRoutes;
}

@Component({
  template: `<GridLayout><page-router-outlet initialUrl="m1"></page-router-outlet></GridLayout>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  providers: [provideStackRoutes(modalRoutes)],
  schemas: [NO_ERRORS_SCHEMA],
})
class SelfRoutedModal {}

/** Shows whatever routes the injector it is opened with provides. */
@Component({
  template: `<GridLayout><page-router-outlet initialUrl="m1"></page-router-outlet></GridLayout>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class RoutedModalHost {}

@Component({
  template: `<GridLayout><page-router-outlet [routes]="routes" initialUrl="c1"></page-router-outlet></GridLayout>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class TabsHostPage extends TrackedPage {
  readonly routes = childRoutes;
  @ViewChild(PageStackOutlet, { read: ElementRef, static: true }) nested: ElementRef<Frame>;
}

@Component({
  template: `<GridLayout><page-router-outlet name="side" initialUrl="s1"></page-router-outlet></GridLayout>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class SideHostPage extends TrackedPage {
  @ViewChild(PageStackOutlet, { read: ElementRef, static: true }) nested: ElementRef<Frame>;
}

@Component({
  template: `<GridLayout><page-router-outlet name="feed" initialUrl="c1"></page-router-outlet></GridLayout>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class FeedHostPage extends TrackedPage {
  @ViewChild(PageStackOutlet, { read: ElementRef, static: true }) nested: ElementRef<Frame>;
}

@Component({
  template: `<TabView #tabs selectedIndex="0">
    <GridLayout *tabItem="{ title: 'One' }"
      ><page-router-outlet [routes]="routes" initialUrl="c1"></page-router-outlet
    ></GridLayout>
    <GridLayout *tabItem="{ title: 'Two' }"
      ><page-router-outlet [routes]="routes" initialUrl="c2"></page-router-outlet
    ></GridLayout>
  </TabView>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class TabViewPage extends TrackedPage {
  readonly routes = childRoutes;
  @ViewChild('tabs', { read: ElementRef, static: true }) tabs: ElementRef<TabView>;
}

@Component(simple('item'))
class ItemPage extends TrackedPage {
  @Input() id: string;
  @Input() title: string;
  @Input() q: string;
}

@Component({
  template: `<page-router-outlet></page-router-outlet>`,
  imports: [PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class RouterHost {
  @ViewChild(PageStackOutlet, { static: true, read: ElementRef }) element: ElementRef<Frame>;
}

@Component(simple('numbered'))
class NumberedPage extends TrackedPage {
  readonly name: string = inject(ActivatedRoute).snapshot.params['n'];
}

@Component(simple('frame a'))
class FramePageA extends TrackedPage {}

@Component(simple('frame b'))
class FramePageB extends TrackedPage {}

/** A page whose template shows a frame of its own stack. */
@Component({
  template: `<GridLayout><page-router-outlet></page-router-outlet></GridLayout>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class ShellPage extends TrackedPage {
  @ViewChild(PageStackOutlet, { static: true }) outlet: PageStackOutlet;
  @ViewChild(PageStackOutlet, { static: true, read: ElementRef }) nested: ElementRef<Frame>;
}

/** A page that shows its frame only once asked to. */
@Component({
  template: `<GridLayout>
    @if (show) {
      <page-router-outlet></page-router-outlet>
    }
  </GridLayout>`,
  imports: [NativeScriptCommonModule, PageStackOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class LateShellPage extends TrackedPage {
  show = false;
  private readonly changeDetector = inject(ChangeDetectorRef);
  @ViewChild(PageStackOutlet) outlet: PageStackOutlet | undefined;
  @ViewChild(PageStackOutlet, { read: ElementRef }) nested: ElementRef<Frame> | undefined;

  toggle(show: boolean): void {
    this.show = show;
    this.changeDetector.detectChanges();
  }
}

const never = new Promise<string>(() => undefined);

let allowLeave = true;
let allowLeaveFramePage = true;

const frameRoutes: Routes = [
  { path: 'a', component: FramePageA },
  { path: 'b/:id', component: FramePageB, canDeactivate: [() => allowLeaveFramePage] },
];

const routes: Routes = [
  { path: '', redirectTo: 'home', pathMatch: 'full' },
  { path: 'home', component: HomePage },
  { path: 'other', component: OtherPage },
  { path: 'cover', component: CoverPage },
  { path: 'tabs', component: TabsHostPage },
  { path: 'side-host', component: SideHostPage },
  { path: 'tabview', component: TabViewPage },
  {
    path: 'feed-host',
    component: FeedHostPage,
    children: [
      { path: 'c1', component: ChildOne, outlet: 'feed' },
      { path: 'c2', component: ChildTwo, outlet: 'feed' },
    ],
  },
  { path: 'item/:id', component: ItemPage, data: { title: 'An item' } },
  { path: 'p/:n', component: NumberedPage },
  { path: 'slow', component: OtherPage, resolve: { value: () => never } },
  { path: 'guarded', component: CoverPage, canDeactivate: [() => allowLeave] },
  { path: 'shell', component: ShellPage, children: frameRoutes },
  { path: 'late', component: LateShellPage, children: frameRoutes },
];

const sideRoutes: Routes = [{ path: 's1', component: SideOne }];

describe('experimental router stacks on Frames', () => {
  let fixture: ComponentFixture<RouterHost> | undefined;
  let runnerFrame: Frame;
  let router: Router;
  let manager: NavigationManager;
  let root: NavigationStack;
  let frame: Frame;

  const live = <T extends TrackedPage>(type: new () => T): T[] =>
    created.filter((page): page is T => page instanceof type && !page.destroyed);
  const one = <T extends TrackedPage>(type: new () => T): T => {
    const pages = live(type);
    expect(pages.length).toBe(1);
    return pages[0];
  };
  const pagesOf = (target: Frame) => [...target.backStack.map((entry) => entry.resolvedPage), target.currentPage];
  const entryPages = (stack: NavigationStack) =>
    stack.entries.map((entry) => created.find((page) => page.entry === entry && !page.destroyed)?.page);
  const urls = (stack: NavigationStack) => stack.entries.map((entry) => stack.router.serializeUrl(entry.url));
  const childStack = () => [...manager.stacks].find((stack) => stack !== root);
  /** The first stack of each layer, bottom first. */
  const layerRoots = () => manager.layers.map((layer) => layer.stacks[0]);
  const navigationEntries = (target: Frame): NavigationEntry[] => [
    ...target.backStack.map((entry) => entry.entry),
    target.currentEntry,
  ];

  async function setUp(
    options: { features?: RouterFeatures[]; providers?: Array<Provider | EnvironmentProviders> } = {},
  ): Promise<void> {
    created.length = 0;
    await waitUntil(() => Frame.topmost().navigationQueueIsEmpty(), LAUNCH_TIMEOUT);
    runnerFrame = Frame.topmost();
    TestBed.configureTestingModule({
      imports: [NativeScriptModule, RouterHost],
      providers: [
        provideExperimentalNativeScriptRouter(routes, ...(options.features ?? [])),
        ...(options.providers ?? []),
      ],
    });
    fixture = TestBed.createComponent(RouterHost);
    fixture.detectChanges();
    router = TestBed.inject(Router);
    manager = TestBed.inject(NavigationManager);
    root = manager.root;
    frame = fixture.componentInstance.element.nativeElement;
    await waitUntil(() => frame.isLoaded, LAUNCH_TIMEOUT);
  }

  async function start(url = '/home'): Promise<void> {
    expect(await router.navigateByUrl(url)).toBe(true);
    await root.whenSettled();
  }

  async function settledFrame(target: Frame, page: Page): Promise<void> {
    await waitUntil(() => target.currentPage === page && target.navigationQueueIsEmpty(), 10000);
  }

  afterEach(async () => {
    await closeRemainingModals();
    if (fixture) {
      await Promise.race([root.whenSettled(), new Promise((resolve) => setTimeout(resolve, 3000))]);
      fixture.destroy();
      fixture = undefined;
    }
    // Frames navigated by these specs put themselves on top of the frame stack, and the test root
    // view of later fixtures is looked up through the topmost frame.
    await waitUntil(() => Frame.topmost() === runnerFrame, 2000).catch(() => {
      for (let guard = 0; guard < 10 && Frame.topmost() && Frame.topmost() !== runnerFrame; guard++) {
        (Frame.topmost() as unknown as { _removeFromFrameStack(): void })._removeFromFrameStack();
      }
    });
  });

  it(
    'gives a modal its own stack, navigable while the root stack moves underneath',
    async () => {
      await setUp();
      await start();
      const home = one(HomePage);
      const dialog = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
      await firstValueFrom(dialog.afterOpened());
      await waitUntil(() => childStack()?.entries.length === 1);
      const modal = childStack();
      await modal.whenSettled();
      const m1 = one(ModalOne);
      await settledFrame(m1.frame, m1.page);

      expect(modal).not.toBe(root);
      expect(modal.router).not.toBe(root.router);
      expect(m1.stack).toBe(modal);
      expect(m1.router).toBe(modal.router);
      expect(m1.extensions.router).toBe(modal.router);
      expect(m1.frame).not.toBe(frame);
      expect(await m1.extensions.navigate(['/m2'])).toBe(true);
      await modal.whenSettled();
      expect(await m1.extensions.navigate(['/m3'])).toBe(true);
      await modal.whenSettled();
      const [m2] = live(ModalTwo);
      const m3 = one(ModalThree);
      expect(urls(modal)).toEqual(['/m1', '/m2', '/m3']);
      expect(pagesOf(m1.frame)).toEqual(entryPages(modal));
      expect(urls(root)).toEqual(['/home']);
      expect(router.url).toBe('/home');

      // The root stack is navigated while the modal is open.
      expect(await router.navigateByUrl('/other')).toBe(true);
      expect(urls(root)).toEqual(['/home', '/other']);
      expect(router.url).toBe('/other');
      // The modal is a layer of its own, and navigating underneath it does not bring the root to the top.
      expect(modal.host).toBeNull();
      expect(layerRoots()).toEqual([root, modal]);
      expect(manager.active).toBe(modal);
      expect(urls(modal)).toEqual(['/m1', '/m2', '/m3']);

      // Bound to the modal's stack, although the root stack navigated last.
      await m3.extensions.back();
      await modal.whenSettled();
      await waitUntil(() => m3.destroyed);
      expect(urls(modal)).toEqual(['/m1', '/m2']);
      expect(pagesOf(m1.frame)).toEqual(entryPages(modal));
      expect(urls(root)).toEqual(['/home', '/other']);

      const closed = firstValueFrom(dialog.afterClosed());
      dialog.close();
      await closed;
      await waitUntil(() => m1.destroyed && m2.destroyed);
      expect(manager.stacks.has(modal)).toBe(false);
      expect(layerRoots()).toEqual([root]);
      expect(manager.active).toBe(root);
      expect(urls(root)).toEqual(['/home', '/other']);
      // A push under a presented modal finishes natively once the modal is gone.
      await settledFrame(frame, one(OtherPage).page);
      expect(pagesOf(frame)).toEqual(entryPages(root));
    },
    SPEC_TIMEOUT,
  );

  it(
    'shows a named child stack from a registered route set',
    async () => {
      await setUp({ providers: [provideRouteSet('side', sideRoutes)] });
      await start('/side-host');
      const host = one(SideHostPage);
      await waitUntil(() => childStack()?.entries.length === 1);
      const side = childStack();
      await side.whenSettled();
      // Declared in a page of the root stack, so embedded in it and not a layer.
      expect(side.host).toBe(root.top);
      expect(side.parent).toBe(root);
      expect(layerRoots()).toEqual([root]);
      expect(manager.active).toBe(side);
      const s1 = one(SideOne);
      await settledFrame(host.nested.nativeElement, s1.page);

      expect(side.name).toBe('side');
      expect(side.router.url).toBe('/s1');
      expect(s1.stack).toBe(side);
      expect(host.stack).toBe(root);
    },
    SPEC_TIMEOUT,
  );

  it(
    'provides RouterExtensions on the stacks, carrying NativeScript navigation options',
    async () => {
      await setUp();
      const extensions = TestBed.inject(RouterExtensions);
      expect(extensions.router).toBe(root.router);
      expect(TestBed.inject(NSLocationStrategy) instanceof NSLocationStrategy).toBe(false);
      await start();
      expect(one(HomePage).extensions).not.toBe(extensions);

      expect(await extensions.navigate(['/other'], { animated: false })).toBe(true);
      await root.whenSettled();
      expect(frame.currentEntry.animated).toBe(false);
      expect(extensions.canGoBack()).toBe(true);

      expect(await extensions.navigate(['/cover'], { clearHistory: true })).toBe(true);
      await root.whenSettled();
      expect(urls(root)).toEqual(['/cover']);
      expect(frame.canGoBack()).toBe(false);
      expect(extensions.canGoBack()).toBe(false);

      expect(await extensions.navigateByUrl('/home')).toBe(true);
      await root.whenSettled();
      expect(extensions.canGoBack()).toBe(true);
      await extensions.back();
      await root.whenSettled();
      expect(urls(root)).toEqual(['/cover']);
      expect(pagesOf(frame)).toEqual(entryPages(root));
    },
    SPEC_TIMEOUT,
  );

  it(
    'follows nsRouterLink and updates nsRouterLinkActive',
    async () => {
      await setUp();
      await start();
      const home = one(HomePage);
      const homeLink = home.homeLink.nativeElement;
      await waitUntil(() => homeLink.cssClasses.has('active'));

      (home.toOther as unknown as { onTap(): void }).onTap();
      await waitUntil(() => root.entries.length === 2);
      await root.whenSettled();
      expect(urls(root)).toEqual(['/home', '/other']);
      await waitUntil(() => !homeLink.cssClasses.has('active'));
    },
    SPEC_TIMEOUT,
  );

  it(
    'binds route parameters, query parameters and data to page inputs',
    async () => {
      await setUp({ features: [withComponentInputBinding()] });
      await start('/item/42?q=search');
      const item = one(ItemPage);

      expect(item.id).toBe('42');
      expect(item.q).toBe('search');
      expect(item.title).toBe('An item');
    },
    SPEC_TIMEOUT,
  );

  it(
    'stops waiting for a transition that does not finish, and catches up when it does',
    async () => {
      await setUp();
      await start();
      const warn = spyOn(console, 'warn').and.callThrough();
      const navigate = frame.navigate.bind(frame);
      (frame as unknown as { navigate(entry: NavigationEntry): void }).navigate = (entry) => {
        setTimeout(() => navigate(entry), TRANSITION_TIMEOUT_MS + 1500);
      };
      try {
        const begin = Date.now();
        expect(await router.navigateByUrl('/other')).toBe(true);
        await root.whenSettled();
        const waited = Date.now() - begin;
        expect(waited).toBeGreaterThanOrEqual(TRANSITION_TIMEOUT_MS - 100);
        expect(waited).toBeLessThan(TRANSITION_TIMEOUT_MS + 1500);
        expect(warn).toHaveBeenCalled();

        const other = one(OtherPage);
        await settledFrame(frame, other.page);
        expect(pagesOf(frame)).toEqual(entryPages(root));
      } finally {
        delete (frame as unknown as { navigate?: unknown }).navigate;
      }
    },
    TRANSITION_TIMEOUT_MS + 15000,
  );

  it(
    'routes a named child stack from the parent, through named outlets as legacy apps write them',
    async () => {
      await setUp();
      await start('/feed-host/(feed:c2)');
      const host = one(FeedHostPage);
      await waitUntil(() => childStack()?.entries.length === 1);
      const feed = childStack();
      await feed.whenSettled();
      const nested = host.nested.nativeElement;
      await settledFrame(nested, one(ChildTwo).page);

      expect(feed.name).toBe('feed');
      expect(feed.host).toBe(root.top);
      expect(urls(feed)).toEqual(['/c2']);
      expect(urls(root)).toEqual(['/feed-host']);
      expect(router.url).toBe(`/feed-host/(feed~${feed.id}:c2)`);

      expect(await router.navigate(['/feed-host', { outlets: { feed: ['c1'] } }])).toBe(true);
      await feed.whenSettled();
      await settledFrame(nested, one(ChildOne).page);
      expect(urls(feed)).toEqual(['/c2', '/c1']);
      expect(urls(root)).toEqual(['/feed-host']);
      expect(pagesOf(nested)).toEqual(entryPages(feed));
      expect(pagesOf(frame)).toEqual(entryPages(root));

      await expectAsync(router.navigateByUrl('/feed-host/(feed:c2//nope:c1)')).toBeRejectedWithError(/no stack/);
      expect(urls(feed)).toEqual(['/c2', '/c1']);

      expect(await feed.back()).toBe(true);
      await feed.whenSettled();
      await settledFrame(nested, one(ChildTwo).page);
      expect(router.url).toBe(`/feed-host/(feed~${feed.id}:c2)`);
    },
    SPEC_TIMEOUT,
  );

  async function openModalOverHome() {
    await setUp();
    await start();
    const home = one(HomePage);
    const dialog = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
    await firstValueFrom(dialog.afterOpened());
    await waitUntil(() => childStack()?.entries.length === 1);
    expect(manager.isCovered(root)).toBe(true);
    const close = async () => {
      const closed = firstValueFrom(dialog.afterClosed());
      dialog.close();
      await closed;
      expect(manager.isCovered(root)).toBe(false);
    };
    return { home, close };
  }

  it(
    'does not wait for transitions of the stack under a modal, and catches up once the modal closes',
    async () => {
      const { close } = await openModalOverHome();

      const startedAt = Date.now();
      expect(await router.navigateByUrl('/other')).toBe(true);
      await root.whenSettled();
      expect(Date.now() - startedAt).toBeLessThan(TRANSITION_TIMEOUT_MS / 2);

      await close();
      await settledFrame(frame, one(OtherPage).page);
      expect(pagesOf(frame)).toEqual(entryPages(root));
      expect(urls(root)).toEqual(['/home', '/other']);
    },
    SPEC_TIMEOUT,
  );

  it(
    'goes back under a modal to the page presenting it, and stays in sync once the modal closes',
    async () => {
      if (!isAndroid) {
        // @nativescript/core's iOS page controller never finishes a frame's back to a page that kept a
        // presented controller while another page was pushed over it (docs/router-decisions.md, known gaps).
        pending('blocked by @nativescript/core on iOS');
      }
      const { home, close } = await openModalOverHome();
      expect(await router.navigateByUrl('/other')).toBe(true);
      await root.whenSettled();

      expect(await root.back()).toBe(true);
      await root.whenSettled();
      expect(urls(root)).toEqual(['/home']);

      await close();
      await settledFrame(frame, home.page);
      expect(pagesOf(frame)).toEqual(entryPages(root));
      expect(one(HomePage)).toBe(home);

      expect(await router.navigateByUrl('/other')).toBe(true);
      await root.whenSettled();
      await settledFrame(frame, one(OtherPage).page);
      expect(pagesOf(frame)).toEqual(entryPages(root));
    },
    SPEC_TIMEOUT,
  );

  it(
    'makes the stack of the selected tab the active one, so a back that names no stack goes there',
    async () => {
      await setUp();
      await start('/tabview');
      const host = one(TabViewPage);
      const tabsOf = () => [...manager.stacks].filter((stack) => stack.host === root.top);
      await waitUntil(() => tabsOf().length === 2 && tabsOf().every((stack) => stack.entries.length === 1));
      const [first, second] = tabsOf();
      await waitUntil(() => manager.active === first);

      host.tabs.nativeElement.selectedIndex = 1;
      await waitUntil(() => manager.active === second);
      expect(await second.navigateByUrl('/c3')).toBe(true);
      await second.whenSettled();

      const extensions = TestBed.inject(RouterExtensions);
      // The replacement returns the navigation's promise; the legacy class declares `void`.
      expect(await (extensions.back() as unknown as Promise<boolean>)).toBe(true);
      await second.whenSettled();
      expect(urls(second)).toEqual(['/c2']);
      expect(urls(first)).toEqual(['/c1']);
      expect(urls(root)).toEqual(['/tabview']);

      host.tabs.nativeElement.selectedIndex = 0;
      await waitUntil(() => manager.active === first);
      expect(layerRoots().length).toBe(1);
    },
    SPEC_TIMEOUT,
  );

  it(
    'leaves a modal open for a back that names no stack at its root, with or without navigation in it',
    async () => {
      await setUp();
      await start('/other');
      expect(await router.navigateByUrl('/home')).toBe(true);
      await root.whenSettled();
      const home = one(HomePage);
      const extensions = TestBed.inject(RouterExtensions);
      // The replacement returns the navigation's promise; the legacy class declares `void`.
      const back = () => extensions.back() as unknown as Promise<boolean>;

      const routed = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
      await firstValueFrom(routed.afterOpened());
      await waitUntil(() => childStack()?.entries.length === 1);
      const modal = childStack();
      await modal.whenSettled();
      expect(manager.layerOf(modal)).not.toBe(manager.layerOf(root));
      expect(manager.active).toBe(modal);

      expect(await back()).toBe(false);
      expect(manager.stacks.has(modal)).toBe(true);
      expect(urls(root)).toEqual(['/other', '/home']);

      const routedClosed = firstValueFrom(routed.afterClosed());
      routed.close();
      await routedClosed;
      await waitUntil(() => !manager.stacks.has(modal));
      expect(manager.layers.length).toBe(1);

      const plain = home.dialog.open(PlainDialog, { viewContainerRef: home.vcRef });
      await firstValueFrom(plain.afterOpened());
      expect(manager.layers.length).toBe(2);
      expect(manager.isCovered(root)).toBe(true);
      expect(manager.active).toBeUndefined();
      expect(await back()).toBe(false);
      expect(urls(root)).toEqual(['/other', '/home']);

      const plainClosed = firstValueFrom(plain.afterClosed());
      plain.close();
      await plainClosed;
      expect(manager.layers.length).toBe(1);
      expect(manager.active).toBe(root);
    },
    SPEC_TIMEOUT,
  );

  it(
    'shows the routes a modal component provides itself, or that the injector it is opened with provides',
    async () => {
      await setUp();
      await start();
      const home = one(HomePage);

      for (const open of [
        () => home.dialog.open(SelfRoutedModal, { viewContainerRef: home.vcRef }),
        () =>
          home.dialog.open(RoutedModalHost, {
            viewContainerRef: home.vcRef,
            injector: Injector.create({ providers: provideStackRoutes(modalRoutes), parent: home.vcRef.injector }),
          }),
      ]) {
        const dialog = open();
        await firstValueFrom(dialog.afterOpened());
        await waitUntil(() => childStack()?.entries.length === 1);
        const modal = childStack();
        await modal.whenSettled();
        const m1 = one(ModalOne);
        expect(m1.stack).toBe(modal);
        expect(m1.injector.get(STACK_ROUTES, undefined)).toBeNull();
        expect(await m1.extensions.navigate(['/m2'])).toBe(true);
        expect(urls(modal)).toEqual(['/m1', '/m2']);

        const closed = firstValueFrom(dialog.afterClosed());
        dialog.close();
        await closed;
        await waitUntil(() => !manager.stacks.has(modal));
      }
      expect(urls(root)).toEqual(['/home']);
    },
    SPEC_TIMEOUT,
  );

  describe('a child stack whose page is covered', () => {
    async function coveredTabs() {
      await setUp();
      await start('/tabs');
      const tabs = one(TabsHostPage);
      const nested = tabs.nested.nativeElement;
      await waitUntil(() => childStack()?.entries.length === 1);
      const child = childStack();
      await child.whenSettled();
      const c1 = one(ChildOne);
      await settledFrame(nested, c1.page);

      expect(await router.navigateByUrl('/cover')).toBe(true);
      await root.whenSettled();
      expect(nested.isLoaded).toBe(false);
      return { tabs, nested, child, c1 };
    }

    async function uncover(nested: Frame, child: NavigationStack): Promise<void> {
      expect(await root.back()).toBe(true);
      await root.whenSettled();
      const top = created.find((page) => page.entry === child.top && !page.destroyed);
      await settledFrame(nested, top.page);
    }

    it(
      'commits a navigation at once and shows it, without animation, once uncovered',
      async () => {
        const { nested, child, c1 } = await coveredTabs();

        expect(await child.router.navigateByUrl('/c2')).toBe(true);
        expect(child.router.url).toBe('/c2');
        expect(urls(child)).toEqual(['/c1', '/c2']);
        await child.whenSettled();
        // `Frame.navigate` puts a frame on top of the frame stack even while it is unloaded.
        expect(Frame.topmost()).toBe(nested);

        await uncover(nested, child);

        expect(pagesOf(nested)).toEqual(entryPages(child));
        expect(c1.destroyed).toBe(false);
        expect(nested.currentEntry.animated).toBe(false);
      },
      SPEC_TIMEOUT,
    );

    it(
      'applies several navigations made while covered, in order',
      async () => {
        const { nested, child, c1 } = await coveredTabs();

        expect(await child.router.navigateByUrl('/c2')).toBe(true);
        expect(await child.router.navigateByUrl('/c3')).toBe(true);
        const c3 = one(ChildThree);
        expect(await child.back()).toBe(true);
        expect(urls(child)).toEqual(['/c1', '/c2']);
        await child.whenSettled();

        await uncover(nested, child);
        await waitUntil(() => c3.destroyed);

        expect(pagesOf(nested)).toEqual(entryPages(child));
        expect(c1.destroyed).toBe(false);
        expect(
          navigationEntries(nested)
            .slice(1)
            .every((entry) => entry.animated === false),
        ).toBe(true);
      },
      SPEC_TIMEOUT,
    );

    it(
      'replaces an entry whose page is still waiting for the frame',
      async () => {
        const { nested, child } = await coveredTabs();

        expect(await child.router.navigateByUrl('/c2')).toBe(true);
        expect(await child.router.navigateByUrl('/c3', { replaceUrl: true })).toBe(true);
        expect(urls(child)).toEqual(['/c1', '/c3']);
        await child.whenSettled();

        await uncover(nested, child);

        expect(pagesOf(nested)).toEqual(entryPages(child));
        expect(live(ChildTwo)).toEqual([]);
      },
      SPEC_TIMEOUT,
    );
  });

  describe('a frame inside a page', () => {
    const frameUrls = (outlet: PageStackOutlet) =>
      root.entriesIn(outlet).map((entry) => root.router.serializeUrl(entry.url));
    const framePages = (outlet: PageStackOutlet) =>
      root.entriesIn(outlet).map((entry) => created.find((page) => page.entry === entry && !page.destroyed)?.page);

    beforeEach(() => (allowLeaveFramePage = true));
    afterEach(() => (allowLeaveFramePage = true));

    /** `/shell/a`, then `/shell/b/1` below the shell, each settled in the frame inside the shell. */
    async function shellOnB() {
      await start('/shell/a');
      const shell = one(ShellPage);
      const nested = shell.nested.nativeElement;
      const a = one(FramePageA);
      await settledFrame(nested, a.page);
      expect(await router.navigateByUrl('/shell/b/1')).toBe(true);
      await root.whenSettled();
      const b = one(FramePageB);
      await settledFrame(nested, b.page);
      return { shell, outlet: shell.outlet, nested, a, b };
    }

    it(
      'pushes a page below the page in the frame inside it, and nowhere else',
      async () => {
        await setUp();
        const { shell, outlet, nested, a, b } = await shellOnB();

        expect([...manager.stacks]).toEqual([root]);
        expect(a.stack).toBe(root);
        expect(b.router).toBe(root.router);
        expect(b.frame).toBe(nested);
        expect(b.entry.frameHost).toBe(shell.entry);
        expect(urls(root)).toEqual(['/shell/b/1']);
        expect(pagesOf(frame)).toEqual([shell.page]);
        expect(frameUrls(outlet)).toEqual(['/shell/a', '/shell/b/1']);
        expect(pagesOf(nested)).toEqual([a.page, b.page]);
        expect(router.url).toBe('/shell/b/1');
        expect(b.extensions.canGoBackToPreviousPage()).toBe(true);

        expect(await root.back()).toBe(true);
        await root.whenSettled();
        await settledFrame(nested, a.page);
        await waitUntil(() => b.destroyed);
        expect(frameUrls(outlet)).toEqual(['/shell/a']);
        expect(pagesOf(nested)).toEqual([a.page]);
        expect(pagesOf(frame)).toEqual([shell.page]);
        expect(one(FramePageA)).toBe(a);
        expect(router.url).toBe('/shell/a');
        expect(a.extensions.canGoBackToPreviousPage()).toBe(false);
      },
      SPEC_TIMEOUT,
    );

    it(
      'follows a native back in the frame inside a page synchronously',
      async () => {
        await setUp();
        const { shell, outlet, nested, a, b } = await shellOnB();

        if (isAndroid) {
          Application.android.foregroundActivity.getOnBackPressedDispatcher().onBackPressed();
        } else {
          nested.goBack();
        }
        await waitUntil(() => nested.currentPage === a.page);

        // Checked in the same turn that saw the frame arrive: nothing was waited for.
        expect(frameUrls(outlet)).toEqual(['/shell/a']);
        expect(router.url).toBe('/shell/a');
        expect(urls(root)).toEqual(['/shell/a']);
        await waitUntil(() => b.destroyed);
        expect(one(FramePageA)).toBe(a);
        expect(pagesOf(nested)).toEqual(framePages(outlet));
        expect(pagesOf(frame)).toEqual([shell.page]);
      },
      SPEC_TIMEOUT,
    );

    it(
      "pushes an absolute URL from a page inside the frame on the stack's own frame, and shows the frame as it was on return",
      async () => {
        await setUp();
        const { shell, outlet, nested, a, b } = await shellOnB();

        expect(await b.router.navigateByUrl('/other')).toBe(true);
        await root.whenSettled();
        const other = one(OtherPage);
        await settledFrame(frame, other.page);
        expect(urls(root)).toEqual(['/shell/b/1', '/other']);
        expect(pagesOf(frame)).toEqual(entryPages(root));
        expect(nested.isLoaded).toBe(false);
        expect(pagesOf(nested)).toEqual([a.page, b.page]);

        expect(await root.back()).toBe(true);
        await root.whenSettled();
        await settledFrame(frame, shell.page);
        await waitUntil(() => other.destroyed);
        expect(router.url).toBe('/shell/b/1');
        expect(one(ShellPage)).toBe(shell);
        expect(one(FramePageA)).toBe(a);
        expect(one(FramePageB)).toBe(b);
        expect(frameUrls(outlet)).toEqual(['/shell/a', '/shell/b/1']);
        await waitUntil(() => nested.isLoaded);
        expect(pagesOf(nested)).toEqual([a.page, b.page]);
        expect(outlet.activatedRoute).toBe(b.injector.get(ActivatedRoute));

        // The frame goes on working: the next back is its own.
        expect(await root.back()).toBe(true);
        await root.whenSettled();
        await settledFrame(nested, a.page);
        expect(frameUrls(outlet)).toEqual(['/shell/a']);
        expect(urls(root)).toEqual(['/shell/a']);
      },
      SPEC_TIMEOUT,
    );

    it(
      'keeps a page of the frame whose canDeactivate refuses a router back',
      async () => {
        await setUp();
        const { outlet, nested, a, b } = await shellOnB();
        allowLeaveFramePage = false;

        expect(await root.back()).toBe(false);

        expect(frameUrls(outlet)).toEqual(['/shell/a', '/shell/b/1']);
        expect(router.url).toBe('/shell/b/1');
        expect(b.destroyed).toBe(false);
        expect(pagesOf(nested)).toEqual([a.page, b.page]);
        expect(nested.navigationQueueIsEmpty()).toBe(true);
      },
      SPEC_TIMEOUT,
    );

    it(
      'starts a frame that appears after its page from the page already shown below it, and from its last page when it appears again',
      async () => {
        await setUp();
        await start('/late/a');
        const late = one(LateShellPage);
        expect(late.outlet).toBeUndefined();

        late.toggle(true);
        const outlet = late.outlet;
        const nested = late.nested.nativeElement;
        const a = one(FramePageA);
        expect(a.frame).toBe(nested);
        await root.whenSettled();
        await settledFrame(nested, a.page);
        expect(frameUrls(outlet)).toEqual(['/late/a']);

        expect(await router.navigateByUrl('/late/b/1')).toBe(true);
        await root.whenSettled();
        await settledFrame(nested, one(FramePageB).page);
        expect(frameUrls(outlet)).toEqual(['/late/a', '/late/b/1']);
        expect(pagesOf(frame)).toEqual([late.page]);

        late.toggle(false);
        expect(live(FramePageA)).toEqual([]);
        expect(live(FramePageB)).toEqual([]);

        late.toggle(true);
        const again = late.outlet;
        const recreated = late.nested.nativeElement;
        const b = one(FramePageB);
        expect(b.frame).toBe(recreated);
        await root.whenSettled();
        await settledFrame(recreated, b.page);
        expect(frameUrls(again)).toEqual(['/late/b/1']);
        expect(pagesOf(recreated)).toEqual([b.page]);
        expect(router.url).toBe('/late/b/1');
      },
      SPEC_TIMEOUT,
    );

    if (isAndroid) {
      it(
        "goes back on a back press in the frame inside a page first, then in the stack's own frame, asking canDeactivate",
        async () => {
          const pressBack = () => Application.android.foregroundActivity.getOnBackPressedDispatcher().onBackPressed();
          await setUp();
          await start('/p/a');
          expect(await router.navigateByUrl('/shell/a')).toBe(true);
          await root.whenSettled();
          const shell = one(ShellPage);
          const nested = shell.nested.nativeElement;
          const a = one(FramePageA);
          await settledFrame(nested, a.page);
          expect(await router.navigateByUrl('/shell/b/1')).toBe(true);
          await root.whenSettled();
          const b = one(FramePageB);
          await settledFrame(nested, b.page);

          allowLeaveFramePage = false;
          pressBack();
          await new Promise((resolve) => setTimeout(resolve, 1000));
          expect(frameUrls(shell.outlet)).toEqual(['/shell/a', '/shell/b/1']);
          expect(nested.currentPage).toBe(b.page);
          expect(nested.navigationQueueIsEmpty()).toBe(true);

          allowLeaveFramePage = true;
          pressBack();
          await settledFrame(nested, a.page);
          expect(frameUrls(shell.outlet)).toEqual(['/shell/a']);
          expect(urls(root)).toEqual(['/p/a', '/shell/a']);

          pressBack();
          await settledFrame(frame, live(NumberedPage)[0].page);
          await waitUntil(() => root.entries.length === 1);
          expect(urls(root)).toEqual(['/p/a']);
          await waitUntil(() => shell.destroyed && a.destroyed && b.destroyed);
        },
        SPEC_TIMEOUT,
      );

      it(
        'goes back in the frame inside a page on a back press after returning to that page',
        async () => {
          const pressBack = () => Application.android.foregroundActivity.getOnBackPressedDispatcher().onBackPressed();
          await setUp();
          await start('/p/a');
          expect(await router.navigateByUrl('/shell/a')).toBe(true);
          await root.whenSettled();
          const shell = one(ShellPage);
          const nested = shell.nested.nativeElement;
          const a = one(FramePageA);
          await settledFrame(nested, a.page);
          expect(await router.navigateByUrl('/shell/b/1')).toBe(true);
          await root.whenSettled();
          const b = one(FramePageB);
          await settledFrame(nested, b.page);
          expect(await router.navigateByUrl('/other')).toBe(true);
          await root.whenSettled();
          await settledFrame(frame, one(OtherPage).page);

          pressBack();
          await settledFrame(frame, shell.page);
          await waitUntil(() => root.entries.length === 2);
          expect(nested.currentPage).toBe(b.page);

          pressBack();
          await settledFrame(nested, a.page);
          expect(frameUrls(shell.outlet)).toEqual(['/shell/a']);
          expect(urls(root)).toEqual(['/p/a', '/shell/a']);
          expect(frame.currentPage).toBe(shell.page);
        },
        SPEC_TIMEOUT,
      );
    }
  });

  describe('a native back over several pages', () => {
    const numbered = (name: string) => live(NumberedPage).find((page) => page.name === name);

    async function deep(...urls: string[]): Promise<void> {
      await start(urls[0]);
      for (const url of urls.slice(1)) {
        expect(await router.navigateByUrl(url)).toBe(true);
        await root.whenSettled();
      }
    }

    /** Goes back natively to B, behind the router's back. */
    async function nativeBackToB(): Promise<NumberedPage> {
      const b = numbered('b');
      const target = frame.backStack.find((entry) => entry.resolvedPage === b.page);
      expect(target).toBeDefined();
      frame.goBack(target);
      await settledFrame(frame, b.page);
      await waitUntil(() => root.entries.length === 2);
      return b;
    }

    async function expectFollowed(b: NumberedPage, dropped: TrackedPage[]): Promise<void> {
      await waitUntil(() => dropped.every((page) => page.destroyed));
      expect(urls(root)).toEqual(['/p/a', '/p/b']);
      expect(router.url).toBe('/p/b');
      expect(b.destroyed).toBe(false);
      expect(numbered('b')).toBe(b);
      expect(pagesOf(frame)).toEqual(entryPages(root));

      expect(await root.back()).toBe(true);
      await root.whenSettled();
      expect(urls(root)).toEqual(['/p/a']);
      expect(frame.currentPage).toBe(numbered('a').page);

      expect(await router.navigateByUrl('/p/x')).toBe(true);
      await root.whenSettled();
      expect(urls(root)).toEqual(['/p/a', '/p/x']);
      expect(pagesOf(frame)).toEqual(entryPages(root));
    }

    it(
      'drops every page the frame removed',
      async () => {
        await setUp();
        await deep('/p/a', '/p/b', '/p/c', '/p/d', '/p/e');
        const dropped = ['c', 'd', 'e'].map(numbered);

        const b = await nativeBackToB();

        await expectFollowed(b, dropped);
      },
      SPEC_TIMEOUT,
    );

    it(
      'destroys the child stack of a page it removes',
      async () => {
        await setUp();
        await deep('/p/a', '/p/b', '/p/c', '/tabs');
        const tabs = one(TabsHostPage);
        await waitUntil(() => childStack()?.entries.length === 1);
        const child = childStack();
        await child.whenSettled();
        expect(await child.router.navigateByUrl('/c2')).toBe(true);
        expect(await child.router.navigateByUrl('/c3')).toBe(true);
        await child.whenSettled();
        const childPages = [one(ChildOne), one(ChildTwo), one(ChildThree)];
        expect(await router.navigateByUrl('/p/e')).toBe(true);
        await root.whenSettled();
        const dropped = [numbered('c'), tabs, numbered('e'), ...childPages];
        const warn = spyOn(console, 'warn').and.callThrough();
        const error = spyOn(console, 'error').and.callThrough();

        const b = await nativeBackToB();

        await waitUntil(() => !manager.stacks.has(child));
        expect([...manager.stacks]).toEqual([root]);
        await expectFollowed(b, dropped);
        expect(await root.back()).toBe(true);
        await root.whenSettled();
        expect(warn).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
      },
      SPEC_TIMEOUT,
    );

    it(
      'aborts a forward navigation still pending',
      async () => {
        await setUp();
        await deep('/p/a', '/p/b', '/p/c', '/p/d', '/p/e');
        const dropped = ['c', 'd', 'e'].map(numbered);
        const cancelled = firstValueFrom(router.events.pipe(filter((event) => event instanceof NavigationCancel)));
        const pending = router.navigateByUrl('/slow');
        await new Promise((resolve) => setTimeout(resolve));

        const b = await nativeBackToB();

        expect(await pending).toBe(false);
        expect(await cancelled).toBeInstanceOf(NavigationCancel);
        expect(live(OtherPage)).toEqual([]);
        await expectFollowed(b, dropped);
      },
      SPEC_TIMEOUT,
    );
  });

  if (isAndroid) {
    describe('Android back press', () => {
      /** What the system does for a back press on Android 13+: the dispatcher runs core's callback. */
      const pressBack = () => Application.android.foregroundActivity.getOnBackPressedDispatcher().onBackPressed();
      const pressBackInDialog = (modalView: View) =>
        (
          modalView as unknown as {
            _dialogFragment: { getDialog(): { getOnBackPressedDispatcher(): { onBackPressed(): void } } };
          }
        )._dialogFragment
          .getDialog()
          .getOnBackPressedDispatcher()
          .onBackPressed();
      const numbered = (name: string) => live(NumberedPage).find((page) => page.name === name);
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      beforeEach(() => (allowLeave = true));

      it(
        'pops the stack, and the router follows',
        async () => {
          await setUp();
          await start();
          const home = one(HomePage);
          expect(await router.navigateByUrl('/other')).toBe(true);
          await root.whenSettled();

          pressBack();
          await settledFrame(frame, home.page);
          await waitUntil(() => root.entries.length === 1);

          expect(urls(root)).toEqual(['/home']);
          expect(router.url).toBe('/home');
          expect(live(OtherPage)).toEqual([]);
        },
        SPEC_TIMEOUT,
      );

      it(
        'is refused by a synchronous canDeactivate, and nothing native happens',
        async () => {
          await setUp();
          await start();
          const home = one(HomePage);
          expect(await router.navigateByUrl('/guarded')).toBe(true);
          await root.whenSettled();
          const guarded = one(CoverPage);
          allowLeave = false;

          pressBack();
          await pause(1000);

          expect(urls(root)).toEqual(['/home', '/guarded']);
          expect(frame.currentPage).toBe(guarded.page);
          expect(frame.backStack.length).toBe(1);
          expect(frame.navigationQueueIsEmpty()).toBe(true);

          allowLeave = true;
          pressBack();
          await settledFrame(frame, home.page);
          await waitUntil(() => root.entries.length === 1);
          expect(urls(root)).toEqual(['/home']);
        },
        SPEC_TIMEOUT,
      );

      it(
        'goes back in the stack of an open modal',
        async () => {
          await setUp();
          await start();
          const home = one(HomePage);
          const dialog = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
          await firstValueFrom(dialog.afterOpened());
          await waitUntil(() => childStack()?.entries.length === 1);
          const modal = childStack();
          await modal.whenSettled();
          const m1 = one(ModalOne);
          expect(await modal.router.navigateByUrl('/m2')).toBe(true);
          await modal.whenSettled();
          await settledFrame(m1.frame, one(ModalTwo).page);

          pressBackInDialog(topRootModalView());
          await settledFrame(m1.frame, m1.page);
          await waitUntil(() => modal.entries.length === 1);
          expect(urls(modal)).toEqual(['/m1']);
          expect(urls(root)).toEqual(['/home']);

          const closed = firstValueFrom(dialog.afterClosed());
          pressBackInDialog(topRootModalView());
          await closed;
          await waitUntil(() => !manager.stacks.has(modal));
          expect(layerRoots()).toEqual([root]);
          expect(urls(root)).toEqual(['/home']);
        },
        SPEC_TIMEOUT,
      );

      it(
        'goes back in the innermost stack that can go back',
        async () => {
          await setUp();
          await start('/p/a');
          expect(await router.navigateByUrl('/tabs')).toBe(true);
          await root.whenSettled();
          const tabs = one(TabsHostPage);
          const nested = tabs.nested.nativeElement;
          await waitUntil(() => childStack()?.entries.length === 1);
          const child = childStack();
          await child.whenSettled();
          const c1 = one(ChildOne);
          await settledFrame(nested, c1.page);
          expect(await child.router.navigateByUrl('/c2')).toBe(true);
          await child.whenSettled();
          await settledFrame(nested, one(ChildTwo).page);

          pressBack();
          await settledFrame(nested, c1.page);
          await waitUntil(() => child.entries.length === 1);
          expect(urls(child)).toEqual(['/c1']);
          expect(urls(root)).toEqual(['/p/a', '/tabs']);

          pressBack();
          await settledFrame(frame, numbered('a').page);
          await waitUntil(() => root.entries.length === 1);
          expect(urls(root)).toEqual(['/p/a']);
          await waitUntil(() => !manager.stacks.has(child));
          expect(tabs.destroyed).toBe(true);
        },
        SPEC_TIMEOUT,
      );

      it(
        'goes back on screen when the topmost frame is a hidden nested one',
        async () => {
          await setUp();
          await start('/p/a');
          expect(await router.navigateByUrl('/tabs')).toBe(true);
          await root.whenSettled();
          const tabs = one(TabsHostPage);
          const nested = tabs.nested.nativeElement;
          await waitUntil(() => childStack()?.entries.length === 1);
          const child = childStack();
          await child.whenSettled();
          await settledFrame(nested, one(ChildOne).page);
          expect(await router.navigateByUrl('/cover')).toBe(true);
          await root.whenSettled();
          expect(await child.router.navigateByUrl('/c2')).toBe(true);
          await child.whenSettled();
          expect(nested.isLoaded).toBe(false);
          expect(Frame.topmost()).toBe(nested);

          pressBack();
          await settledFrame(frame, tabs.page);
          await waitUntil(() => root.entries.length === 2);

          expect(urls(root)).toEqual(['/p/a', '/tabs']);
          expect(live(CoverPage)).toEqual([]);
          await settledFrame(nested, one(ChildTwo).page);
          expect(urls(child)).toEqual(['/c1', '/c2']);
          expect(pagesOf(nested)).toEqual(entryPages(child));
        },
        SPEC_TIMEOUT,
      );

      it(
        'survives modals closed before their frame has shown its first page',
        async () => {
          await setUp();
          await start();
          const home = one(HomePage);

          const single = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
          await firstValueFrom(single.afterOpened());
          const singleStack = layerRoots()[1];
          const singleClosed = firstValueFrom(single.afterClosed());
          single.close();
          await singleClosed;
          await waitUntil(() => !manager.stacks.has(singleStack));

          const first = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
          await firstValueFrom(first.afterOpened());
          const second = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
          await firstValueFrom(second.afterOpened());
          const [firstStack, secondStack] = layerRoots().slice(1);
          const firstClosed = firstValueFrom(first.afterClosed());
          first.close();
          await firstClosed;
          expect(layerRoots()).toEqual([root, secondStack]);
          const secondClosed = firstValueFrom(second.afterClosed());
          second.close();
          await secondClosed;
          await waitUntil(() => !manager.stacks.has(firstStack) && !manager.stacks.has(secondStack));
          await pause(1000);

          expect(layerRoots()).toEqual([root]);
          expect(manager.active).toBe(root);
          expect(urls(root)).toEqual(['/home']);
        },
        SPEC_TIMEOUT,
      );

      it(
        'follows two modals closed out of order',
        async () => {
          await setUp();
          await start();
          const home = one(HomePage);
          const first = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
          await firstValueFrom(first.afterOpened());
          await waitUntil(() => layerRoots().length === 2);
          const firstStack = layerRoots()[1];
          await firstStack.whenSettled();
          const [firstM1] = live(ModalOne);
          await settledFrame(firstM1.frame, firstM1.page);
          const second = home.dialog.open(ModalHost, { viewContainerRef: home.vcRef });
          await firstValueFrom(second.afterOpened());
          await waitUntil(() => layerRoots().length === 3);
          const secondStack = layerRoots()[2];
          await secondStack.whenSettled();
          const secondM1 = live(ModalOne).find((page) => page !== firstM1);
          await settledFrame(secondM1.frame, secondM1.page);
          expect(manager.active).toBe(secondStack);

          const closed = firstValueFrom(first.afterClosed());
          first.close();
          await closed;
          await waitUntil(() => !manager.stacks.has(firstStack));

          expect(topRootModalView()?.isLoaded).toBe(true);
          expect(layerRoots()).toEqual([root, secondStack]);
          expect(manager.active).toBe(secondStack);
          expect(urls(secondStack)).toEqual(['/m1']);

          const secondClosed = firstValueFrom(second.afterClosed());
          second.close();
          await secondClosed;
          await waitUntil(() => !manager.stacks.has(secondStack));
          expect(layerRoots()).toEqual([root]);
          expect(manager.active).toBe(root);
        },
        SPEC_TIMEOUT,
      );
    });
  }
});
