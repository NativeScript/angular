import { LocationStrategy } from '@angular/common';
import { computed, Injectable, Signal, signal } from '@angular/core';
import {
  ActivatedRouteSnapshot,
  BaseRouteReuseStrategy,
  DetachedRouteHandle,
  Event,
  Navigation,
  NavigationBehaviorOptions,
  Router,
  UrlHandlingStrategy,
  UrlTree,
} from '@angular/router';
import { merge, Observable, Subject } from 'rxjs';
import { CommittedNavigation, RouterInternals, StockStateManager } from './internals';
import { splitOutlets } from './outlets';
import { sameParamsAndUrl } from './leaving';

/**
 * The stock router of one stack. Navigations the stack performs without the stock pipeline (going
 * back, following a native removal) are reported on the same `events` stream as stock ones.
 */
@Injectable()
export class StackRouter extends Router {
  private readonly stackEvents = new Subject<Event>();
  /**
   * The events of this stack only, whether the stock pipeline or the stack produced them.
   *
   * @internal
   */
  readonly ownEvents: Observable<Event> = merge(super.events, this.stackEvents);
  /**
   * For the root stack's router: the events of every stack, which is what `Router.events` reports
   * at the root of the application.
   *
   * @internal
   */
  everything: Observable<Event> | null = null;

  override get events(): Observable<Event> {
    return this.everything ?? this.ownEvents;
  }

  /** The last navigation the stack performed itself, while it is more recent than the pipeline's last one. */
  private readonly returned = signal<Navigation | null>(null);
  private readonly lastNavigation = computed(() => this.returned() ?? super.lastSuccessfulNavigation());

  /**
   * `isActive` and `routerLinkActive` read the URL the router is on from here, so it has to follow
   * the stack when it goes back without the stock pipeline.
   */
  override get lastSuccessfulNavigation(): Signal<Navigation | null> {
    // This class's fields do not exist yet while the base constructor runs.
    return this.lastNavigation ?? super.lastSuccessfulNavigation;
  }

  /**
   * The URL of the stack together with the stacks shown inside its current page, which a
   * navigation of this router reaches through named outlets.
   *
   * @internal
   */
  composite: (() => UrlTree) | null = null;
  /** Navigations of other stacks started for the navigation being scheduled. */
  private forwarded: Promise<boolean> | null = null;

  override get url(): string {
    return this.composite ? this.serializeUrl(this.composite()) : super.url;
  }

  /**
   * Also resolves `true` when only the URLs of other stacks changed: the stock pipeline skips such a
   * navigation, because for this router the URL is the same.
   */
  override navigateByUrl(url: string | UrlTree, extras?: NavigationBehaviorOptions): Promise<boolean> {
    this.forwarded = null;
    // The pipeline reaches the point where it skips a navigation synchronously.
    const navigation = super.navigateByUrl(url, extras);
    const forwarded = this.forwarded;
    this.forwarded = null;
    return forwarded ? Promise.all([navigation, forwarded]).then(([done, others]) => done || others) : navigation;
  }

  /** @internal */
  forward(navigations: Promise<boolean>): void {
    this.forwarded = navigations;
  }

  /** @internal */
  emitStackEvent(event: Event): void {
    this.stackEvents.next(event);
  }

  /** @internal */
  recordReturn(id: number, url: UrlTree): void {
    this.returned.set({
      id,
      initialUrl: url,
      extractedUrl: url,
      finalUrl: url,
      trigger: 'popstate',
      extras: {},
      previousNavigation: null,
      abort: () => undefined,
    });
  }

  /** @internal */
  forgetReturn(): void {
    this.returned.set(null);
  }
}

/**
 * The stock pipeline decides whether a navigation changes the URL by asking `Location` what is
 * currently shown, so each stack answers with its own URL. Nothing is ever written: history is the
 * stack's entries.
 */
export class StackLocationStrategy extends LocationStrategy {
  constructor(
    private readonly currentUrl: () => string,
    private readonly goBack: () => void,
  ) {
    super();
  }

  path(): string {
    return this.currentUrl();
  }

  prepareExternalUrl(internal: string): string {
    return internal;
  }

  getState(): unknown {
    return null;
  }

  getBaseHref(): string {
    return '';
  }

  pushState(): void {
    // Not recorded here: the stack's entries are the history.
  }

  replaceState(): void {
    // Not recorded here: the stack's entries are the history.
  }

  forward(): void {
    // A stack has no forward history.
  }

  back(): void {
    this.goBack();
  }

  onPopState(): void {
    // Nothing outside the router changes this location, so there is nothing to listen to.
  }
}

/** What the stack tells the stock activation code about the navigation in flight. */
export interface ReuseHost {
  /**
   * Whether a route of the current state may be kept for the navigation in flight. Routes of a page
   * that is being replaced in its frame never are, and neither is anything below them.
   */
  mayReuse(curr: ActivatedRouteSnapshot): boolean;
  /** The page being left stays in its frame's history and has to be kept alive. */
  keepsOrigin(): boolean;
  storeDetached(route: ActivatedRouteSnapshot, handle: DetachedRouteHandle): void;
}

/**
 * A route is kept only when it matches the same URL with the same parameters, and only outside the
 * page that is being replaced: a page that changes shares nothing with the one before it, so either
 * can be shown again later by pointing the router at its saved state. Nothing is ever re-attached by
 * the stock pipeline; returning to a page is the stack's job.
 */
export class StackReuseStrategy extends BaseRouteReuseStrategy {
  constructor(private readonly host: ReuseHost) {
    super();
  }

  override shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    return super.shouldReuseRoute(future, curr) && sameParamsAndUrl(future, curr) && this.host.mayReuse(curr);
  }

  override shouldDetach(): boolean {
    return this.host.keepsOrigin();
  }

  override store(route: ActivatedRouteSnapshot, handle: DetachedRouteHandle | null): void {
    if (handle) {
      this.host.storeDetached(route, handle);
    }
  }
}

/** A stack's router only sees the primary outlets of a URL; named outlets go to other stacks. */
export class StackUrlHandlingStrategy implements UrlHandlingStrategy {
  shouldProcessUrl(): boolean {
    return true;
  }

  extract(url: UrlTree): UrlTree {
    return splitOutlets(url).own;
  }

  merge(newUrlPart: UrlTree): UrlTree {
    return newUrlPart;
  }
}

export interface StateManagerHooks {
  /** The navigation's state has become the router's state; activation has not started. */
  committed(navigation: CommittedNavigation): void;
  /** Called after the stock state manager has handled the event, and before the event is published. */
  event(event: unknown): void;
}

/**
 * Must run in an injection context: the stock state manager injects its dependencies in field
 * initializers. The class cannot be declared statically because its base is only known at runtime.
 */
export function createStackStateManager(internals: RouterInternals, hooks: StateManagerHooks): StockStateManager {
  class StackStateManager extends internals.HistoryStateManager {
    override commitTransition(navigation: CommittedNavigation): void {
      // A configured redirect can produce named outlets; they are not this router's state.
      super.commitTransition({
        ...navigation,
        initialUrl: navigation.initialUrl && splitOutlets(navigation.initialUrl).own,
        finalUrl: navigation.finalUrl && splitOutlets(navigation.finalUrl).own,
      });
      // Skipped navigations pass through here too, without a target state.
      if (navigation.finalUrl && navigation.targetRouterState) {
        hooks.committed(navigation);
      }
    }

    override handleRouterEvent(event: unknown, navigation: CommittedNavigation): void {
      super.handleRouterEvent(event, navigation);
      hooks.event(event);
    }
  }
  return new StackStateManager();
}
