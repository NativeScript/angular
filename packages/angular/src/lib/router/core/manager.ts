import { EnvironmentInjector } from '@angular/core';
import { ActivatedRoute, Event, Routes, ROUTES, UrlSerializer } from '@angular/router';
import { Observable, Subject, Subscription } from 'rxjs';
import { recoverRouterInternals, ROUTER_INTERNALS, RouterInternals } from './internals';
import { StackPresenter } from './model';
import { NavigationStack } from './stack';

export interface StackOptions {
  /** The route set the stack recognizes URLs against. */
  routes: Routes;
  /** Can also be supplied later, by attaching an outlet. Operations wait until there is one. */
  presenter?: StackPresenter;
  name?: string;
  /**
   * The stack cannot be left empty (a window root, an outlet that is on screen). A first entry that
   * is rejected without a redirect is then reported as a navigation error.
   */
  required?: boolean;
}

/** Owns every stack of the application. */
export class NavigationManager {
  readonly urlSerializer: UrlSerializer;

  private readonly eventsSubject = new Subject<Event>();
  /**
   * Every event of every stack, in the order it happens. Navigation ids are only unique within one
   * stack, because each stack's router counts its own.
   */
  readonly events: Observable<Event> = this.eventsSubject.asObservable();

  private readonly registered = new Map<NavigationStack, Subscription>();
  private rootStack: NavigationStack | undefined;
  private recovered: RouterInternals | undefined;
  private entryIds = 0;
  private stackIds = 0;

  /** @param injector the application's root injector; every stack's injector is a child of it. */
  constructor(readonly injector: EnvironmentInjector) {
    this.urlSerializer = injector.get(UrlSerializer);
  }

  get stacks(): ReadonlySet<NavigationStack> {
    return new Set(this.registered.keys());
  }

  /** The stack of the application's root outlet, created on first use from the root route config. */
  get root(): NavigationStack {
    return (this.rootStack ??= this.createStack({ routes: this.injector.get(ROUTES, []).flat(), required: true }));
  }

  /** @internal */
  get internals(): RouterInternals {
    return (this.recovered ??= this.injector.get(ROUTER_INTERNALS, null) ?? recoverRouterInternals(this.injector));
  }

  createStack(options: StackOptions): NavigationStack {
    const stack = new NavigationStack(this, `s${++this.stackIds}`, options);
    this.registered.set(
      stack,
      stack.events.subscribe((event) => this.eventsSubject.next(event)),
    );
    return stack;
  }

  destroyStack(stack: NavigationStack): void {
    const subscription = this.registered.get(stack);
    if (subscription) {
      this.registered.delete(stack);
      stack.dispose();
      subscription.unsubscribe();
    }
  }

  /**
   * The stack that `route` belongs to. Pages never share routes, so the root of a route identifies
   * the state, and with it the entry and the stack, it was created for.
   */
  stackForRoute(route: ActivatedRoute): NavigationStack | undefined {
    const root = route.root;
    for (const stack of this.registered.keys()) {
      if (
        stack.router.routerState.root === root ||
        stack.entries.some((entry) => entry.steps.some((step) => step.state.root === root))
      ) {
        return stack;
      }
    }
    return undefined;
  }

  /** @internal */
  nextEntryId(): number {
    return ++this.entryIds;
  }
}
