import { isDevMode } from '@angular/core';
import {
  ActivatedRouteSnapshot,
  BaseRouteReuseStrategy,
  ChildrenOutletContexts,
  Event,
  GuardResult,
  GuardsCheckEnd,
  GuardsCheckStart,
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  NavigationSkippedCode,
  NavigationStart,
  ResolveEnd,
  ResolveStart,
  RouterStateSnapshot,
  RoutesRecognized,
  UrlTree,
} from '@angular/router';
import { firstValueFrom, lastValueFrom, Observable, of, Subject } from 'rxjs';
import { createRouterState } from '../upstream/create_router_state';
import {
  isNavigationCancelingError,
  isRedirectingNavigationCancelingError,
  redirectingNavigationError,
} from '../upstream/navigation_canceling_error';
import type { NavigationTransition } from '../upstream/navigation_transition';
import { ActivateRoutes } from '../upstream/operators/activate_routes';
import { checkGuards } from '../upstream/operators/check_guards';
import { resolveData } from '../upstream/operators/resolve_data';
import { recognize } from '../upstream/recognize';
import { createEmptyState, createEmptyStateSnapshot } from '../upstream/router_state';
import { takeUntilAbort } from '../upstream/utils/abort_signal_to_observable';
import { Checks, getAllRouteGuards } from '../upstream/utils/preactivation';
import type { NavigationManager, StackOptions } from './manager';
import { NativeOperation, StackEntry, StackNavigationExtras } from './model';

/**
 * Entries are always built against an empty previous state, so nothing is ever reused or
 * re-attached: each entry gets `ActivatedRoute` instances of its own.
 */
class EntryCreationStrategy extends BaseRouteReuseStrategy {}

class PendingNavigation {
  readonly abort = new AbortController();
  /**
   * Rejects when the navigation is cancelled. Every wait of the pipeline is raced against it, so a
   * guard, resolver or lazy load that never finishes cannot keep a cancelled navigation's caller waiting.
   */
  readonly cancelled: Promise<never>;
  done = false;

  constructor(
    readonly id: number,
    readonly url: string,
    /** The top entry when the navigation started. The navigation is only valid on top of it. */
    readonly origin: StackEntry | undefined,
  ) {
    this.cancelled = new Promise<never>((_, reject) => {
      this.abort.signal.addEventListener('abort', () => reject(new Error('Navigation cancelled')), { once: true });
    });
    // A cancellation that arrives while nothing is waiting must not surface as an unhandled rejection.
    this.cancelled.catch(() => undefined);
  }
}

/**
 * One linear history.
 *
 * Everything asynchronous (recognition, guards, resolvers, lazy loading) happens before a
 * navigation commits, while the native side is untouched. A commit is synchronous: it changes
 * `entries` and queues exactly one {@link NativeOperation}. Changes that start on the native side
 * are reported through {@link nativeRemoved} and applied synchronously, so `entries` and the native
 * stack agree again as soon as either side has been processed.
 */
export class NavigationStack {
  readonly name: string | null;

  private readonly history: StackEntry[] = [];
  private readonly eventsSubject = new Subject<Event>();
  /** Events of this stack only. */
  readonly events: Observable<Event> = this.eventsSubject.asObservable();

  private readonly creationStrategy = new EntryCreationStrategy();
  private pending: PendingNavigation | null = null;
  private operations: Promise<void> = Promise.resolve();
  /** Entry whose `canDeactivate` guards have synchronously agreed to a native pop. */
  private clearedForNativePop: StackEntry | null = null;
  private disposed = false;

  constructor(
    private readonly manager: NavigationManager,
    readonly id: string,
    private readonly options: StackOptions,
  ) {
    this.name = options.name ?? null;
  }

  get entries(): readonly StackEntry[] {
    return this.history;
  }

  get top(): StackEntry | undefined {
    return this.history[this.history.length - 1];
  }

  /** Serialized URL of the top entry, or an empty string while the stack is empty. */
  get url(): string {
    const top = this.top;
    return top ? this.manager.urlSerializer.serialize(top.url) : '';
  }

