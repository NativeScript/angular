import {
  ChangeDetectorRef,
  ComponentRef,
  Directive,
  ElementRef,
  EnvironmentInjector,
  EventEmitter,
  HostAttributeToken,
  inject,
  Injector,
  Input,
  isDevMode,
  NgZone,
  OnDestroy,
  OnInit,
  Output,
  Type,
  ViewContainerRef,
} from '@angular/core';
import { ActivatedRoute, ChildrenOutletContexts, Data, PRIMARY_OUTLET, Router, Routes } from '@angular/router';
import {
  AndroidActivityBackPressedEventData,
  Application,
  Frame,
  isAndroid,
  NavigationEntry,
  Page,
  View,
} from '@nativescript/core';
import { DetachedLoader } from '../cdk/detached-loader';
import { NativeDialogRef } from '../cdk/dialog/dialog-ref';
import { PageService } from '../cdk/frame-page/page.service';
import { isKnownView, registerElement } from '../element-registry';
import { FrameService } from '../legacy/frame.service';
import { NSLocationStrategy } from '../legacy/router/ns-location-strategy';
import { ModalDialogParams } from '../legacy/directives/dialogs';
import { NSEmptyOutletComponent } from '../legacy/router/ns-empty-outlet.component';
import type { NavigationOptions } from '../legacy/router/ns-location-utils';
// Imported before the registration below so that legacy's own `registerElement` has already run.
import { DestructibleInjector, PageRoute, type PageRouterOutlet } from '../legacy/router/page-router-outlet';
import { INPUT_BINDER } from '../legacy/router/router-component-input-binder';
import { RouterExtensions } from '../legacy/router/router-extensions';
import { PAGE_FACTORY, PageFactory } from '../tokens';
import { ViewUtil } from '../view-util';
import { DIALOG_LAYER, Layer, NavigationManager } from './core/manager';
import { STACK_ROUTES } from './core/provide';
import { NativeOperation, StackEntry, StackOutletHost } from './core/model';
import { NavigationStack } from './core/stack';
import { StackRouterExtensions } from './router-extensions';

const SELECTED_INDEX_CHANGED = 'selectedIndexChanged';

if (!isKnownView('page-router-outlet')) {
  registerElement('page-router-outlet', () => Frame);
}

/**
 * How long a frame that is on screen may take to finish one transition before the outlet stops
 * waiting for it. Stock transitions take about 350 ms and custom ones rarely more than a second or
 * two; past this, the transition is not coming and waiting longer only stalls the stack.
 */
export const TRANSITION_TIMEOUT_MS = 10000;

/** The outlet showing each frame, so that a back press can be handed to the outlet of another frame. */
const outlets = new WeakMap<Frame, PageStackOutlet>();

/** The dialog each stack is shown in; absent or `null` for the window's own content. */
const presentedBy = new WeakMap<NavigationStack, unknown>();

/** The layer of each dialog, shared by all the outlets the dialog shows (tabs in a modal). */
const dialogLayers = new WeakMap<object, Layer>();

/** What tab views and similar containers have in common: items, one of them selected. */
interface ItemSelector extends View {
  selectedIndex: number;
  items: unknown[];
}

/** A page created for one entry of the stack, and what it takes to tear it down. */
interface PageRecord {
  readonly entry: StackEntry;
  readonly route: ActivatedRoute;
  readonly page: Page;
  readonly componentRef: ComponentRef<unknown>;
  readonly loaderRef: ComponentRef<DetachedLoader>;
  /** The frame has been asked to show the page and has not shown it yet. */
  navigating: boolean;
  /** The frame has held the page at some point; only such pages can be removed natively. */
  presented: boolean;
  disposed: boolean;
}

/**
 * Shows one frame of a navigation stack in a NativeScript `Frame`: every entry of that frame is a
 * `Page` of the native frame, created when the entry is and kept alive while it is covered.
 *
 * The outlet shows the application's root stack when it is not inside a page of another stack, the
 * root stack has no outlet yet, and it has neither `[routes]` nor a `name`. An outlet without a name,
 * `[routes]` or routes provided with `provideStackRoutes`, inside a page and not in a dialog opened
 * from that page, is a frame of the page's own stack: the stack's router navigates it, and pages
 * below the page are shown in it (`initialUrl` is not used). Any other outlet creates a stack of its
 * own (a modal, a tab) from `[routes]`, from provided routes or from the route set registered under
 * its `name`, navigates it to `initialUrl`, and destroys it when the outlet is destroyed.
 *
 * @experimental
 */
