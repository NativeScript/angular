import { Location, LocationStrategy } from '@angular/common';
import { createEnvironmentInjector, EnvironmentInjector, isDevMode } from '@angular/core';
import {
  ActivatedRoute,
  ActivatedRouteSnapshot,
  ChildrenOutletContexts,
  destroyDetachedRouteHandle,
  DetachedRouteHandle,
  Event,
  GuardResult,
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  NavigationSkippedCode,
  NavigationStart,
  PRIMARY_OUTLET,
  RedirectCommand,
  Router,
  RouteReuseStrategy,
  Routes,
  ROUTES,
  RoutesRecognized,
  UrlHandlingStrategy,
  UrlTree,
} from '@angular/router';
import { firstValueFrom, Observable } from 'rxjs';
import {
  CommittedNavigation,
  dropNamedOutlets,
  nextNavigationId,
  readDetachedSubtree,
  stateManagerOf,
  StockStateManager,
} from './internals';
import { GuardTrigger, NavigationContext } from './context';
import { collectDeactivationChecks, runDeactivationChecks, samePage } from './leaving';
import { composeOutlets, OutletPart, outletKey, splitOutlets, withOutletExtras } from './outlets';
import type { Layer, NavigationManager, StackOptions } from './manager';
import {
  EntryStep,
  NativeOperation,
  StackEntry,
  StackNavigationExtras,
  StackOutletHost,
  StackPresenter,
} from './model';
import {
  createStackStateManager,
  StackLocationStrategy,
  StackReuseStrategy,
  StackRouter,
  StackUrlHandlingStrategy,
} from './stack-router';

/** A navigation whose state the router has taken on, between the commit and the end of activation. */
type Commit = (
  | { readonly kind: 'step'; readonly step: EntryStep; readonly origin: StackEntry }
  | {
      readonly kind: 'push' | 'replace' | 'reset';
      readonly step: EntryStep;
      readonly origin: StackEntry | undefined;
      readonly entry: StackEntry;
    }
) & {
  /** The parts of the URL addressed to stacks of the page, left with the page for those stacks to take. */
  readonly outlets: readonly OutletPart[];
};

/** A router-initiated removal of the top entry that is waiting for its `canDeactivate` guards. */
class Leaving {
  cancelled = false;
  readonly settled: Promise<null>;
  private settle!: (value: null) => void;

  constructor() {
    this.settled = new Promise<null>((resolve) => (this.settle = resolve));
  }

  cancel(): void {
    this.cancelled = true;
    this.settle(null);
  }
}

/**
 * One linear history, driven by a stock `Router` of its own.
 *
 * Forward navigations run through the stock pipeline. Returning to an entry never does: the
 * pipeline would run the guards and resolvers of the entry again and could only do so
 * asynchronously, while a native back has already happened. The stack restores the router to the
 * state the entry was left in and re-attaches what the stock activation code detached.
 */
export class NavigationStack {
  readonly name: string | null;
  /** The entry whose page this stack is shown in, or `null` for the root of a layer. */
  readonly host: StackEntry | null;
  /** The stack {@link host} belongs to. */
  readonly parent: NavigationStack | null;
  /** The layer the stack is shown in directly, or `null` when it is embedded in a page. */
  readonly layer: Layer | null;
  readonly injector: EnvironmentInjector;
  readonly router: StackRouter;
  /** What guards of this stack can inject to learn about the navigation they are asked about. */
  readonly context = new NavigationContext(this);

  private readonly contexts: ChildrenOutletContexts;
  private readonly stateManager: StockStateManager;
  private readonly history: StackEntry[] = [];

  /** Whether the stock navigation in flight stays on the page of the top entry. */
  private inPlace = false;
  private commit: Commit | null = null;
  /** Id of the stock navigation that undoes the last in-place step of the top entry. */
  private undoingStep: number | null = null;
  private undoRequested = false;
  private leaving: Leaving | null = null;
  /** Entry the stack is putting back on top without the stock pipeline. */
  private restoring: StackEntry | null = null;
  private operations: Promise<void> = Promise.resolve();
  private presenter: StackPresenter | null = null;
  /** Operations that are waiting for a presenter. */
  private readonly unpresented: Array<(presenter: StackPresenter) => void> = [];
  /** Entry whose `canDeactivate` guards have been asked about a native pop that is starting. */
  private askedAboutNativePop: StackEntry | null = null;
  /** The parts addressed to other stacks of the navigation in flight. */
  private incoming: OutletPart[] = [];
  private disposed = false;

