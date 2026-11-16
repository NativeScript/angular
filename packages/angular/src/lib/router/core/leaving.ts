import { EnvironmentInjector, runInInjectionContext } from '@angular/core';
import {
  ActivatedRouteSnapshot,
  ChildrenOutletContexts,
  GuardResult,
  OutletContext,
  PRIMARY_OUTLET,
  RouterStateSnapshot,
} from '@angular/router';
import { concatMap, defer, first, from, isObservable, Observable, of } from 'rxjs';
import { routeInjector } from './internals';

/**
 * `canDeactivate` for navigations the stock pipeline does not run: going back and native removals.
 * Forward navigations get their guards from the stock pipeline.
 */

export interface DeactivationCheck {
  readonly route: ActivatedRouteSnapshot;
  readonly component: unknown;
}

function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function sameParamsAndUrl(a: ActivatedRouteSnapshot, b: ActivatedRouteSnapshot): boolean {
  return (
    shallowEqual(a.params, b.params) &&
    a.url.length === b.url.length &&
    a.url.every(
      (segment, index) =>
        segment.path === b.url[index].path && shallowEqual(segment.parameters, b.url[index].parameters),
    )
  );
}

/**
 * The routes from the root down to the one a page shows: component-less routes on the way, then the
 * first route that renders a component.
 */
export function pagePath(state: RouterStateSnapshot): ActivatedRouteSnapshot[] {
  const path: ActivatedRouteSnapshot[] = [];
  let route: ActivatedRouteSnapshot | undefined = state.root;
  while (route) {
    route = route.children.find((child) => child.outlet === PRIMARY_OUTLET);
    if (!route) {
      break;
    }
    path.push(route);
    if (route.component || route.routeConfig?.loadComponent) {
      break;
    }
  }
  return path;
}

/** Whether two states show the same page, so that going from one to the other changes it in place. */
export function samePage(a: RouterStateSnapshot, b: RouterStateSnapshot): boolean {
  const left = pagePath(a);
  const right = pagePath(b);
  return (
    left.length > 0 &&
    left.length === right.length &&
    left.every(
      (route, index) => route.routeConfig === right[index].routeConfig && sameParamsAndUrl(route, right[index]),
    )
  );
}

function leaveSubtree(route: ActivatedRouteSnapshot, context: OutletContext | null, checks: DeactivationCheck[]): void {
  for (const child of route.children) {
    leaveSubtree(child, route.component ? (context?.children.getContext(child.outlet) ?? null) : context, checks);
  }
  const component = route.component && context?.outlet?.isActivated ? context.outlet.component : null;
  checks.push({ route, component });
}

function compare(
  removed: ActivatedRouteSnapshot,
  next: ActivatedRouteSnapshot | undefined,
  contexts: ChildrenOutletContexts | null,
  checks: DeactivationCheck[],
): void {
  for (const route of removed.children) {
    const counterpart = next?.children.find((child) => child.outlet === route.outlet);
    const context = contexts?.getContext(route.outlet) ?? null;
    if (counterpart && counterpart.routeConfig === route.routeConfig) {
      compare(route, counterpart, route.component ? (context?.children ?? null) : contexts, checks);
      const rerun = route.routeConfig?.runGuardsAndResolvers === 'always' || !sameParamsAndUrl(route, counterpart);
      if (rerun && context?.outlet?.isActivated) {
        checks.push({ route, component: context.outlet.component });
      }
    } else {
      leaveSubtree(route, context, checks);
    }
  }
}

/**
 * The routes of `removed` whose `canDeactivate` guards have to agree before `next` replaces it,
 * deepest first. A route both states share is not left, exactly as on the web.
 */
export function collectDeactivationChecks(
  removed: RouterStateSnapshot,
  next: RouterStateSnapshot,
  contexts: ChildrenOutletContexts,
): DeactivationCheck[] {
  const checks: DeactivationCheck[] = [];
  compare(removed.root, next.root, contexts, checks);
  return checks.filter((check) => !!check.route.routeConfig?.canDeactivate?.length);
}

const NOT_PROVIDED = {};

function invoke(
  guard: unknown,
  check: DeactivationCheck,
  current: RouterStateSnapshot,
  next: RouterStateSnapshot,
  injector: EnvironmentInjector,
): unknown {
  let resolved = injector.get(guard as never, NOT_PROVIDED as never) as unknown;
  if (resolved === NOT_PROVIDED) {
    // A class guard that nobody provides has to fail in DI like it does upstream, not be called as a function.
    const isClassGuard = typeof guard === 'function' && !!guard.prototype?.canDeactivate;
    resolved = isClassGuard ? injector.get(guard as never) : guard;
  }
  const instance = resolved as { canDeactivate?: (...args: unknown[]) => unknown };
  if (typeof instance.canDeactivate === 'function') {
    return instance.canDeactivate(check.component, check.route, current, next);
  }
  return runInInjectionContext(injector, () =>
    (resolved as (...args: unknown[]) => unknown)(check.component, check.route, current, next),
  );
}

function toObservable(value: unknown): Observable<GuardResult> {
  if (isObservable(value)) {
    return value as Observable<GuardResult>;
  }
  if (value && typeof (value as PromiseLike<GuardResult>).then === 'function') {
    return from(value as PromiseLike<GuardResult>);
  }
  return of(value as GuardResult);
}

/**
 * Emits `true` when every guard agrees, otherwise the first other answer. The answer is emitted
 * synchronously when every guard that had to be asked answered synchronously.
 */
export function runDeactivationChecks(
  checks: readonly DeactivationCheck[],
  current: RouterStateSnapshot,
  next: RouterStateSnapshot,
  fallbackInjector: EnvironmentInjector,
): Observable<GuardResult> {
  const guards = checks.flatMap((check) =>
    (check.route.routeConfig?.canDeactivate ?? []).map((guard) => ({ check, guard })),
  );
  return from(guards).pipe(
    concatMap(({ check, guard }) =>
      defer(() => toObservable(invoke(guard, check, current, next, routeInjector(check.route, fallbackInjector)))).pipe(
        first(),
      ),
    ),
    first((result) => result !== true, true as GuardResult),
  );
}
