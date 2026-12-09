import {
  ComponentRef,
  createEnvironmentInjector,
  EnvironmentInjector,
  InjectionToken,
  ProviderToken,
  Type,
} from '@angular/core';
import {
  ActivatedRoute,
  ActivatedRouteSnapshot,
  DetachedRouteHandle,
  Navigation,
  OutletContext,
  PRIMARY_OUTLET,
  Route,
  Router,
  RouterState,
  RouterStateSnapshot,
  Routes,
  UrlTree,
  VERSION,
} from '@angular/router';

/**
 * Everything this router takes from `@angular/router` that the package does not export.
 *
 * A stack runs its own stock `Router`, which needs its own instances of services the package
 * provides in root and never exports. Their classes are recovered from a live router, checked by
 * shape, and re-provided per stack. No other file may reach into router internals: when an Angular
 * release changes any of this, the failure has to surface here, at startup, with a clear message.
 */

/** A navigation as the state manager sees it when it commits. */
export type CommittedNavigation = Navigation & { targetRouterState?: RouterState };

/** The members of the stock state manager a stack reads, writes or overrides. */
export interface StockStateManager {
  routerState: RouterState;
  currentUrlTree: UrlTree;
  rawUrlTree: UrlTree;
  commitTransition(navigation: CommittedNavigation): void;
  handleRouterEvent(event: unknown, navigation: Navigation): void;
}

export interface RouterInternals {
  /** Token the stock router injects its state manager under. */
  readonly StateManager: ProviderToken<unknown>;
  readonly HistoryStateManager: new () => StockStateManager;
  readonly NavigationTransitions: Type<unknown>;
  readonly RouterConfigLoader: Type<unknown>;
}

/** What `RouteReuseStrategy.store` receives from the stock activation code. */
export interface DetachedSubtree {
  componentRef: ComponentRef<unknown> | null;
  route: { value: ActivatedRoute };
  contexts: Map<string, OutletContext>;
}

type Loose = Record<string, any>;

let recovered: RouterInternals | undefined;

function declares(target: unknown, ...members: string[]): boolean {
  const prototype = (target as { prototype?: object } | undefined)?.prototype;
  return typeof target === 'function' && !!prototype && members.every((member) => member in prototype);
}

/** The class in the inheritance chain of `type` that itself declares `member`. */
function declaringClass(type: unknown, member: string): unknown {
  for (let current = type; typeof current === 'function'; current = Object.getPrototypeOf(current)) {
    if (Object.prototype.hasOwnProperty.call(current.prototype ?? {}, member)) {
      return current;
    }
  }
  return undefined;
}

function read(router: Router): RouterInternals {
  const source = router as unknown as Loose;
  const transitions: Loose | undefined = source['navigationTransitions'];
  const stateManager: Loose | undefined = source['stateManager'];
  const HistoryStateManager = declaringClass(
    stateManager?.constructor,
    'registerNonRouterCurrentEntryChangeListener',
  ) as RouterInternals['HistoryStateManager'] | undefined;
  const StateManager = HistoryStateManager ? Object.getPrototypeOf(HistoryStateManager) : undefined;
  const NavigationTransitions = declaringClass(transitions?.constructor, 'setupNavigations') as
    | Type<unknown>
    | undefined;
  const RouterConfigLoader = declaringClass(transitions?.['configLoader']?.constructor, 'loadChildren') as
    | Type<unknown>
    | undefined;

  const usable =
    declares(NavigationTransitions, 'setupNavigations', 'handleNavigationRequest') &&
    typeof transitions?.['navigationId'] === 'number' &&
    declares(HistoryStateManager, 'handleRouterEvent', 'registerNonRouterCurrentEntryChangeListener') &&
    declares(StateManager, 'commitTransition', 'getRouterState', 'getCurrentUrlTree', 'getRawUrlTree') &&
    !!stateManager &&
    'routerState' in stateManager &&
    'currentUrlTree' in stateManager &&
    'rawUrlTree' in stateManager &&
    declares(RouterConfigLoader, 'loadComponent', 'loadChildren');
  if (!usable || !HistoryStateManager || !NavigationTransitions || !RouterConfigLoader) {
    throw new Error(
      `NativeScript router: @angular/router ${VERSION.full} no longer has the internal structure this router builds on ` +
        `(state manager, navigation transitions, config loader). This version of @nativescript/angular does not support it.`,
    );
  }
  return { StateManager, HistoryStateManager, NavigationTransitions, RouterConfigLoader };
}

