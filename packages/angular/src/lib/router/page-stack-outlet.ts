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
  NgZone,
  OnDestroy,
  OnInit,
  Output,
  Type,
  ViewContainerRef,
} from '@angular/core';
import { ActivatedRoute, ChildrenOutletContexts, Data, PRIMARY_OUTLET, Router } from '@angular/router';
import {
  AndroidActivityBackPressedEventData,
  Application,
  Frame,
  isAndroid,
  NavigationEntry,
  Page,
} from '@nativescript/core';
import { DetachedLoader } from '../cdk/detached-loader';
import { PageService } from '../cdk/frame-page/page.service';
import { isKnownView, registerElement } from '../element-registry';
// Imported before the registration below so that legacy's own `registerElement` has already run.
import { DestructibleInjector, PageRoute } from '../legacy/router/page-router-outlet';
import type { NavigationOptions } from '../legacy/router/ns-location-utils';
import { PAGE_FACTORY, PageFactory } from '../tokens';
import { ViewUtil } from '../view-util';
import { NavigationManager } from './core/manager';
import { NativeOperation, StackEntry, StackOutletHost } from './core/model';
import { NavigationStack } from './core/stack';

if (!isKnownView('page-router-outlet')) {
  registerElement('page-router-outlet', () => Frame);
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
 * The outlet of the application's root stack, shown in a NativeScript `Frame`: every entry of the
 * stack is a `Page` of the frame, created when the entry is and kept alive while it is covered.
 *
 * Only the root outlet is supported: no named outlets, no outlets inside a page.
 *
 * @experimental
 */
@Directive({
  // eslint-disable-next-line @angular-eslint/directive-selector
  selector: 'page-router-outlet',
  standalone: true,
})
export class PageStackOutlet implements OnInit, OnDestroy, StackOutletHost {
  // eslint-disable-next-line @angular-eslint/no-output-rename
  @Output('activate') activateEvents = new EventEmitter<unknown>();
  // eslint-disable-next-line @angular-eslint/no-output-rename
  @Output('deactivate') deactivateEvents = new EventEmitter<unknown>();
  attachEvents = new EventEmitter<unknown>();
  detachEvents = new EventEmitter<unknown>();

  private readonly location = inject(ViewContainerRef);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly pageFactory = inject<PageFactory>(PAGE_FACTORY);
  private readonly viewUtil = inject(ViewUtil);
  private readonly ngZone = inject(NgZone);
  private readonly frame: Frame = inject(ElementRef).nativeElement;
  private readonly stack: NavigationStack;
  private readonly contexts: ChildrenOutletContexts;

  /** The live page of each entry. */
  private readonly records = new Map<StackEntry, PageRecord>();
  /** Pages deactivated while still on screen, destroyed once the frame no longer holds them. */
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
    const name = inject(new HostAttributeToken('name'), { optional: true });
    if (name && name !== PRIMARY_OUTLET) {
      throw new Error(
        `NativeScript router: named outlets ('${name}') are not supported by the experimental router yet.`,
      );
    }
    this.stack = manager.root;
    this.contexts = this.stack.injector.get(ChildrenOutletContexts);
    this.setActionBarVisibility(inject(new HostAttributeToken('actionBarVisibility'), { optional: true }));
    this.frame.on(Frame.navigatedToEvent, this.onFrameNavigatedTo);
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

  get activatedRoute(): ActivatedRoute | null {
    return this.current?.route ?? null;
  }

  get activatedRouteData(): Data {
    return this.current?.route.snapshot.data ?? {};
  }

  ngOnInit(): void {
    if (this.contexts.getContext(PRIMARY_OUTLET)?.outlet) {
      throw new Error(
        'NativeScript router: the root stack already has an outlet. Nested and child page-router-outlets are not supported by the experimental router yet.',
      );
    }
    this.stack.attachOutlet(this);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.frame.off(Frame.navigatedToEvent, this.onFrameNavigatedTo);
    if (isAndroid) {
      Application.android.off(Application.android.activityBackPressedEvent, this.onBackPressed);
    }
    for (const settle of [...this.waits]) {
      settle();
    }
    if (this.contexts.getContext(PRIMARY_OUTLET)?.outlet === this) {
      this.contexts.onChildOutletDestroyed(PRIMARY_OUTLET);
    }
    const shown = this.current;
    this.current = null;
    for (const record of [...this.records.values(), ...this.leaving]) {
      this.dispose(record);
    }
    if (shown) {
      this.deactivateEvents.emit(shown.componentRef.instance);
    }
  }

  activateWith(route: ActivatedRoute, environmentInjector: EnvironmentInjector | null): void {
    if (this.current) {
      throw new Error('NativeScript router: cannot activate an already activated outlet.');
    }
    const entry = this.stack.activating;
    if (!entry) {
      throw new Error('NativeScript router: the stack did not say which entry is being activated.');
    }

    // A navigation that failed after deactivating the page shown puts that same page back.
    const revived = [...this.leaving].find((record) => record.entry === entry && record.route === route);
    if (revived) {
      this.leaving.delete(revived);
      this.records.set(entry, revived);
      this.current = revived;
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
        { provide: ChildrenOutletContexts, useValue: this.contexts.getOrCreateContext(PRIMARY_OUTLET).children },
        { provide: Router, useValue: this.stack.router },
        { provide: NavigationStack, useValue: this.stack },
        { provide: StackEntry, useValue: entry },
        { provide: PageService, useClass: PageService },
      ],
      parent: this.location.injector,
    });
    const injector = new DestructibleInjector(new Set([PageService]), pageInjector);
    const loaderRef = this.location.createComponent(DetachedLoader, {
      index: this.location.length,
      injector,
      environmentInjector: environmentInjector ?? this.stack.injector,
    });
    loaderRef.onDestroy(() => injector.destroy());
    this.changeDetector.markForCheck();

    let componentRef: ComponentRef<unknown>;
    try {
      componentRef = loaderRef.instance.loadComponentInLocation(component);
      componentRef.changeDetectorRef.detectChanges();
      const view = componentRef.location.nativeElement;
      this.viewUtil.removeChild(view.parent, view);
      this.viewUtil.appendChild(page, view);
    } catch (error) {
      loaderRef.destroy();
      throw error;
    }

    const record: PageRecord = {
      entry,
      route,
      page,
      componentRef,
      loaderRef,
      navigating: false,
      presented: false,
      disposed: false,
    };
    // The stack destroys the components of covered entries it drops without going through the outlet.
    componentRef.onDestroy(() => this.dispose(record));
    this.records.set(entry, record);
    this.current = record;
    this.activateEvents.emit(componentRef.instance);
  }

  deactivate(): void {
    const record = this.current;
    if (!record) {
      return;
    }
    this.current = null;
    const instance = record.componentRef.instance;
    if (record.navigating || this.frame.currentPage === record.page) {
      // Router-initiated removals deactivate before the native transition runs; destroying now would
      // blank the page while it animates away.
      if (this.records.get(record.entry) === record) {
        this.records.delete(record.entry);
      }
      this.leaving.add(record);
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
    this.current = null;
    record.componentRef.hostView.detach();
    this.detachEvents.emit(record.componentRef.instance);
    return record.componentRef;
  }

  attach(ref: ComponentRef<unknown>, route: ActivatedRoute): void {
    const record = [...this.records.values()].find((candidate) => candidate.componentRef === ref);
    if (!record) {
      throw new Error('NativeScript router: cannot attach a page this outlet did not create.');
    }
    if (record.route !== route) {
      throw new Error('NativeScript router: a page was re-attached with a route it was not created for.');
    }
    this.current = record;
    ref.hostView.markForCheck();
    ref.changeDetectorRef.reattach();
    this.attachEvents.emit(ref.instance);
  }

  async perform(operation: NativeOperation): Promise<void> {
    if (this.destroyed) {
      return;
    }
    switch (operation.kind) {
      case 'push':
      case 'replace':
      case 'reset':
        await this.navigateTo(operation.entry, operation.kind);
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

  private async navigateTo(entry: StackEntry, kind: 'push' | 'replace' | 'reset'): Promise<void> {
    const record = this.records.get(entry);
    // No page: the entry was committed before this outlet existed, or left the stack before its turn.
    if (!record || !this.stack.entries.includes(entry) || this.frame.currentPage === record.page) {
      return;
    }
    const navigation = this.navigationEntry(record, kind === 'reset');
    const shown = this.shown(record);
    // The replaced entry may never have reached the frame, and then the page shown is one to keep.
    if (kind === 'replace' && this.showsRemovedEntry()) {
      this.frame.replacePage(navigation);
    } else {
      this.frame.navigate(navigation);
    }
    await shown;
  }

  private async goBackTo(entry: StackEntry): Promise<void> {
    const record = this.records.get(entry);
    if (this.destroyed || !record || this.frame.currentPage === record.page) {
      return;
    }
    const target = this.frame.backStack.find((candidate) => candidate.resolvedPage === record.page);
    const shown = this.shown(record);
    if (target && this.frame.canGoBack()) {
      this.frame.goBack(target);
    } else if (this.frame.currentPage) {
      // The page was created after its entry was covered, so the frame never held it.
      this.frame.replacePage(this.navigationEntry(record, false));
    } else {
      this.frame.navigate(this.navigationEntry(record, false));
    }
    await shown;
  }

  private showsRemovedEntry(): boolean {
    const page = this.frame.currentPage;
    if (!page) {
      return false;
    }
    const shown = [...this.records.values(), ...this.leaving].find((record) => record.page === page);
    return !shown || !this.stack.entries.includes(shown.entry);
  }

  private navigationEntry(record: PageRecord, clearHistory: boolean): NavigationEntry {
    const options: NavigationOptions = record.entry.steps[0].extras;
    const page = record.page;
    // Every field is set: `replacePage` merges the new entry into the one it replaces.
    return {
      create: () => page,
      context: { activatedRoute: record.route },
      clearHistory,
      animated: options.animated,
      transition: options.transition,
    };
  }

  /** Resolves when the frame has shown the page, or when this outlet is destroyed. */
  private shown(record: PageRecord): Promise<void> {
    record.navigating = true;
    return new Promise<void>((resolve) => {
      const settle = () => {
        record.page.off(Page.navigatedToEvent, settle);
        this.waits.delete(settle);
        record.navigating = false;
        resolve();
      };
      this.waits.add(settle);
      record.page.on(Page.navigatedToEvent, settle);
    });
  }

  private release(entry: StackEntry): void {
    const record = this.records.get(entry) ?? [...this.leaving].find((candidate) => candidate.entry === entry);
    if (record && record !== this.current) {
      this.dispose(record);
    }
  }

  private dispose(record: PageRecord): void {
    if (record.disposed) {
      return;
    }
    record.disposed = true;
    this.leaving.delete(record);
    if (this.records.get(record.entry) === record) {
      this.records.delete(record.entry);
    }
    if (this.current === record) {
      this.current = null;
    }
    record.componentRef.destroy();
    record.loaderRef.destroy();
  }

  /**
   * Follows the frame after every transition: entries whose page the frame held and no longer holds
   * were removed natively. Pops the router performed itself find nothing to report, because the
   * stack has already dropped those entries.
   */
  private readonly onFrameNavigatedTo = () => {
    if (this.destroyed) {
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
      const removed = this.stack.entries.filter((entry) => {
        const record = this.records.get(entry);
        return !!record && record.presented && !held.has(record.page);
      });
      if (removed.length > 0) {
        this.stack.nativeRemoved(removed.reverse());
      }
      for (const record of [...this.leaving]) {
        if (!record.navigating && !held.has(record.page)) {
          this.dispose(record);
        }
      }
    });
  };

  /** Android lets a back press be refused before anything native happens. */
  private readonly onBackPressed = (args: AndroidActivityBackPressedEventData) => {
    if (this.destroyed || args.cancel || Frame.topmost() !== this.frame || !this.frame.canGoBack()) {
      return;
    }
    if (!this.ngZone.run(() => this.stack.canNativePop())) {
      args.cancel = true;
    }
  };

  private setActionBarVisibility(visibility: string | null): void {
    this.frame.actionBarVisibility = visibility === 'always' || visibility === 'never' ? visibility : 'auto';
  }
}