  canGoBack(): boolean {
    return this.history.length > 1;
  }

  /** Resolves once every native operation queued so far has been performed. */
  whenSettled(): Promise<void> {
    return this.operations;
  }

  navigateByUrl(url: string | UrlTree, extras: StackNavigationExtras = {}): Promise<boolean> {
    if (this.disposed) {
      return Promise.resolve(false);
    }
    const { urlSerializer, options } = this.manager;
    const tree = typeof url === 'string' ? urlSerializer.parse(url) : url;
    const serialized = urlSerializer.serialize(tree);

    this.supersedePending();

    const onSameUrlNavigation = extras.onSameUrlNavigation ?? options.onSameUrlNavigation ?? 'ignore';
    if (this.top && onSameUrlNavigation !== 'reload' && serialized === this.url) {
      this.emit(
        new NavigationSkipped(
          this.manager.nextNavigationId(),
          serialized,
          'Navigation to the URL the stack already shows was ignored.',
          NavigationSkippedCode.IgnoredSameUrlNavigation,
        ),
      );
      return Promise.resolve(false);
    }

    const navigation = this.begin(serialized);
    this.emit(new NavigationStart(navigation.id, serialized, 'imperative', null));
    return this.createEntry(navigation, tree, extras).catch((error) => this.settleFailure(navigation, error, extras));
  }

  /**
   * Removes the top entry on the router's initiative. `canDeactivate` guards run first and may be
   * asynchronous; nothing runs for the entry that is returned to.
   */
  back(): Promise<boolean> {
    if (this.disposed || this.history.length < 2) {
      return Promise.resolve(false);
    }
    this.supersedePending();

    const removed = this.history[this.history.length - 1];
    const destination = this.history[this.history.length - 2];
    const url = this.manager.urlSerializer.serialize(destination.url);
    const navigation = this.begin(url);
    this.emit(new NavigationStart(navigation.id, url, 'popstate', { navigationId: destination.navigationId }));
    return this.removeTop(navigation, removed, destination).catch((error) => this.settleFailure(navigation, error, {}));
  }

  /**
   * Asked by the presenter at the moment a native back starts (gesture begin, back press), when
   * the platform still lets it be refused.
   *
   * Only a synchronous answer counts: by the time an asynchronous guard answers, the native
   * navigation has either finished or been abandoned.
   */
  canNativePop(): boolean {
    this.clearedForNativePop = null;
    if (this.history.length < 2) {
      return true;
    }
    const removed = this.history[this.history.length - 1];
    const destination = this.history[this.history.length - 2];
    const guards = this.deactivationChecks(removed, destination.snapshot);
    if (guards.canDeactivateChecks.length === 0) {
      this.clearedForNativePop = removed;
      return true;
    }

    let answered = false;
    let result: GuardResult = true;
    of(this.transition(destination.snapshot, removed.snapshot, guards))
      .pipe(checkGuards())
      .subscribe((t) => {
        answered = true;
        result = t.guardsResult ?? true;
      })
      .unsubscribe();

    if (!answered) {
      if (isDevMode()) {
        console.warn(
          `NativeScript router: a canDeactivate guard of '${this.url}' did not answer synchronously. A native back navigation cannot wait for it, so the guard is ignored.`,
        );
      }
      this.clearedForNativePop = removed;
      return true;
    }
    if (result === true) {
      this.clearedForNativePop = removed;
      return true;
    }
    if (result !== false) {
      const redirect = redirectingNavigationError(this.manager.urlSerializer, result);
      // Nobody holds this promise; a failure is already reported as a NavigationError event.
      this.navigateByUrl(redirect.url, redirect.navigationBehaviorOptions).catch(() => undefined);
    }
    return false;
  }