  constructor(
    private readonly manager: NavigationManager,
    readonly id: string,
    private readonly options: StackOptions,
  ) {
    this.name = options.name ?? null;
    this.host = options.host ?? null;
    this.parent = this.host?.stack ?? null;
    this.layer = this.host ? null : (options.layer ?? null);
    this.host?.embedded.push(this);
    if (options.presenter) {
      this.presentWith(options.presenter);
    }
    const internals = manager.internals;
    this.injector = createEnvironmentInjector(
      [
        {
          provide: LocationStrategy,
          useFactory: () =>
            new StackLocationStrategy(
              () => this.url,
              () => void this.back(),
            ),
        },
        Location,
        internals.RouterConfigLoader,
        internals.NavigationTransitions,
        {
          provide: internals.StateManager,
          useFactory: () =>
            createStackStateManager(internals, {
              committed: (navigation) => this.onCommitted(navigation),
              event: (event) => this.onRouterEvent(event),
            }),
        },
        ChildrenOutletContexts,
        { provide: UrlHandlingStrategy, useValue: new StackUrlHandlingStrategy() },
        { provide: NavigationContext, useFactory: () => this.context },
        {
          provide: RouteReuseStrategy,
          useValue: new StackReuseStrategy({
            staysOnPage: () => this.inPlace,
            keepsOrigin: () => this.commit?.kind === 'push',
            storeDetached: (snapshot, handle) => this.storeDetached(snapshot, handle),
          }),
        },
        { provide: ROUTES, multi: true, useValue: options.routes },
        { provide: Router, useClass: StackRouter },
      ],
      manager.injector,
      `NavigationStack ${id}`,
    );
    this.router = this.injector.get(Router) as StackRouter;
    this.contexts = this.injector.get(ChildrenOutletContexts);
    this.stateManager = stateManagerOf(this.router);
    this.router.composite = () => this.urlTree;
  }

  /** The routes this stack recognizes URLs against. */
  get routes(): Routes {
    return this.options.routes;
  }

  /**
   * The URL of this stack with the URLs of the stacks shown inside its current page as named
   * outlets, keyed by name and id. For the root stack, the named layers too.
   */
  get urlTree(): UrlTree {
    const below = (this.top?.embedded ?? []).map((stack) => ({ key: outletKey(stack), url: stack.urlTree }));
    const atRoot = this.manager.isRoot(this)
      ? this.manager.layerStacks
          .filter((stack) => stack !== this && stack.name !== null)
          .map((stack) => ({ key: outletKey(stack), url: stack.urlTree }))
      : [];
    return composeOutlets(this.stateManager.currentUrlTree, below, atRoot);
  }

  /**
   * The first navigation of a stack whose outlet has just appeared: to the part of the URL its
   * hosting page was navigated with that names this stack, if there was one, else to `initialUrl`.
   */
  start(initialUrl = ''): Promise<boolean> {
    const part = this.host ? this.host.stack.take(this.host, this) : this.manager.takeRootPart(this);
    return part ? this.navigateByUrl(part.url, part.extras) : this.navigateByUrl(initialUrl);
  }

  get entries(): readonly StackEntry[] {
    return this.history;
  }

  get top(): StackEntry | undefined {
    return this.history[this.history.length - 1];
  }

  get url(): string {
    return this.router ? this.router.url : '';
  }

  /** Every navigation event of this stack, whether the stock pipeline or the stack produced it. */
  get events(): Observable<Event> {
    return this.router.ownEvents;
  }

  /**
   * The entry whose page the outlet is being asked to create or show right now: the one a
   * navigation is committing, the one the stack is returning to, or otherwise the top one.
   */
  get activating(): StackEntry | undefined {
    if (this.restoring) {
      return this.restoring;
    }
    return this.commit && this.commit.kind !== 'step' ? this.commit.entry : this.top;
  }

  canGoBack(): boolean {
    const top = this.top;
    return this.history.length > 1 || (!!top && top.steps.length > 1);
  }

