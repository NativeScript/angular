import { createEnvironmentInjector, EnvironmentInjector, Injector, Provider, ɵINJECTOR_SCOPE } from '@angular/core';
import { Event, Routes } from '@angular/router';
import { NavigationManager } from '../core/manager';
import { NavigationStack } from '../core/stack';
import { FakePresenter } from './fake-presenter';

export interface StackHarness {
  injector: EnvironmentInjector;
  manager: NavigationManager;
  presenter: FakePresenter;
  stack: NavigationStack;
  /** Every event the manager has emitted so far. */
  events: Event[];
  /** Constructor names of {@link events}, for asserting on sequences. */
  eventNames(): string[];
  destroy(): void;
}

export function createStackHarness(
  routes: Routes,
  options: { required?: boolean; providers?: Provider[] } = {},
): StackHarness {
  // `providedIn: 'root'` services are only instantiated by an injector carrying the 'root' scope.
  const root = Injector.create({
    providers: [{ provide: ɵINJECTOR_SCOPE, useValue: 'root' }, ...(options.providers ?? [])],
  });
  if (!(root instanceof EnvironmentInjector)) {
    throw new Error('Injector.create no longer returns an EnvironmentInjector');
  }
  const injector = createEnvironmentInjector([], root);
  const manager = new NavigationManager(injector);
  const presenter = new FakePresenter();
  const stack = manager.createStack({ routes, presenter, required: options.required });
  const events: Event[] = [];
  const subscription = manager.events.subscribe((event) => events.push(event));

  return {
    injector,
    manager,
    presenter,
    stack,
    events,
    eventNames: () => events.map((event) => event.constructor.name),
    destroy: () => {
      subscription.unsubscribe();
      manager.destroyStack(stack);
      injector.destroy();
      root.destroy();
    },
  };
}
