import { LocationStrategy } from '@angular/common';
import { computed, Injectable, Signal, signal } from '@angular/core';
import {
  ActivatedRouteSnapshot,
  BaseRouteReuseStrategy,
  DetachedRouteHandle,
  Event,
  Navigation,
  Router,
  UrlTree,
} from '@angular/router';
import { merge, Observable, Subject } from 'rxjs';
import { CommittedNavigation, RouterInternals, StockStateManager } from './internals';

/**
 * The stock router of one stack. Navigations the stack performs without the stock pipeline (going
 * back, following a native removal) are reported on the same `events` stream as stock ones.
 */
@Injectable()
export class StackRouter extends Router {
  private readonly stackEvents = new Subject<Event>();
  private readonly allEvents: Observable<Event> = merge(super.events, this.stackEvents);

  override get events(): Observable<Event> {
    return this.allEvents;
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
  /** The navigation stays on the current page, so routes are reused as on the web. */
  staysOnPage(): boolean;
  /** The page being left stays in the stack and has to be kept alive. */
  keepsOrigin(): boolean;
  storeDetached(route: ActivatedRouteSnapshot, handle: DetachedRouteHandle): void;
}

/**
 * A navigation to another page builds a tree that shares nothing with the current one, root
 * included: reusing the root would be the precondition for reusing anything below it. Nothing is
 * ever re-attached by the stock pipeline; returning to an entry is the stack's job.
 */
export class StackReuseStrategy extends BaseRouteReuseStrategy {
  constructor(private readonly host: ReuseHost) {
    super();
  }

  override shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    return this.host.staysOnPage() && super.shouldReuseRoute(future, curr);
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
      super.commitTransition(navigation);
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