@Directive({
  // eslint-disable-next-line @angular-eslint/directive-selector
  selector: 'page-router-outlet',
  standalone: true,
})
export class PageStackOutlet implements OnInit, OnDestroy, StackOutletHost {
  /** The routes of this outlet's own stack. */
  @Input() routes: Routes | undefined;
  /** Where this outlet's own stack starts. Not used when the outlet shows the root stack. */
  @Input() initialUrl = '';

  // eslint-disable-next-line @angular-eslint/no-output-rename
  @Output('activate') activateEvents = new EventEmitter<unknown>();
  // eslint-disable-next-line @angular-eslint/no-output-rename
  @Output('deactivate') deactivateEvents = new EventEmitter<unknown>();
  attachEvents = new EventEmitter<unknown>();
  detachEvents = new EventEmitter<unknown>();

  readonly supportsBindingToComponentInputs = true;

  private readonly location = inject(ViewContainerRef);
  private readonly injector = inject(Injector);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly pageFactory = inject<PageFactory>(PAGE_FACTORY);
  private readonly viewUtil = inject(ViewUtil);
  private readonly ngZone = inject(NgZone);
  private readonly inputBinder = inject(INPUT_BINDER, { optional: true });
  private readonly frame: Frame = inject(ElementRef).nativeElement;
  private readonly manager: NavigationManager;
  private readonly name = inject(new HostAttributeToken('name'), { optional: true });
  /** The stack of the page this outlet is in, if any. */
  private readonly hostStack = inject(NavigationStack, { optional: true });
  private readonly hostEntry = inject(StackEntry, { optional: true });
  /** The dialog this outlet is declared in, if any. */
  private readonly dialog: unknown =
    inject(NativeDialogRef, { optional: true }) ?? inject(ModalDialogParams, { optional: true }) ?? null;
  private readonly dialogLayer = inject(DIALOG_LAYER, { optional: true });
  private readonly providedRoutes = inject(STACK_ROUTES, { optional: true });
  /** The contexts the page this outlet is in gives its outlets. */
  private readonly pageContexts = inject(ChildrenOutletContexts, { optional: true });
  private stack: NavigationStack | null = null;
  private contexts: ChildrenOutletContexts | null = null;
  private ownsStack = false;
  /** Set when this outlet shows the frame inside a page of {@link hostStack}, not a stack of its own. */
  private frameHost: StackEntry | null = null;

  /** The live page of each entry. */
  private readonly records = new Map<StackEntry, PageRecord>();
  /** Pages deactivated while still in the frame, destroyed once the frame no longer holds them. */
  private readonly leaving = new Set<PageRecord>();
  private current: PageRecord | null = null;
  /** Settles every wait for a native transition, so that a destroyed outlet never stalls the stack. */
  private readonly waits = new Set<() => void>();
  private destroyed = false;

  constructor() {
    const manager = inject(NavigationManager, { optional: true });
    if (!manager) {
      throw new Error(
        'NativeScript router: PageStackOutlet needs provideExperimentalNativeScriptRouter() in the application providers.',
      );
    }
    this.manager = manager;
    this.setActionBarVisibility(inject(new HostAttributeToken('actionBarVisibility'), { optional: true }));
    this.frame.on(Frame.navigatedToEvent, this.onFrameNavigatedTo);
    outlets.set(this.frame, this);
    if (isAndroid) {
      Application.android.on(Application.android.activityBackPressedEvent, this.onBackPressed);
    }
  }

  get isActivated(): boolean {
    return this.current !== null;
  }

  get component(): object | null {
    return (this.current?.componentRef.instance as object) ?? null;
  }

  get activatedComponentRef(): ComponentRef<unknown> | null {
    return this.current?.componentRef ?? null;
  }

  get activatedRoute(): ActivatedRoute | null {
    return this.current?.route ?? null;
  }

