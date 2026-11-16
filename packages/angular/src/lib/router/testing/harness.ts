import { LocationStrategy } from '@angular/common';
import { EnvironmentInjector, Injector, Provider, ɵConsole, ɵINJECTOR_SCOPE } from '@angular/core';
import { ChildrenOutletContexts, Event, PRIMARY_OUTLET, Routes, TitleStrategy } from '@angular/router';
import { NavigationManager } from '../core/manager';
import { NavigationStack } from '../core/stack';
import { StackLocationStrategy } from '../core/stack-router';
import { FakeOutlet } from './fake-outlet';
import { FakePresenter } from './fake-presenter';

export interface StackHarness {
  injector: EnvironmentInjector;
  manager: NavigationManager;
  presenter: FakePresenter;
  stack: NavigationStack;
  /** Registered as the stack's primary outlet when the harness was created with `outlet: true`. */
  outlet: FakeOutlet;
  /** Every event the manager has emitted so far. */
  events: Event[];
  /** Constructor names of {@link events}, for asserting on sequences. */
  eventNames(): string[];
  destroy(): void;
}

/** What an application's root injector provides for a router outside a browser. */
export function createRootInjector(providers: Provider[] = []): EnvironmentInjector {
  const root = Injector.create({
    providers: [
      // `providedIn: 'root'` services are only instantiated by an injector carrying the 'root' scope.
      { provide: ɵINJECTOR_SCOPE, useValue: 'root' },
      { provide: EnvironmentInjector, useExisting: Injector },
      { provide: ɵConsole, useValue: { log: () => undefined, warn: () => undefined } },
      { provide: LocationStrategy, useValue: new StackLocationStrategy(() => '') },
      // The default strategy needs a DOM document to write the title to.
      { provide: TitleStrategy, useValue: { updateTitle: () => undefined } },
      ...providers,
    ],
  });
  if (!(root instanceof EnvironmentInjector)) {
    throw new Error('Injector.create no longer returns an EnvironmentInjector');
  }
  return root;
}

export function createStackHarness(
  routes: Routes,
  options: { required?: boolean; providers?: Provider[]; outlet?: boolean } = {},
): StackHarness {
  const injector = createRootInjector(options.providers);
  const manager = new NavigationManager(injector);
  const presenter = new FakePresenter();
  const stack = manager.createStack({ routes, presenter, required: options.required });
  const outlet = new FakeOutlet();
  if (options.outlet) {
    stack.injector.get(ChildrenOutletContexts).onChildOutletCreated(PRIMARY_OUTLET, outlet);
  }
  const events: Event[] = [];
  const subscription = manager.events.subscribe((event) => events.push(event));

  return {
    injector,
    manager,
    presenter,
    stack,
    outlet,
    events,
    eventNames: () => events.map((event) => event.constructor.name),
    destroy: () => {
      subscription.unsubscribe();
      manager.destroyStack(stack);
      injector.destroy();
    },
  };
}
