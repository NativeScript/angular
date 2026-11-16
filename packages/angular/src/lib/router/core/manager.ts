import { EnvironmentInjector } from '@angular/core';
import { Event, ExtraOptions, ROUTER_CONFIGURATION, Routes, UrlSerializer } from '@angular/router';
import { Observable, Subject } from 'rxjs';
import { RouterConfigLoader } from '../upstream/router_config_loader';
import { StackPresenter } from './model';
import { NavigationStack } from './stack';

export interface StackOptions {
  /** The route set the stack recognizes URLs against. */
  routes: Routes;
  presenter: StackPresenter;
  name?: string;
  /**
   * The stack cannot be left empty (a window root, an outlet that is on screen). A first entry that
   * is rejected without a redirect is then a navigation error instead of a cancelled navigation.
   */
  required?: boolean;
}

/** Owns every stack of the application and is the single source of navigation ids and events. */
export class NavigationManager {
  readonly urlSerializer: UrlSerializer;
  readonly configLoader: RouterConfigLoader;
  readonly options: ExtraOptions;

  private readonly eventsSubject = new Subject<Event>();
  /** Every event of every stack, in the order it happens. */
  readonly events: Observable<Event> = this.eventsSubject.asObservable();

  private readonly registered = new Set<NavigationStack>();
  private navigationIds = 0;
  private entryIds = 0;
  private stackIds = 0;

  constructor(readonly injector: EnvironmentInjector) {
    this.urlSerializer = injector.get(UrlSerializer);
    this.configLoader = injector.get(RouterConfigLoader);
    this.options = injector.get(ROUTER_CONFIGURATION, {});
  }

  get stacks(): ReadonlySet<NavigationStack> {
    return this.registered;
  }

  createStack(options: StackOptions): NavigationStack {
    const stack = new NavigationStack(this, `s${++this.stackIds}`, options);
    this.registered.add(stack);
    return stack;
  }

  destroyStack(stack: NavigationStack): void {
    if (this.registered.delete(stack)) {
      stack.dispose();
    }
  }

  /** @internal */
  nextNavigationId(): number {
    return ++this.navigationIds;
  }

  /** @internal */
  nextEntryId(): number {
    return ++this.entryIds;
  }

  /** @internal */
  emit(event: Event): void {
    this.eventsSubject.next(event);
  }
}