  get activatedRouteData(): Data {
    return this.current?.route.snapshot.data ?? {};
  }

  ngOnInit(): void {
    const name = this.name && this.name !== PRIMARY_OUTLET ? this.name : null;
    const named = name !== null;
    const root = this.manager.root;
    // A stack is embedded in the page it is declared in, unless a dialog sits between the two: then
    // it is that dialog's own layer, although it can still see the page that opened the dialog.
    const embedded = !!this.hostStack && !!this.hostEntry && (presentedBy.get(this.hostStack) ?? null) === this.dialog;
    if (embedded && !named && !this.routes && !this.providedRoutes && this.hostStack && this.hostEntry) {
      this.stack = this.hostStack;
      this.frameHost = this.hostEntry;
      // The stack can activate the frame's first page before it hands the contexts back; the page this
      // outlet is in provides the same ones.
      this.contexts = this.pageContexts;
      this.contexts = this.hostStack.attachChildFrame(this.hostEntry, this);
      return;
    }
    if (!this.hostStack && !root.hasOutlet && !this.routes && !this.providedRoutes && !named) {
      this.stack = root;
    } else {
      const host = embedded && this.hostEntry ? this.hostEntry : undefined;
      const declared =
        this.routes ?? this.providedRoutes ?? (name !== null ? this.manager.routesFor(name, host) : undefined);
      const routes = declared && withoutEmptyOutlets(declared);
      if (!routes) {
        throw new Error(
          named
            ? `NativeScript router: this page-router-outlet ('${name}') shows a stack of its own, but it has no routes. ` +
              'Register them with provideRouteSet(name, routes), declare them in the routes of the page it is in with outlet: name, bind them with [routes], or provide them in the component with provideStackRoutes(routes).'
            : 'NativeScript router: this page-router-outlet shows a stack of its own, because the root stack already has an outlet and it is not inside a page (or it is in a dialog), but it has no routes. ' +
              "Bind them with [routes] or provide them in the component with provideStackRoutes(routes). An unnamed outlet without routes inside a page is a frame of that page's stack.",
        );
      }
      this.stack = this.manager.createStack({
        routes,
        name: name ?? undefined,
        host,
        layer: host ? undefined : this.layer(),
      });
      this.ownsStack = true;
    }
    presentedBy.set(this.stack, this.dialog);
    this.contexts = this.stack.injector.get(ChildrenOutletContexts);
    this.stack.attachOutlet(this);
    this.frame.on(View.loadedEvent, this.followSelection);
    if (this.frame.isLoaded) {
      this.followSelection();
    }
    if (this.ownsStack) {
      this.stack.start(this.initialUrl).catch((error) => {
        console.error(`NativeScript router: the initial navigation of stack '${this.stack?.id}' failed.`, error);
      });
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (isAndroid) {
      runPendingFragmentTransaction(this.frame);
    }
    this.frame.off(Frame.navigatedToEvent, this.onFrameNavigatedTo);
    this.frame.off(View.loadedEvent, this.followSelection);
    this.selection?.selector.off(SELECTED_INDEX_CHANGED, this.onSelectedIndexChanged);
    this.selection = null;
    if (outlets.get(this.frame) === this) {
      outlets.delete(this.frame);
    }
    if (isAndroid) {
      Application.android.off(Application.android.activityBackPressedEvent, this.onBackPressed);
    }
    for (const settle of [...this.waits]) {
      settle();
    }
    if (this.stack) {
      if (this.frameHost) {
        this.stack.detachChildFrame(this);
      } else if (this.ownsStack) {
        this.manager.destroyStack(this.stack);
      } else {
        this.stack.detachOutlet(this);
      }
    }
    const shown = this.current;
    this.current = null;
    this.unbindInputs();
    for (const record of [...this.records.values(), ...this.leaving]) {
      this.dispose(record);
    }
    if (shown) {
      this.deactivateEvents.emit(shown.componentRef.instance);
    }
  }

  activateWith(route: ActivatedRoute, environmentInjector: EnvironmentInjector | null): void {
    const stack = this.requireStack();
    if (this.current) {
      throw new Error('NativeScript router: cannot activate an already activated outlet.');
    }
    const entry = stack.activatingIn(this);
    if (!entry) {
      throw new Error('NativeScript router: the stack did not say which entry is being activated.');
    }

    // A navigation that failed after deactivating the page shown puts that same page back.
    const revived = [...this.leaving].find((record) => record.entry === entry && record.route === route);
    if (revived) {
      this.leaving.delete(revived);
      this.records.set(entry, revived);
      this.current = revived;
      this.bindInputs();
      this.activateEvents.emit(revived.componentRef.instance);
      return;
    }
    const stale = this.records.get(entry);
    if (stale) {
      this.dispose(stale);
    }

    const component = (route.snapshot.component ?? route.routeConfig?.component) as Type<unknown>;
    const page = this.pageFactory({ isNavigation: true, componentType: component });
    const pageInjector = Injector.create({
      providers: [
        { provide: Page, useValue: page },
        { provide: Frame, useValue: this.frame },
        { provide: ActivatedRoute, useValue: route },
        { provide: PageRoute, useValue: new PageRoute(route) },
        {
          provide: ChildrenOutletContexts,
          useValue: this.requireContexts().getOrCreateContext(PRIMARY_OUTLET).children,
        },
        { provide: Router, useValue: stack.router },
        { provide: NavigationStack, useValue: stack },
        { provide: StackEntry, useValue: entry },
        // Routes provided for this outlet are not meant for the outlets inside the pages it shows.
        { provide: STACK_ROUTES, useValue: null },
        {
          provide: RouterExtensions,
          useFactory: () =>
            new StackRouterExtensions(
              this.manager,
              stack,
              this.injector.get(NSLocationStrategy),
              this.injector.get(FrameService),
            ),
        },
        { provide: PageService, useClass: PageService },
      ],
      parent: this.location.injector,
    });
    const injector = new DestructibleInjector(new Set([PageService]), pageInjector);
    const loaderRef = this.location.createComponent(DetachedLoader, {
      index: this.location.length,
      injector,
      environmentInjector: environmentInjector ?? stack.injector,
    });
    loaderRef.onDestroy(() => injector.destroy());
    this.changeDetector.markForCheck();

    let record: PageRecord;
    try {
      const componentRef = loaderRef.instance.loadComponentInLocation(component);
      record = {
        entry,
        route,
        page,
        componentRef,
        loaderRef,
        navigating: false,
        presented: false,
        disposed: false,
      };
      this.current = record;
      // Inputs are bound before the first change detection, as the stock outlet does.
      this.bindInputs();
      componentRef.changeDetectorRef.detectChanges();
      const view = componentRef.location.nativeElement;
      this.viewUtil.removeChild(view.parent, view);
      this.viewUtil.appendChild(page, view);
    } catch (error) {
      this.unbindInputs();
      this.current = null;
      loaderRef.destroy();
      throw error;
    }

    // The stack destroys the components of covered entries it drops without going through the outlet,
    // and Angular destroys them with the outlet's view. The loader goes later: destroying it now would
    // take a view out of the container Angular may be tearing down.
    record.componentRef.onDestroy(() => {
      if (this.forget(record)) {
        queueMicrotask(() => {
          if (!record.loaderRef.hostView.destroyed) {
            record.loaderRef.destroy();
          }
        });
      }
    });
    this.records.set(entry, record);
    this.activateEvents.emit(record.componentRef.instance);
  }

  deactivate(): void {
    const record = this.current;
    if (!record) {
      return;
    }
    this.unbindInputs();
    this.current = null;
    const instance = record.componentRef.instance;
    if (!this.destroyed && this.inFrame(record)) {
      // Router-initiated removals deactivate before the native transition runs; destroying now would
      // blank the page while it animates away.
      this.retire(record);
    } else {
      this.dispose(record);
    }
    this.deactivateEvents.emit(instance);
  }

  detach(): ComponentRef<unknown> {
    const record = this.current;
    if (!record) {
      throw new Error('NativeScript router: cannot detach, the outlet is not activated.');
    }
    this.unbindInputs();
    this.current = null;
    record.componentRef.hostView.detach();
    this.detachEvents.emit(record.componentRef.instance);
    return record.componentRef;
  }

  attach(ref: ComponentRef<unknown>, route: ActivatedRoute): void {
    const record = [...this.records.values()].find((candidate) => candidate.componentRef === ref);
    if (!record) {
      if (ref.hostView.destroyed) {
        // Detached by an outlet that showed this stack before this one; its pages went with it.
        this.activateWith(route, null);
        return;
      }
      throw new Error('NativeScript router: cannot attach a page this outlet did not create.');
    }
    if (record.route !== route) {
      throw new Error('NativeScript router: a page was re-attached with a route it was not created for.');
    }
    this.current = record;
    ref.hostView.markForCheck();
    ref.changeDetectorRef.reattach();
    this.bindInputs();
    this.attachEvents.emit(ref.instance);
  }

  async perform(operation: NativeOperation): Promise<void> {
    if (this.destroyed) {
      return;
    }
    switch (operation.kind) {
      case 'push':
        await this.navigateTo(operation.entry, operation.kind, []);
        break;
      case 'replace':
      case 'reset':
        await this.navigateTo(operation.entry, operation.kind, operation.removed);
        break;
      case 'pop':
        await this.goBackTo(operation.to);
        break;
    }
    if (operation.kind !== 'push') {
      for (const entry of operation.removed) {
        this.release(entry);
      }
    }
  }

  private async navigateTo(
    entry: StackEntry,
    kind: 'push' | 'replace' | 'reset',
    removed: readonly StackEntry[],
  ): Promise<void> {
    const record = this.records.get(entry);
    // No page: the entry was committed before this outlet existed, or left the stack before its turn.
    if (!record || !this.entries().includes(entry) || this.frame.currentPage === record.page) {
      return;
    }
    const offScreen = this.offScreen();
    const navigation = this.navigationEntry(record, kind === 'reset', offScreen);
    const shown = this.shown(record);
    // The replaced entry may never have reached the frame, and then the page shown is one to keep.
    // Asked of its page rather than of `currentPage`, which is stale while the frame is behind.
    const replaced = kind === 'replace' ? this.recordOf(removed[0]) : undefined;
    if (replaced && this.inFrame(replaced)) {
      if (this.frame.currentEntry) {
        this.frame.replacePage(navigation);
      } else {
        // `replacePage` needs a page the frame already shows.
        this.frame.navigate({ ...navigation, clearHistory: this.entries().length === 1 });
      }
    } else {
      this.frame.navigate(navigation);
    }
    await this.settled(shown, offScreen);
  }

  private async goBackTo(entry: StackEntry): Promise<void> {
    const record = this.records.get(entry);
    if (this.destroyed || !record) {
      return;
    }
    const offScreen = this.offScreen();
    if (this.behind()) {
      // The frame has not applied earlier operations yet (it is off screen, or a transition was given
      // up on), so the page to return to may not be in its back stack yet. A stack pops one page at a
      // time: going back one step from where the pending navigations leave the frame reaches it.
      const shown = this.shown(record);
      this.frame.goBack();
      await this.settled(shown, offScreen);
      return;
    }
    if (this.frame.currentPage === record.page) {
      return;
    }
    const target = this.frame.backStack.find((candidate) => candidate.resolvedPage === record.page);
    const shown = this.shown(record);
    if (target && this.frame.canGoBack()) {
      this.frame.goBack(target);
    } else if (this.frame.currentPage) {
      // The page was created after its entry was covered, so the frame never held it.
      this.frame.replacePage(this.navigationEntry(record, false, offScreen));
    } else {
      this.frame.navigate(this.navigationEntry(record, false, offScreen));
    }
    await this.settled(shown, offScreen);
  }

  /**
   * A frame that is not loaded holds navigations until it is loaded again, and applies them in
   * order. Nothing is visible to wait for, so the next operation is handed over straight away.
   */
  private settled(shown: Promise<void>, offScreen: boolean): Promise<void> {
    return offScreen ? Promise.resolve() : shown;
  }

  /**
   * Nothing this frame does now is seen: it is not loaded (its page is covered by another page), or
   * its stack is under another layer (a modal). On iOS, a frame under a modal does not finish a
   * transition until the modal is gone.
   */
  private offScreen(): boolean {
    return !this.frame.isLoaded || (!!this.stack && this.manager.isCovered(this.stack));
  }

  /** Whether the frame has been asked to show a page it has not shown yet. */
  private behind(): boolean {
    return [...this.records.values(), ...this.leaving].some((record) => record.navigating);
  }

  private recordOf(entry: StackEntry | undefined): PageRecord | undefined {
    return entry && (this.records.get(entry) ?? [...this.leaving].find((record) => record.entry === entry));
  }

  private navigationEntry(record: PageRecord, clearHistory: boolean, offScreen: boolean): NavigationEntry {
    const options: NavigationOptions = record.entry.steps[0].extras;
    const page = record.page;
    // Every field is set: `replacePage` merges the new entry into the one it replaces.
    return {
      create: () => page,
      context: { activatedRoute: record.route },
      clearHistory,
      // Nobody saw the state before an operation applied while the frame was off screen.
      animated: offScreen ? false : options.animated,
      transition: offScreen ? undefined : options.transition,
    };
  }

  /**
   * Resolves when the frame has shown the page, when this outlet is destroyed, or when the frame has
   * spent {@link TRANSITION_TIMEOUT_MS} loaded without showing it. Time the frame spends unloaded
   * does not count: it holds its navigations until it is loaded again.
   */
  private shown(record: PageRecord): Promise<void> {
    record.navigating = true;
    return new Promise<void>((resolve) => {
      let remaining = TRANSITION_TIMEOUT_MS;
      let startedAt = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const run = () => {
        if (timer === undefined) {
          startedAt = Date.now();
          timer = this.ngZone.runOutsideAngular(() => setTimeout(giveUp, remaining));
        }
      };
      const pause = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
          remaining -= Date.now() - startedAt;
        }
      };
      const stopWatching = () => {
        pause();
        this.frame.off(View.loadedEvent, run);
        this.frame.off(View.unloadedEvent, pause);
      };
      const giveUp = () => {
        timer = undefined;
        stopWatching();
        if (isDevMode()) {
          console.warn(
            `NativeScript router: the frame did not finish showing '${this.stack?.router.serializeUrl(record.entry.url)}' within ${TRANSITION_TIMEOUT_MS} ms. Later navigations of stack '${this.stack?.id}' no longer wait for it.`,
          );
        }
        // The page listener stays: when the transition does finish, the page is known to be shown.
        this.ngZone.run(() => resolve());
      };
      const settle = () => {
        stopWatching();
        record.page.off(Page.navigatedToEvent, settle);
        this.waits.delete(settle);
        record.navigating = false;
        resolve();
      };
      this.waits.add(settle);
      record.page.on(Page.navigatedToEvent, settle);
      this.frame.on(View.loadedEvent, run);
      this.frame.on(View.unloadedEvent, pause);
      // Operations performed off screen are not waited for, so there is nothing to give up on.
      if (!this.offScreen()) {
        run();
      }
    });
  }

  /** Whether the frame holds the page or has been asked to show it. */
  private inFrame(record: PageRecord): boolean {
    return (
      record.navigating ||
      this.frame.currentPage === record.page ||
      this.frame.backStack.some((backstackEntry) => backstackEntry.resolvedPage === record.page)
    );
  }

  /** Keeps a page that has left the stack until the frame lets go of it. */
  private retire(record: PageRecord): void {
    if (this.records.get(record.entry) === record) {
      this.records.delete(record.entry);
    }
    this.leaving.add(record);
  }

  private release(entry: StackEntry): void {
    const record = this.recordOf(entry);
    if (!record || record === this.current) {
      return;
    }
    if (this.inFrame(record)) {
      this.retire(record);
    } else {
      this.dispose(record);
    }
  }

  private dispose(record: PageRecord): void {
    if (this.forget(record)) {
      record.componentRef.destroy();
      record.loaderRef.destroy();
    }
  }

  /** Drops the outlet's bookkeeping for a page; false when that was done already. */
  private forget(record: PageRecord): boolean {
    if (record.disposed) {
      return false;
    }
    record.disposed = true;
    this.leaving.delete(record);
    if (this.records.get(record.entry) === record) {
      this.records.delete(record.entry);
    }
    if (this.current === record) {
      this.unbindInputs();
      this.current = null;
    }
    return true;
  }

  private bindInputs(): void {
    this.inputBinder?.bindActivatedRouteToOutletComponent(this as unknown as PageRouterOutlet);
  }

  private unbindInputs(): void {
    this.inputBinder?.unsubscribeFromRouteData(this as unknown as PageRouterOutlet);
  }

  /**
   * The layer for a stack that is not in a page: the dialog's, shared by every outlet of that
   * dialog, or else the window's content.
   */
  private layer(): Layer | undefined {
    const dialog = this.dialog as object | null;
    if (!dialog) {
      return this.manager.root.layer ?? undefined;
    }
    if (this.dialogLayer) {
      return this.dialogLayer;
    }
    // A dialog that was not opened through the dialog services: its layer lives as long as its stacks.
    let layer = dialogLayers.get(dialog);
    if (!layer || !this.manager.layers.includes(layer)) {
      layer = this.manager.addLayer(false);
      dialogLayers.set(dialog, layer);
    }
    return layer;
  }

  /** The tab view (or similar container) this outlet is in, and the index of its item. */
  private selection: { selector: ItemSelector; index: number } | null = null;

  /**
   * An outlet inside an item of a tab view makes its stack the selected one whenever that item is.
   * Looked up once the frame is loaded, when its parents are known.
   */
  private readonly followSelection = () => {
    if (this.selection || !this.stack) {
      return;
    }
    let child: View = this.frame;
    for (let current = this.frame.parent as View | null; current; child = current, current = current.parent as View) {
      const candidate = current as Partial<ItemSelector>;
      if (typeof candidate.selectedIndex !== 'number' || !Array.isArray(candidate.items)) {
        continue;
      }
      const index = candidate.items.findIndex((item) => {
        const holder = item as { view?: View; content?: View } | null;
        return item === child || holder?.view === child || holder?.content === child;
      });
      if (index >= 0) {
        this.selection = { selector: current as ItemSelector, index };
        current.on(SELECTED_INDEX_CHANGED, this.onSelectedIndexChanged);
        this.onSelectedIndexChanged();
        return;
      }
    }
  };

  private readonly onSelectedIndexChanged = () => {
    const stack = this.stack;
    if (!this.destroyed && stack && this.selection && this.selection.selector.selectedIndex === this.selection.index) {
      this.ngZone.run(() => this.manager.select(stack));
    }
  };

  /**
   * Follows the frame after every transition: entries whose page the frame held and no longer holds
   * were removed natively. Pops the router performed itself find nothing to report, because the
   * stack has already dropped those entries.
   */
  private readonly onFrameNavigatedTo = () => {
    const stack = this.stack;
    if (this.destroyed || !stack) {
      return;
    }
    this.ngZone.run(() => {
      const held = new Set<Page>(this.frame.backStack.map((backstackEntry) => backstackEntry.resolvedPage));
      if (this.frame.currentPage) {
        held.add(this.frame.currentPage);
      }
      for (const record of this.records.values()) {
        if (held.has(record.page)) {
          record.presented = true;
        }
      }
      const removed = this.entries().filter((entry) => {
        const record = this.records.get(entry);
        return !!record && record.presented && !record.navigating && !held.has(record.page);
      });
      if (removed.length > 0) {
        stack.nativeRemoved(removed.reverse());
      }
      for (const record of [...this.leaving]) {
        if (!record.navigating && !held.has(record.page)) {
          this.dispose(record);
        }
      }
    });
  };

  /**
   * Android lets a back press be refused before anything native happens. Every outlet hears the
   * press; only the one whose frame is about to go back answers.
   */
  private readonly onBackPressed = (args: AndroidActivityBackPressedEventData) => {
    if (this.destroyed || !this.stack || args.cancel || frameGoingBack(args) !== this.frame) {
      return;
    }
    if (args.object instanceof View) {
      // A dialog's back press: on Android 13+ core dismisses the dialog without asking the frames
      // inside it. The frame shown in the dialog goes back first; at its root the dialog closes.
      if (isInside(this.frame, args.object)) {
        args.cancel = true;
        if (this.allowsNativePop()) {
          this.frame.goBack();
        }
      }
      return;
    }
    if (!this.frame.isLoaded) {
      // Core picked this frame because a navigation while it was covered made it the topmost one,
      // but the user is looking at another frame: go back there instead.
      const visible = visibleFrameGoingBack();
      if (visible) {
        args.cancel = true;
        const outlet = outlets.get(visible);
        if (!outlet || outlet.allowsNativePop()) {
          visible.goBack();
        }
      }
      return;
    }
    if (!this.allowsNativePop()) {
      args.cancel = true;
    }
  };

  private allowsNativePop(): boolean {
    const stack = this.stack;
    return !stack || this.entries().length === 0 || this.ngZone.run(() => stack.canNativePop(this));
  }

  /**
   * The entries of the frame this outlet shows. None once the page hosting the frame has left its
   * stack or the frame was replaced, so that what this outlet still holds is never taken for pages of
   * the stack's own frame.
   */
  private entries(): readonly StackEntry[] {
    const stack = this.stack;
    if (!stack || (this.frameHost && this.frameHost.childFrame !== this)) {
      return [];
    }
    return stack.entriesIn(this);
  }

  private requireStack(): NavigationStack {
    if (!this.stack) {
      throw new Error('NativeScript router: the outlet is used before it was initialised.');
    }
    return this.stack;
  }

  private requireContexts(): ChildrenOutletContexts {
    if (!this.contexts) {
      throw new Error('NativeScript router: the outlet is used before it was initialised.');
    }
    return this.contexts;
  }

  private setActionBarVisibility(visibility: string | null): void {
    this.frame.actionBarVisibility = visibility === 'always' || visibility === 'never' ? visibility : 'auto';
  }
}

