import { EnvironmentInjector, Injector, Provider, ɵConsole, ɵINJECTOR_SCOPE } from '@angular/core';
import { LocationStrategy } from '@angular/common';
import { Event, Routes, TitleStrategy } from '@angular/router';
import { NavigationManager } from '../core/manager';
import { NavigationStack } from '../core/stack';
import { StackLocationStrategy } from '../core/stack-router';
import { FakeHost } from './fake-host';

export interface StackHarness {
  injector: EnvironmentInjector;
  manager: NavigationManager;
  stack: NavigationStack;
  /** The stack's outlet and presenter. Attached unless the harness was created with `attach: false`. */
  host: FakeHost;
  /** Every event the manager has emitted so far. */
  events: Event[];
  /** Constructor names of {@link events}, for asserting on sequences. */
  eventNames(): string[];
  destroy(): void;
}

/** What a platform has to provide at the root for a router to exist outside a browser. */
export const PLATFORM_STUBS: Provider[] = [
  // `providedIn: 'root'` services are only instantiated by an injector carrying the 'root' scope.
  { provide: ɵINJECTOR_SCOPE, useValue: 'root' },
  { provide: EnvironmentInjector, useExisting: Injector },
  { provide: ɵConsole, useValue: { log: () => undefined, warn: () => undefined } },
  // The default strategy needs a DOM document to write the title to.
  { provide: TitleStrategy, useValue: { updateTitle: () => undefined } },
];

export function createRootInjector(providers: unknown[] = []): EnvironmentInjector {
  const root = Injector.create({
    providers: [
      ...PLATFORM_STUBS,
      {
        provide: LocationStrategy,
        useValue: new StackLocationStrategy(
          () => '',
          () => undefined,
        ),
      },
      ...(providers as Provider[]),
    ],
  });
  if (!(root instanceof EnvironmentInjector)) {
    throw new Error('Injector.create no longer returns an EnvironmentInjector');
  }
  return root;
}

export function createStackHarness(
  routes: Routes,
  options: { required?: boolean; providers?: unknown[]; attach?: boolean } = {},
): StackHarness {
  const injector = createRootInjector(options.providers);
  const manager = new NavigationManager(injector);
  const stack = manager.createStack({ routes, required: options.required });
  const host = new FakeHost();
  host.stack = stack;
  if (options.attach !== false) {
    stack.attachOutlet(host);
  }
  const events: Event[] = [];
  const subscription = manager.events.subscribe((event) => events.push(event));

  return {
    injector,
    manager,
    stack,
    host,
    events,
    eventNames: () => events.map((event) => event.constructor.name),
    destroy: () => {
      subscription.unsubscribe();
      manager.destroyStack(stack);
      injector.destroy();
    },
  };
}