  /**
   * Binds the outlet that shows this stack. Pages are created in it and native operations are
   * handed to it, starting with the ones that were queued while there was no outlet.
   */
  attachOutlet(outlet: StackOutletHost): void {
    this.contexts.onChildOutletCreated(PRIMARY_OUTLET, outlet);
    const context = this.contexts.getContext(PRIMARY_OUTLET);
    if (context?.route && !outlet.isActivated) {
      // What a stock outlet does when it is created after its route has been activated.
      outlet.activateWith(context.route, context.injector);
    }
    this.presentWith(outlet);
    this.manager.activated(this);
  }

  /** Whether an outlet currently shows this stack. */
  get hasOutlet(): boolean {
    return !!this.contexts.getContext(PRIMARY_OUTLET)?.outlet;
  }

  /**
   * Unbinds an outlet that is going away while the stack lives on. Operations queue up again until
   * another outlet attaches, which is then asked to create the current page anew.
   */
  detachOutlet(outlet: StackOutletHost): void {
    if (this.contexts.getContext(PRIMARY_OUTLET)?.outlet === outlet) {
      this.contexts.onChildOutletDestroyed(PRIMARY_OUTLET);
    }
    if (this.presenter === outlet) {
      this.presenter = null;
    }
  }

  private presentWith(presenter: StackPresenter): void {
    this.presenter = presenter;
    for (const resume of this.unpresented.splice(0)) {
      resume(presenter);
    }
  }

  /** Resolves once every native operation queued so far has been performed. */
  whenSettled(): Promise<void> {
    return this.operations;
  }

  navigateByUrl(url: string | UrlTree, extras: StackNavigationExtras = {}): Promise<boolean> {
    return this.disposed ? Promise.resolve(false) : this.router.navigateByUrl(url, extras);
  }

  /**
   * Undoes one step on the router's initiative. A step that stayed on the current page is undone
   * as an ordinary navigation, as on the web. Leaving the page asks its `canDeactivate` guards,
   * which may be asynchronous, and runs nothing for the entry that is returned to.
   */
  back(): Promise<boolean> {
    if (this.disposed) {
      return Promise.resolve(false);
    }
    const top = this.top;
    if (top && top.steps.length > 1) {
      this.undoRequested = true;
      const undone = this.router.navigateByUrl(top.steps[top.steps.length - 2].url);
      this.undoRequested = false;
      return undone;
    }
    return this.backToPreviousPage();
  }

  /** Removes the top entry together with every step it has taken. */
  backToPreviousPage(): Promise<boolean> {
    if (this.disposed || this.history.length < 2) {
      return Promise.resolve(false);
    }
    return this.leaveTop();
  }

  /**
   * Asked by the presenter at the moment a native back starts (gesture begin, back press), when
   * the platform still lets it be refused.
   *
   * Only a synchronous answer counts: by the time an asynchronous guard answers, the native
   * navigation has either finished or been abandoned.
   */
  canNativePop(): boolean {
    this.askedAboutNativePop = null;
    if (this.history.length < 2) {
      return true;
    }
    const removed = this.history[this.history.length - 1];
    const destination = this.history[this.history.length - 2];
    this.askedAboutNativePop = removed;
    const checks = collectDeactivationChecks(removed.snapshot, destination.snapshot, this.contexts);
    if (checks.length === 0) {
      return true;
    }

    let answered = false;
    let result: GuardResult = true;
    this.guarding('native-back', true);
    try {
      runDeactivationChecks(checks, removed.snapshot, destination.snapshot, this.injector)
        .subscribe((value) => {
          answered = true;
          result = value;
        })
        .unsubscribe();
    } finally {
      this.guarding(null);
    }

    if (!answered) {
      if (isDevMode()) {
        console.warn(
          `NativeScript router: a canDeactivate guard of '${this.url}' did not answer synchronously. A native back navigation cannot wait for it, so the guard is ignored.`,
        );
      }
      return true;
    }
    if (result === true) {
      return true;
    }
    this.askedAboutNativePop = null;
    if (result !== false) {
      this.redirect(result).catch(() => undefined);
    }
    return false;
  }