  /**
   * Reports that the native side has already removed `removed`. This cannot be refused: the entries
   * are dropped, no guard or resolver runs, and a navigation that was pending on top of a removed
   * entry is cancelled.
   */
  nativeRemoved(removed: readonly StackEntry[]): void {
    const gone = new Set(removed);
    const remaining = this.history.filter((entry) => !gone.has(entry));
    if (remaining.length === this.history.length) {
      return;
    }
    const dropped = this.history.filter((entry) => gone.has(entry)).reverse();
    const destination = remaining[remaining.length - 1];
    const cleared = this.clearedForNativePop;
    this.clearedForNativePop = null;

    if (isDevMode() && destination) {
      for (const entry of dropped) {
        if (entry !== cleared && this.deactivationChecks(entry, destination.snapshot).canDeactivateChecks.length > 0) {
          console.warn(
            `NativeScript router: '${this.manager.urlSerializer.serialize(entry.url)}' was removed by a native navigation that could not be refused. Its canDeactivate guards were not consulted.`,
          );
        }
      }
    }

    if (this.pending && this.pending.origin !== destination) {
      this.cancel(
        this.pending,
        NavigationCancellationCode.SupersededByNewNavigation,
        'The stack changed before the navigation could commit.',
      );
    }

    this.history.length = 0;
    this.history.push(...remaining);

    if (destination) {
      const id = this.manager.nextNavigationId();
      const url = this.manager.urlSerializer.serialize(destination.url);
      this.emit(new NavigationStart(id, url, 'popstate', { navigationId: destination.navigationId }));
      this.emit(new NavigationEnd(id, url, url));
    }
  }

  /** @internal */
  dispose(): void {
    this.disposed = true;
    this.supersedePending();
    this.eventsSubject.complete();
  }

  private async createEntry(
    navigation: PendingNavigation,
    url: UrlTree,
    extras: StackNavigationExtras,
  ): Promise<boolean> {
    const { injector, configLoader, urlSerializer, options } = this.manager;
    const origin = navigation.origin;
    const paramsInheritanceStrategy = options.paramsInheritanceStrategy ?? 'emptyOnly';

    const recognized = await Promise.race([
      recognize(
        injector,
        configLoader,
        null,
        this.options.routes,
        url,
        urlSerializer,
        paramsInheritanceStrategy,
        navigation.abort.signal,
      ),
      navigation.cancelled,
    ]);
    if (navigation.done) {
      return false;
    }
    const target = recognized.state;
    const urlAfterRedirects = urlSerializer.serialize(recognized.tree);
    this.emit(new RoutesRecognized(navigation.id, navigation.url, urlAfterRedirects, target));

    const kind: 'push' | 'replace' | 'reset' = !origin
      ? 'push'
      : extras.clearHistory
        ? 'reset'
        : extras.replaceUrl || origin.transient
          ? 'replace'
          : 'push';
    const removed = kind === 'reset' ? [...this.history].reverse() : kind === 'replace' && origin ? [origin] : [];
    const left = removed.length > 0 ? removed : origin ? [origin] : [];

    this.emit(new GuardsCheckStart(navigation.id, navigation.url, urlAfterRedirects, target));
    let allowed = true;
    for (const entry of left) {
      allowed = this.allows(
        await this.runGuards(navigation, target, entry.snapshot, this.deactivationChecks(entry, target)),
      );
      if (navigation.done) {
        return false;
      }
      if (!allowed) {
        break;
      }
    }
    const activation = this.activationChecks(target);
    if (allowed) {
      allowed = this.allows(
        await this.runGuards(
          navigation,
          target,
          origin?.snapshot ?? createEmptyStateSnapshot(null, injector),
          activation,
        ),
      );
      if (navigation.done) {
        return false;
      }
    }
    this.emit(new GuardsCheckEnd(navigation.id, navigation.url, urlAfterRedirects, target, allowed));
    if (!allowed) {
      return this.reject(navigation);
    }

    this.emit(new ResolveStart(navigation.id, navigation.url, urlAfterRedirects, target));
    const resolved = await lastValueFrom(
      of(this.transition(target, target, activation)).pipe(
        resolveData(paramsInheritanceStrategy),
        takeUntilAbort(navigation.abort.signal),
      ),
      { defaultValue: null },
    );
    if (navigation.done) {
      return false;
    }
    if (!resolved) {
      this.cancel(
        navigation,
        NavigationCancellationCode.NoDataFromResolver,
        `At least one route resolver didn't emit any value.`,
      );
      return false;
    }
    this.emit(new ResolveEnd(navigation.id, navigation.url, urlAfterRedirects, target));

    await Promise.race([Promise.all(this.loadComponents(target.root)), navigation.cancelled]);
    if (navigation.done) {
      return false;
    }

    this.commit(navigation, recognized.tree, target, extras, kind, removed);
    this.emit(new NavigationEnd(navigation.id, navigation.url, urlAfterRedirects));
    return true;
  }

