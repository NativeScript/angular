import { EnvironmentInjector } from '@angular/core';
import { ActivatedRoute, Event, Routes, ROUTES, UrlSerializer } from '@angular/router';
import { Observable, Subject, Subscription } from 'rxjs';
import { recoverRouterInternals, ROUTE_SETS, ROUTER_INTERNALS, RouterInternals } from './internals';
import { StackEntry, StackPresenter } from './model';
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
  /**
   * The entry whose page shows this stack (a tab, a nested frame). The stack is then embedded: it
   * is reachable only while that entry is on top, and it is destroyed with it. Without a host the
   * stack is the root of a layer of its own (the window's content, a modal, an overlay).
   */
  host?: StackEntry;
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
  /** Stacks in the order they last navigated or got an outlet, most recent last. */
  private readonly activity: NavigationStack[] = [];
  /** Roots of the layers, bottom first. */
  private readonly order: NavigationStack[] = [];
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

  /**
   * The roots of the layers, bottom first: the window's content, then whatever is presented over
   * it. The order is not a nest: a layer can leave from anywhere in it, and {@link bringToFront}
   * and {@link sendToBack} change it.
   */
  get layers(): readonly NavigationStack[] {
    return this.order;
  }

  /**
   * The stack the user is looking at, found by position: the top layer, then the selected embedded
   * stack of each stack's top entry, down to the innermost. Navigating a stack never changes it;
   * presenting, dismissing, reordering and selecting do.
   *
   * It is where a back that names no stack goes.
   */
  get active(): NavigationStack | undefined {
    let stack = this.order[this.order.length - 1];
    for (;;) {
      const top = stack?.top;
      const next = top ? (top.selected ?? top.embedded[0]) : undefined;
      if (!next) {
        return stack;
      }
      stack = next;
    }
  }

  /** Moves the layer `stack` belongs to above every other layer. */
  bringToFront(stack: NavigationStack): void {
    this.reorder(stack, this.order.length);
  }

  /** Moves the layer `stack` belongs to below every other layer. */
  sendToBack(stack: NavigationStack): void {
    this.reorder(stack, 0);
  }

  /**
   * Makes an embedded stack the one the user is looking at among those its page shows (a tab was
   * selected). Its layer stays where it is: a tab selected underneath a modal is not on top.
   */
  select(stack: NavigationStack): void {
    if (stack.host && this.registered.has(stack)) {
      stack.host.selected = stack;
    }
  }

  /**
   * A back that names no stack: undoes one step of the active stack, or of the closest stack
   * hosting it that has something to undo.
   */
  back(): Promise<boolean> {
    for (let stack = this.active; stack; stack = stack.parent ?? undefined) {
      if (stack.canGoBack()) {
        return stack.back();
      }
    }
    return Promise.resolve(false);
  }

  /** The stack named `name` that was used most recently, on screen or not. */
  find(name: string): NavigationStack | undefined {
    for (let index = this.activity.length - 1; index >= 0; index--) {
      if (this.activity[index].name === name) {
        return this.activity[index];
      }
    }
    return [...this.registered.keys()].reverse().find((stack) => stack.name === name);
  }

  /** The stack `entry` is in. */
  stackOfEntry(entry: StackEntry): NavigationStack | undefined {
    return [...this.registered.keys()].find((stack) => stack.entries.includes(entry));
  }

  private reorder(stack: NavigationStack, index: number): void {
    let root = stack;
    while (root.parent) {
      root = root.parent;
    }
    const current = this.order.indexOf(root);
    if (current >= 0) {
      this.order.splice(current, 1);
      this.order.splice(Math.min(index, this.order.length), 0, root);
    }
  }

  /**
   * The routes a stack named `name` shows: a set registered under that name, or else the top-level
   * routes of the root config declared with `outlet: name`, which inside the stack are primary.
   */
  routesFor(name: string): Routes | undefined {
    const registered = this.injector.get(ROUTE_SETS, []).filter((set) => set.name === name);
    if (registered.length > 0) {
      return registered.flatMap((set) => set.routes);
    }
    const declared = this.injector
      .get(ROUTES, [])
      .flat()
      .filter((route) => route.outlet === name)
      .map(({ outlet: _outlet, ...route }) => route);
    return declared.length > 0 ? declared : undefined;
  }

  /** @internal */
  activated(stack: NavigationStack): void {
    if (!this.registered.has(stack)) {
      return;
    }
    const index = this.activity.indexOf(stack);
    if (index >= 0) {
      this.activity.splice(index, 1);
    }
    this.activity.push(stack);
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
    if (!stack.host) {
      this.order.push(stack);
    }
    return stack;
  }

  destroyStack(stack: NavigationStack): void {
    const subscription = this.registered.get(stack);
    if (subscription) {
      this.registered.delete(stack);
      const index = this.activity.indexOf(stack);
      if (index >= 0) {
        this.activity.splice(index, 1);
      }
      const layer = this.order.indexOf(stack);
      if (layer >= 0) {
        this.order.splice(layer, 1);
      }
      if (this.rootStack === stack) {
        this.rootStack = undefined;
      }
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