/**
 * Legacy configs give named outlet routes the `NSEmptyOutletComponent` stand-in so that Angular has
 * something to render the outlet's children in. A stack renders them itself, and the stand-in would
 * only add a page with a frame of its own.
 */
function withoutEmptyOutlets(routes: Routes): Routes {
  return routes.map((route) => {
    const children = route.children && withoutEmptyOutlets(route.children);
    if (route.component !== NSEmptyOutletComponent) {
      return children ? { ...route, children } : route;
    }
    const { component: _standIn, ...rest } = route;
    return children ? { ...rest, children } : rest;
  });
}

/**
 * On Android a frame shows a page through a fragment transaction that core commits asynchronously into
 * the frame's own view. If the frame leaves the view tree before that transaction runs (a dialog
 * closed right after it opened), the fragment manager later fails to find the container and the app
 * crashes ("No view found for id"). Runs it while the frame is still attached.
 */
function runPendingFragmentTransaction(frame: Frame): void {
  const fragment = (
    frame as unknown as { _executingContext?: { entry?: { fragment?: androidx.fragment.app.Fragment } } }
  )._executingContext?.entry?.fragment;
  if (!fragment || fragment.isAdded()) {
    return;
  }
  try {
    const manager = fragment.getParentFragmentManager();
    if (!manager.isDestroyed()) {
      manager.executePendingTransactions();
    }
  } catch {
    // Not associated with a manager yet, or the manager is busy: nothing can be run now.
  }
}

function isInside(view: View, ancestor: View): boolean {
  for (let current = view.parent; current; current = current.parent) {
    if (current === ancestor) {
      return true;
    }
  }
  return false;
}

/** The innermost frame on screen that can go back. */
function visibleFrameGoingBack(): Frame | undefined {
  const frames = Frame._stack();
  for (let index = frames.length - 1; index >= 0; index--) {
    if (frames[index].isLoaded && frames[index].canGoBack()) {
      return frames[index];
    }
  }
  return undefined;
}

/**
 * The frame that `@nativescript/core` is about to send back for this press: the topmost frame if it
 * can go back; for the activity's back press, otherwise the nearest ancestor frame that can. A press
 * inside a modal only ever reaches the topmost frame (`View.onBackPressed`).
 */
function frameGoingBack(args: AndroidActivityBackPressedEventData): Frame | undefined {
  const top = Frame.topmost();
  if (!top || top.canGoBack()) {
    return top;
  }
  if (args.object instanceof View) {
    return undefined;
  }
  let view = top.parent;
  while (view) {
    if (view instanceof Frame && view.canGoBack()) {
      return view;
    }
    view = view.parent;
  }
  return undefined;
}