  private async removeTop(
    navigation: PendingNavigation,
    removed: StackEntry,
    destination: StackEntry,
  ): Promise<boolean> {
    const guards = this.deactivationChecks(removed, destination.snapshot);
    if (guards.canDeactivateChecks.length > 0) {
      this.emit(new GuardsCheckStart(navigation.id, navigation.url, navigation.url, destination.snapshot));
      const allowed = this.allows(await this.runGuards(navigation, destination.snapshot, removed.snapshot, guards));
      if (navigation.done) {
        return false;
      }
      this.emit(new GuardsCheckEnd(navigation.id, navigation.url, navigation.url, destination.snapshot, allowed));
      if (!allowed) {
        return this.reject(navigation);
      }
    }

    this.finish(navigation);
    this.history.pop();
    this.enqueue({ kind: 'pop', removed: [removed], to: destination });
    this.emit(new NavigationEnd(navigation.id, navigation.url, navigation.url));
    return true;
  }

  private commit(
    navigation: PendingNavigation,
    url: UrlTree,
    target: RouterStateSnapshot,
    extras: StackNavigationExtras,
    kind: 'push' | 'replace' | 'reset',
    removed: readonly StackEntry[],
  ): void {
    const { injector } = this.manager;
    const empty = createEmptyState(null, injector);
    const { state } = createRouterState(this.creationStrategy, target, empty);
    const entry: StackEntry = {
      id: this.manager.nextEntryId(),
      navigationId: navigation.id,
      url,
      snapshot: target,
      state,
      contexts: new ChildrenOutletContexts(injector),
      extras,
      transient: !!extras.skipLocationChange,
    };

    this.finish(navigation);
    this.history.length -= removed.length;
    this.history.push(entry);
    new ActivateRoutes(this.creationStrategy, state, empty, (event) => this.emit(event), false).activate(
      entry.contexts,
    );
    this.enqueue(kind === 'push' ? { kind, entry } : { kind, entry, removed });
  }

  private loadComponents(route: ActivatedRouteSnapshot): Promise<void>[] {
    const loaders: Promise<void>[] = [];
    const config = route.routeConfig as
      | (ActivatedRouteSnapshot['routeConfig'] & { _loadedComponent?: ActivatedRouteSnapshot['component'] })
      | null;
    if (config?._loadedComponent) {
      route.component = config._loadedComponent;
    } else if (config?.loadComponent) {
      const routeInjector = (route as unknown as { _environmentInjector: NavigationManager['injector'] })
        ._environmentInjector;
      loaders.push(
        this.manager.configLoader.loadComponent(routeInjector, config).then((component) => {
          route.component = component;
        }),
      );
    }
    for (const child of route.children) {
      loaders.push(...this.loadComponents(child));
    }
    return loaders;
  }

  /**
   * `canDeactivate` checks for leaving or removing `entry` when `next` ends up on top. Upstream's
   * diff decides which routes count as left, so a route that `next` shares with the entry is not
   * asked, exactly as on the web.
   *
   * Upstream lists every deactivated route; only the ones that declare a guard are kept, so an
   * empty list means nobody has to be asked.
   */
  private deactivationChecks(entry: StackEntry, next: RouterStateSnapshot): Checks {
    const canDeactivateChecks = getAllRouteGuards(next, entry.snapshot, entry.contexts).canDeactivateChecks.filter(
      (check) => !!check.route.routeConfig?.canDeactivate?.length,
    );
    return { canDeactivateChecks, canActivateChecks: [] };
  }

