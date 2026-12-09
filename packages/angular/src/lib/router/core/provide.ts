import { LocationStrategy } from '@angular/common';
import {
  EnvironmentInjector,
  EnvironmentProviders,
  inject,
  InjectionToken,
  makeEnvironmentProviders,
  Provider,
} from '@angular/core';
import { provideRouter, Router, RouterFeatures, Routes } from '@angular/router';
import { probeRouterInternals, ROUTE_SETS, ROUTER_INTERNALS } from './internals';
import { NavigationManager } from './manager';
import { StackLocationStrategy } from './stack-router';

/** Routes provided for the outlets below a component; see {@link provideStackRoutes}. */
export const STACK_ROUTES = new InjectionToken<Routes | null>('NativeScript stack routes');

/**
 * Gives the `page-router-outlet`s in a component (a modal, a page hosting tabs) the routes their
 * stacks show, so the component carries its own flow. Use it in the component's `providers`, or in
 * the injector a dialog is opened with. An outlet's own `[routes]` still takes precedence, and the
 * pages an outlet shows do not see these routes: an outlet inside one of them needs its own.
 */
export function provideStackRoutes(routes: Routes): Provider[] {
  return [{ provide: STACK_ROUTES, useValue: routes }];
}

/**
 * Registers the routes that stacks named `name` show: a modal, a tab, a second window. Several
 * registrations under one name add up.
 */
export function provideRouteSet(name: string, routes: Routes): EnvironmentProviders {
  return makeEnvironmentProviders([{ provide: ROUTE_SETS, multi: true, useValue: { name, routes } }]);
}

/**
 * The part of the router's setup that does not depend on NativeScript: the root `Router` is the
 * router of the root stack, and everything `provideRouter` wires to that token (initial navigation,
 * the root `ActivatedRoute`, features) applies to it.
 */
export function provideStackRouter(routes: Routes, ...features: RouterFeatures[]): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideRouter(routes, ...features),
    { provide: ROUTER_INTERNALS, useFactory: () => probeRouterInternals(inject(EnvironmentInjector)) },
    { provide: NavigationManager, useFactory: () => new NavigationManager(inject(EnvironmentInjector)) },
    { provide: Router, useFactory: () => inject(NavigationManager).root.router },
    {
      provide: LocationStrategy,
      useFactory: () => {
        // Resolved on use: the manager's root stack is created from this injector and must not be
        // required while it is still being built.
        const injector = inject(EnvironmentInjector);
        const root = () => injector.get(NavigationManager).root;
        return new StackLocationStrategy(
          () => root().url,
          () => void root().back(),
        );
      },
    },
  ]);
}