/**
 * Reads the classes from the router `injector` resolves for `Router`, which is created if the
 * application has not used it yet. For applications whose root `Router` is a stock one.
 *
 * A router is never constructed just to be inspected here: its constructor re-binds the navigation
 * services it finds, so a throwaway router at a level where a router is already in use would leave
 * that router unable to navigate.
 */
export function recoverRouterInternals(injector: EnvironmentInjector): RouterInternals {
  return (recovered ??= read(injector.get(Router)));
}

/**
 * Reads the classes from a throwaway stock router. Only for applications whose root `Router` token
 * is a stack's router: there, no stock router uses the root-level navigation services the throwaway
 * one re-binds, and resolving `Router` to inspect it would recurse into creating the root stack.
 */
export function probeRouterInternals(injector: EnvironmentInjector): RouterInternals {
  if (recovered) {
    return recovered;
  }
  const scratch = createEnvironmentInjector([Router], injector);
  try {
    return (recovered = read(scratch.get(Router)));
  } finally {
    scratch.destroy();
  }
}

/** A named set of routes that stacks of that name show. Registered with `provideRouteSet`. */
export interface RouteSet {
  readonly name: string;
  readonly routes: Routes;
}

export const ROUTE_SETS = new InjectionToken<RouteSet[]>('NativeScript router route sets');

/** Provided by applications that have to pick how the internals are obtained; see {@link probeRouterInternals}. */
export const ROUTER_INTERNALS = new InjectionToken<RouterInternals>('NativeScript router internals');

export function stateManagerOf(router: Router): StockStateManager {
  return (router as unknown as Loose)['stateManager'];
}

/**
 * Takes the next id from the router's own counter, for navigations the stack performs without the
 * stock pipeline. Sharing the counter keeps ids unique and increasing within one router.
 */
export function nextNavigationId(router: Router): number {
  const transitions: Loose = (router as unknown as Loose)['navigationTransitions'];
  return ++transitions['navigationId'];
}

/** The routes a `loadChildren` route has loaded, if it has. */
export function loadedRoutesOf(route: Route | null): Routes | undefined {
  return (route as unknown as Loose | null)?.['_loadedRoutes'];
}

interface SnapshotNode {
  value: ActivatedRouteSnapshot;
  children: SnapshotNode[];
}

/**
 * Removes the routes of named outlets from a recognized state, so that the router neither runs
 * their guards and resolvers nor activates them: they belong to other stacks.
 */
export function dropNamedOutlets(state: RouterStateSnapshot): void {
  const prune = (node: SnapshotNode) => {
    node.children = node.children.filter((child) => child.value.outlet === PRIMARY_OUTLET);
    node.children.forEach(prune);
  };
  const root: SnapshotNode | undefined = (state as unknown as Loose)['_root'];
  if (root) {
    prune(root);
  }
}

/**
 * Makes the routes of `state` navigate (`parent`, `children`, `pathFromRoot`, ...) within `state`
 * again. A route the stock router kept for a later navigation is linked to that navigation's state;
 * showing `state` again without the pipeline has to link it back, as committing it did.
 */
export function linkRouterState(state: RouterState): void {
  const link = (node: { value: Loose; children: unknown[] }) => {
    node.value['_routerState'] = state;
    node.children.forEach((child) => link(child as typeof node));
  };
  const root = (state as unknown as Loose)['_root'];
  if (!root || !('_routerState' in root.value)) {
    throw new Error(
      `NativeScript router: @angular/router ${VERSION.full} no longer links routes to their state the way this router expects.`,
    );
  }
  link(root);
}

export function readDetachedSubtree(handle: DetachedRouteHandle): DetachedSubtree {
  return handle as DetachedSubtree;
}

/** The injector guards of `route` run in: the closest one created for a route with `providers`. */
export function routeInjector(route: ActivatedRouteSnapshot, fallback: EnvironmentInjector): EnvironmentInjector {
  return (route as unknown as Loose)['_environmentInjector'] ?? fallback;
}