  /**
   * Checks for a new entry. Diffing against an empty state makes every route of the entry count as
   * newly activated, so guards and resolvers run even when the entry underneath shows the same route.
   */
  private activationChecks(target: RouterStateSnapshot): Checks {
    const { injector } = this.manager;
    const empty = createEmptyStateSnapshot(null, injector);
    return {
      canDeactivateChecks: [],
      canActivateChecks: getAllRouteGuards(target, empty, new ChildrenOutletContexts(injector)).canActivateChecks,
    };
  }

  private async runGuards(
    navigation: PendingNavigation,
    target: RouterStateSnapshot,
    current: RouterStateSnapshot,
    guards: Checks,
  ): Promise<GuardResult> {
    const checked = await firstValueFrom(
      of(this.transition(target, current, guards)).pipe(
        checkGuards((event) => this.emit(event)),
        takeUntilAbort(navigation.abort.signal),
      ),
    );
    return checked.guardsResult ?? true;
  }

  /** Throws the redirect when a guard answered with one, so it is handled like a redirecting resolver. */
  private allows(result: GuardResult): boolean {
    if (typeof result === 'boolean') {
      return result;
    }
    throw redirectingNavigationError(this.manager.urlSerializer, result);
  }

  private reject(navigation: PendingNavigation): boolean {
    if (this.options.required && this.history.length === 0) {
      throw new Error(
        `NativeScript router: the first navigation of a stack that cannot be empty ('${navigation.url}') was rejected by a guard without a redirect.`,
      );
    }
    this.cancel(navigation, NavigationCancellationCode.GuardRejected, '');
    return false;
  }

  private settleFailure(
    navigation: PendingNavigation,
    error: unknown,
    extras: StackNavigationExtras,
  ): Promise<boolean> {
    if (navigation.done) {
      return Promise.resolve(false);
    }
    if (isRedirectingNavigationCancelingError(error)) {
      this.cancel(navigation, NavigationCancellationCode.Redirect, error.message);
      return this.navigateByUrl(error.url, {
        info: extras.info,
        skipLocationChange: extras.skipLocationChange,
        replaceUrl: extras.replaceUrl,
        clearHistory: extras.clearHistory,
        ...error.navigationBehaviorOptions,
      });
    }
    if (isNavigationCancelingError(error)) {
      this.cancel(navigation, error.cancellationCode, error.message);
      return Promise.resolve(false);
    }
    this.finish(navigation);
    this.emit(new NavigationError(navigation.id, navigation.url, error));
    return Promise.reject(error);
  }

  private transition(target: RouterStateSnapshot, current: RouterStateSnapshot, guards: Checks): NavigationTransition {
    return { targetSnapshot: target, currentSnapshot: current, guards, guardsResult: null } as NavigationTransition;
  }

  private begin(url: string): PendingNavigation {
    const navigation = new PendingNavigation(this.manager.nextNavigationId(), url, this.top);
    this.pending = navigation;
    return navigation;
  }

  private supersedePending(): void {
    if (this.pending) {
      this.cancel(
        this.pending,
        NavigationCancellationCode.SupersededByNewNavigation,
        `Navigation ID ${this.pending.id} was superseded by a newer navigation.`,
      );
    }
  }

  private cancel(navigation: PendingNavigation, code: NavigationCancellationCode, reason: string): void {
    if (navigation.done) {
      return;
    }
    this.finish(navigation);
    navigation.abort.abort();
    this.emit(new NavigationCancel(navigation.id, navigation.url, reason, code));
  }

  private finish(navigation: PendingNavigation): void {
    navigation.done = true;
    if (this.pending === navigation) {
      this.pending = null;
    }
  }

  private enqueue(operation: NativeOperation): void {
    const { presenter } = this.options;
    this.operations = this.operations
      .then(() => presenter.perform(operation))
      .catch((error) => {
        console.error(`NativeScript router: presenting a '${operation.kind}' on stack '${this.id}' failed.`, error);
      });
  }

  private emit(event: Event): void {
    this.eventsSubject.next(event);
    this.manager.emit(event);
  }
}