  /**
   * Reports that the native side has already removed `removed`. This cannot be refused: the
   * entries are dropped synchronously, no guard or resolver runs, and a navigation that was in
   * flight is aborted because the entry it started from is no longer on top.
   */
  nativeRemoved(removed: readonly StackEntry[]): void {
    const gone = new Set(removed);
    const dropped = this.history.filter((entry) => gone.has(entry)).reverse();
    if (dropped.length === 0) {
      return;
    }
    const destination = this.history.filter((entry) => !gone.has(entry)).pop();
    const asked = this.askedAboutNativePop;
    this.askedAboutNativePop = null;

    if (isDevMode() && destination) {
      for (const entry of dropped) {
        const guarded = collectDeactivationChecks(entry.snapshot, destination.snapshot, this.contexts).length > 0;
        if (guarded && entry !== asked) {
          console.warn(
            `NativeScript router: '${this.router.serializeUrl(entry.url)}' was removed by a native navigation that could not be refused. Its canDeactivate guards were not consulted.`,
          );
        }
      }
    }

    this.interrupt();
    this.restore(dropped, destination);
    if (destination) {
      this.announceReturn(nextNavigationId(this.router), destination);
    }
  }

  /** @internal */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.interrupt();
    const top = this.top;
    if (top) {
      for (const route of top.state.root.children) {
        this.deactivate(route, this.contexts);
      }
    }
    for (const entry of this.history) {
      this.discard(entry);
    }
    this.history.length = 0;
    if (this.host) {
      const index = this.host.embedded.indexOf(this);
      if (index >= 0) {
        this.host.embedded.splice(index, 1);
      }
      if (this.host.selected === this) {
        this.host.selected = null;
      }
    }
    this.injector.destroy();
  }

  private onRouterEvent(event: unknown): void {
    if (event instanceof NavigationSkipped) {
      const navigation = this.router.currentNavigation();
      const parts = navigation ? withOutletExtras(splitOutlets(navigation.initialUrl).parts, navigation.extras) : [];
      if (event.code === NavigationSkippedCode.IgnoredSameUrlNavigation && parts.length > 0) {
        this.router.forward(this.forwardNow(parts));
      }
    } else if (event instanceof NavigationStart) {
      this.guarding(this.undoRequested ? 'back' : 'forward');
      this.leaving?.cancel();
      this.inPlace = false;
      this.undoingStep = this.undoRequested ? event.id : null;
      const navigation = this.router.currentNavigation();
      this.incoming = navigation ? withOutletExtras(splitOutlets(navigation.initialUrl).parts, navigation.extras) : [];
    } else if (event instanceof RoutesRecognized) {
      const redirected = withOutletExtras(
        splitOutlets(this.router.parseUrl(event.urlAfterRedirects)).parts,
        this.router.currentNavigation()?.extras,
      );
      if (redirected.length > 0) {
        dropNamedOutlets(event.state);
        const keys = new Set(redirected.map((part) => part.key));
        this.incoming = [...this.incoming.filter((part) => !keys.has(part.key)), ...redirected];
      }
      const top = this.top;
      const extras: StackNavigationExtras | undefined = this.router.currentNavigation()?.extras;
      this.inPlace = !!top && !extras?.clearHistory && samePage(event.state, top.snapshot);
    } else if (event instanceof NavigationEnd) {
      this.guarding(null);
      this.router.forgetReturn();
      this.finish();
      this.manager.activated(this);
    } else if (event instanceof NavigationError) {
      this.guarding(null);
      this.undoCommit();
    } else if (event instanceof NavigationCancel) {
      this.guarding(null);
      this.undoCommit();
      if (
        this.options.required &&
        this.history.length === 0 &&
        event.code === NavigationCancellationCode.GuardRejected
      ) {
        // Deferred so that the error is reported after the cancellation it is about.
        void Promise.resolve().then(() => this.reportEmpty(event));
      }
    }
  }

  private reportEmpty(rejection: NavigationCancel): void {
    if (this.disposed || this.history.length > 0 || this.router.currentNavigation()) {
      return;
    }
    const error = new Error(
      `NativeScript router: the first navigation of a stack that cannot be empty ('${rejection.url}') was rejected by a guard without a redirect.`,
    );
    console.error(error.message);
    this.router.emitStackEvent(new NavigationError(rejection.id, rejection.url, error));
  }

  private onCommitted(navigation: CommittedNavigation): void {
    const origin = this.top;
    const extras: StackNavigationExtras = navigation.extras;
    const step: EntryStep = {
      navigationId: navigation.id,
      url: this.stateManager.currentUrlTree,
      rawUrl: this.stateManager.rawUrlTree,
      state: this.stateManager.routerState,
      extras,
      transient: !!extras.skipLocationChange,
    };
    const outlets = this.incoming;
    this.incoming = [];
    if (this.inPlace && origin) {
      this.commit = { kind: 'step', step, origin, outlets };
      this.leave(origin, outlets);
      return;
    }
    const kind = !origin
      ? 'push'
      : extras.clearHistory
        ? 'reset'
        : extras.replaceUrl || origin.transient
          ? 'replace'
          : 'push';
    const entry = new StackEntry(this.manager.nextEntryId(), this, step);
    this.commit = { kind, step, origin, entry, outlets };
    this.leave(entry, outlets);
  }

  /** Leaves `parts` with the page of `entry`, for the stacks of that page to take when they start. */
  private leave(entry: StackEntry, parts: readonly OutletPart[]): void {
    for (const part of parts) {
      entry.pendingOutlets.set(part.key, part);
    }
  }

  /** @internal */
  take(entry: StackEntry, stack: NavigationStack): OutletPart | undefined {
    for (const [key, part] of entry.pendingOutlets) {
      if (part.id === stack.id || (part.name !== null && part.name === stack.name)) {
        entry.pendingOutlets.delete(key);
        return part;
      }
    }
    return undefined;
  }

  /**
   * The stack of `entry`'s page a part of a URL names: the one with that id, else the one with that
   * name used most recently. Parts written at the root of the root stack's URL can also name a layer.
   */
  private targetOf(entry: StackEntry, part: OutletPart): NavigationStack | undefined {
    const candidates = [...entry.embedded];
    if (part.atRoot && this.manager.isRoot(this)) {
      candidates.push(...this.manager.layerStacks.filter((stack) => stack !== this && stack.name !== null));
    }
    const byId = part.id ? candidates.find((stack) => stack.id === part.id) : undefined;
    return byId ?? this.manager.latest(candidates.filter((stack) => stack.name !== null && stack.name === part.name));
  }

  /**
   * Navigates the stacks a navigation that stays on the current page addresses. All of them have to
   * exist: a part naming a stack the page does not show fails the navigation, and nothing moves.
   */
  private forwardNow(parts: readonly OutletPart[]): Promise<boolean> {
    const top = this.top;
    const targets = parts.map((part) => ({ part, stack: top ? this.targetOf(top, part) : undefined }));
    const missing = targets.filter((target) => !target.stack).map((target) => target.part.key);
    if (missing.length > 0) {
      return Promise.reject(
        new Error(
          `NativeScript router: '${this.router.serializeUrl(this.stateManager.currentUrlTree)}' shows no stack for the outlet${missing.length > 1 ? 's' : ''} ${missing.map((key) => `'${key}'`).join(', ')}.`,
        ),
      );
    }
    return Promise.all(targets.map(({ part, stack }) => stack!.navigateByUrl(part.url, part.extras))).then((results) =>
      results.some(Boolean),
    );
  }

  /** Hands the parts left with `entry`'s page to the stacks of that page that already exist. */
  private forwardPending(entry: StackEntry): void {
    for (const [key, part] of [...entry.pendingOutlets]) {
      const stack = this.targetOf(entry, part);
      if (stack) {
        entry.pendingOutlets.delete(key);
        stack.navigateByUrl(part.url, part.extras).catch((error) => {
          console.error(`NativeScript router: navigating stack '${stack.id}' to the outlet '${key}' failed.`, error);
        });
      }
    }
  }

  /** Activation succeeded: the committed navigation becomes history and, for a page, a native operation. */
  private finish(): void {
    const commit = this.commit;
    this.commit = null;
    if (!commit) {
      return;
    }
    if (commit.kind === 'step') {
      this.forwardPending(commit.origin);
      const steps = commit.origin.steps;
      if (this.undoingStep === commit.step.navigationId) {
        steps.pop();
        steps[steps.length - 1] = commit.step;
      } else if (
        commit.step.extras.replaceUrl ||
        commit.origin.transient ||
        // A reload is not a step of its own: undoing it would navigate to the URL already shown.
        this.router.serializeUrl(commit.step.url) === this.router.serializeUrl(commit.origin.url)
      ) {
        steps[steps.length - 1] = commit.step;
      } else {
        steps.push(commit.step);
      }
      return;
    }

    const entry = commit.entry;
    if (commit.kind === 'push') {
      this.history.push(entry);
      this.enqueue({ kind: 'push', entry });
      this.forwardPending(entry);
      return;
    }
    const removed = commit.kind === 'reset' ? [...this.history].reverse() : this.history.slice(-1);
    for (const gone of removed) {
      this.discard(gone);
    }
    this.history.length -= removed.length;
    this.history.push(entry);
    this.enqueue({ kind: commit.kind, entry, removed });
    this.forwardPending(entry);
  }

  /**
   * Activation failed after the router had taken on the new state. The stock state manager has
   * already gone back to the previous state; whatever the failed page got to create is destroyed
   * and the origin is shown again.
   */
  private undoCommit(): void {
    const commit = this.commit;
    this.commit = null;
    this.incoming = [];
    if (commit?.kind === 'step') {
      for (const part of commit.outlets) {
        commit.origin.pendingOutlets.delete(part.key);
      }
    }
    if (!commit || commit.kind === 'step') {
      return;
    }
    for (const route of commit.step.state.root.children) {
      this.deactivate(route, this.contexts);
    }
    if (commit.origin) {
      this.show(commit.origin);
    }
  }

  private storeDetached(snapshot: ActivatedRouteSnapshot, handle: DetachedRouteHandle): void {
    this.commit?.origin?.detached.push({ snapshot, handle });
  }

  private async leaveTop(): Promise<boolean> {
    this.interrupt();
    const removed = this.history[this.history.length - 1];
    const destination = this.history[this.history.length - 2];
    const leaving = (this.leaving = new Leaving());
    const id = nextNavigationId(this.router);
    const url = this.router.serializeUrl(destination.url);
    this.router.emitStackEvent(
      new NavigationStart(id, url, 'popstate', { navigationId: destination.current.navigationId }),
    );

    const checks = collectDeactivationChecks(removed.snapshot, destination.snapshot, this.contexts);
    let result: GuardResult = true;
    if (checks.length > 0) {
      this.guarding('back', false);
      const answer = await Promise.race([
        firstValueFrom(runDeactivationChecks(checks, removed.snapshot, destination.snapshot, this.injector)),
        leaving.settled,
      ]).finally(() => this.guarding(null));
      if (this.leaving === leaving) {
        this.leaving = null;
      }
      if (answer === null || leaving.cancelled) {
        this.router.emitStackEvent(
          new NavigationCancel(
            id,
            url,
            'The stack changed before the navigation could commit.',
            NavigationCancellationCode.SupersededByNewNavigation,
          ),
        );
        return false;
      }
      result = answer;
    } else {
      this.leaving = null;
    }

    if (result !== true) {
      const code = result === false ? NavigationCancellationCode.GuardRejected : NavigationCancellationCode.Redirect;
      this.router.emitStackEvent(new NavigationCancel(id, url, '', code));
      return result === false ? false : this.redirect(result);
    }

    this.restore([removed], destination);
    this.enqueue({ kind: 'pop', removed: [removed], to: destination });
    this.router.recordReturn(id, destination.url);
    this.router.emitStackEvent(new NavigationEnd(id, url, url));
    return true;
  }

  private guarding(trigger: GuardTrigger | null, synchronous = false): void {
    this.context.navigation = trigger ? { stack: this, trigger, synchronous } : null;
  }

  private redirect(target: UrlTree | RedirectCommand): Promise<boolean> {
    return target instanceof RedirectCommand
      ? this.navigateByUrl(target.redirectTo, target.navigationBehaviorOptions)
      : this.navigateByUrl(target);
  }

  private announceReturn(id: number, destination: StackEntry): void {
    const url = this.router.serializeUrl(destination.url);
    this.router.emitStackEvent(
      new NavigationStart(id, url, 'popstate', { navigationId: destination.current.navigationId }),
    );
    this.router.recordReturn(id, destination.url);
    this.router.emitStackEvent(new NavigationEnd(id, url, url));
  }

  /** Stops whatever is waiting to change the stack: a stock navigation in flight, or a pending removal. */
  private interrupt(): void {
    this.leaving?.cancel();
    this.leaving = null;
    this.router.currentNavigation()?.abort();
  }

  /**
   * Makes `destination` the top entry again without navigating: destroys what `removed` (top first)
   * was showing, re-attaches what was detached from `destination`, and points the router's state back at it.
   */
  private restore(removed: readonly StackEntry[], destination: StackEntry | undefined): void {
    const [live, ...covered] = removed;
    if (live === this.top) {
      for (const route of live.state.root.children) {
        this.deactivate(route, this.contexts);
      }
    }
    for (const entry of removed) {
      this.discard(entry);
    }
    const gone = new Set(removed);
    const remaining = this.history.filter((entry) => !gone.has(entry));
    this.history.length = 0;
    this.history.push(...remaining);

    if (destination) {
      this.stateManager.routerState = destination.state;
      this.stateManager.currentUrlTree = destination.url;
      this.stateManager.rawUrlTree = destination.current.rawUrl;
      this.show(destination);
    }
  }

  /** Mirrors what the stock activation code does for a route that is neither reused nor detached. */
  private deactivate(route: ActivatedRoute, parent: ChildrenOutletContexts): void {
    const context = parent.getContext(route.outlet);
    const below = context && route.component ? context.children : parent;
    for (const child of route.children) {
      this.deactivate(child, below);
    }
    if (context) {
      if (context.outlet) {
        context.outlet.deactivate();
        context.children.onOutletDeactivated();
      }
      context.attachRef = null;
      context.route = null;
    }
  }

  /**
   * Puts `entry`'s page back in the outlets: what was detached from it is re-attached, and whatever
   * it has no live component for (it was covered before an outlet existed, or its components were
   * destroyed by a navigation that then failed) is created again.
   */
  private show(entry: StackEntry): void {
    this.restoring = entry;
    try {
      this.reattach(entry);
      for (const route of entry.state.root.children) {
        this.activate(route, this.contexts);
      }
    } finally {
      this.restoring = null;
    }
  }

  /** Mirrors what the stock activation code does for a route it has to create a component for. */
  private activate(route: ActivatedRoute, parent: ChildrenOutletContexts): void {
    let below = parent;
    if (route.component) {
      const context = parent.getOrCreateContext(route.outlet);
      if (context.route !== route) {
        context.attachRef = null;
        context.route = route;
        context.outlet?.activateWith(route, context.injector);
      }
      below = context.children;
    }
    for (const child of route.children) {
      this.activate(child, below);
    }
  }

  /** Mirrors what the stock activation code does when a reuse strategy hands a stored subtree back. */
  private reattach(entry: StackEntry): void {
    for (const { snapshot, handle } of entry.detached.splice(0)) {
      const subtree = readDetachedSubtree(handle);
      let parent = this.contexts;
      for (const ancestor of snapshot.pathFromRoot.slice(0, -1)) {
        if (ancestor.component) {
          parent = parent.getOrCreateContext(ancestor.outlet).children;
        }
      }
      const context = parent.getOrCreateContext(snapshot.outlet);
      context.children.onOutletReAttached(subtree.contexts);
      context.attachRef = subtree.componentRef;
      context.route = subtree.route.value;
      if (context.outlet && subtree.componentRef) {
        context.outlet.attach(subtree.componentRef, subtree.route.value);
      }
    }
  }

  /** Lets go of everything an entry that has left the stack still holds: stacks embedded in its page, and components kept alive for it. */
  private discard(entry: StackEntry): void {
    for (const stack of entry.embedded.splice(0)) {
      this.manager.destroyStack(stack);
    }
    entry.selected = null;
    for (const { handle } of entry.detached.splice(0)) {
      destroyDetachedRouteHandle(handle);
    }
  }

  private enqueue(operation: NativeOperation): void {
    this.operations = this.operations
      .then(() =>
        this.presenter
          ? this.presenter.perform(operation)
          : new Promise<StackPresenter>((resolve) => this.unpresented.push(resolve)).then((presenter) =>
              presenter.perform(operation),
            ),
      )
      .catch((error) => {
        console.error(`NativeScript router: presenting a '${operation.kind}' on stack '${this.id}' failed.`, error);
      });
  }
}
