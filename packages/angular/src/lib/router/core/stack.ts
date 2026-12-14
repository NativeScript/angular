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
  RouterStateSnapshot,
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
  linkRouterState,
  nextNavigationId,
  readDetachedSubtree,
  stateManagerOf,
  StockStateManager,
} from './internals';
import { GuardTrigger, NavigationContext } from './context';
import { collectDeactivationChecks, pagePaths, runDeactivationChecks, samePagePath } from './leaving';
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

/**
 * Where the navigation in flight lands: in place on the current page (`level` null), or as a new
 * page of the frame at depth `level`, the shallowest frame whose page it changes.
 */
interface Plan {
  readonly level: number | null;
  /** The frame's entries: the stack's own history, or the children of `host`. */
  readonly host: StackEntry | null;
  /** The first route of the page being replaced in the current state; it and everything below are not kept. */
  readonly replaced: ActivatedRouteSnapshot | null;
}

/** A navigation whose state the router has taken on, between the commit and the end of activation. */
type Commit = (
  | { readonly kind: 'step'; readonly step: EntryStep; readonly origin: StackEntry }
  | {
      readonly kind: 'push' | 'replace' | 'reset';
      readonly step: EntryStep;
      /** The current page of the frame being navigated, if it has one. */
      readonly origin: StackEntry | undefined;
      readonly entry: StackEntry;
      /** The entry whose page shows the frame, or `null` for the stack's own frame. */
      readonly host: StackEntry | null;
    }
) & {
  /** The parts of the URL addressed to stacks of the page, left with the page for those stacks to take. */
  readonly outlets: readonly OutletPart[];
};

/** A router-initiated removal of the top entry of a frame that is waiting for its `canDeactivate` guards. */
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
 * One navigation history, driven by a stock `Router` of its own, shown in the stack's own frame and
 * in the frames inside its pages (an unnamed `page-router-outlet` in a page's template). One router
 * navigates all of them: a navigation changes the page of the shallowest frame whose page differs,
 * and only that frame gets a native operation.
 *
 * Forward navigations run through the stock pipeline. Returning to a page never does: the pipeline
 * would run the guards and resolvers of the page again and could only do so asynchronously, while a
 * native back has already happened. The stack restores the router to the state the page was left in
 * and re-attaches what the stock activation code detached.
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
  /** The frames inside pages of this stack, and the entry whose page shows each. */
  private readonly childFrames = new Map<StackOutletHost, StackEntry>();

  private plan: Plan | null = null;
  private commit: Commit | null = null;
  /** Id of the stock navigation that undoes the last in-place step of the current page. */
  private undoingStep: number | null = null;
  private undoRequested = false;
  private leaving: Leaving | null = null;
  /** Entry the stack is putting back without the stock pipeline. */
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
            mayReuse: (curr) => this.mayReuse(curr),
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
   * The URL of this stack with the URLs of the stacks shown inside its current pages as named
   * outlets, keyed by name and id. For the root stack, the named layers too.
   */
  get urlTree(): UrlTree {
    const below = this.chain
      .flatMap((entry) => entry.embedded)
      .map((stack) => ({ key: outletKey(stack), url: stack.urlTree }));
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

  /** The pages of the stack's own frame, oldest first. */
  get entries(): readonly StackEntry[] {
    return this.history;
  }

  /** The current page of the stack's own frame. */
  get top(): StackEntry | undefined {
    return this.history[this.history.length - 1];
  }

  /**
   * The current page of each frame, outermost first: the top of the stack's own frame, then the
   * current page of the frame inside it, and so on.
   */
  get chain(): StackEntry[] {
    const chain: StackEntry[] = [];
    for (
      let entry = this.top;
      entry;
      entry = entry.childFrame ? entry.children[entry.children.length - 1] : undefined
    ) {
      chain.push(entry);
    }
    return chain;
  }

  get url(): string {
    return this.router ? this.router.url : '';
  }

  /** Every navigation event of this stack, whether the stock pipeline or the stack produced it. */
  get events(): Observable<Event> {
    return this.router.ownEvents;
  }

  /** The entry the stack's own outlet is being asked to create or show right now. */
  get activating(): StackEntry | undefined {
    return this.activatingIn(this.presenter as StackOutletHost | null);
  }

  /**
   * The entry whose page `outlet` is being asked to create or show right now: the one a navigation
   * is committing in that frame, the one the stack is returning to there, or otherwise the frame's
   * current page.
   */
  activatingIn(outlet: StackOutletHost | null): StackEntry | undefined {
    const host = (outlet && this.childFrames.get(outlet)) ?? null;
    if (this.restoring && this.restoring.frameHost === host) {
      return this.restoring;
    }
    const commit = this.commit;
    if (commit && commit.kind !== 'step' && commit.host === host) {
      return commit.entry;
    }
    const list = host ? host.children : this.history;
    return list[list.length - 1];
  }

  /** The pages of the frame `outlet` shows, oldest first. */
  entriesIn(outlet: StackOutletHost): readonly StackEntry[] {
    const host = this.childFrames.get(outlet);
    return host ? host.children : this.history;
  }

  canGoBack(): boolean {
    const chain = this.chain;
    const leaf = chain[chain.length - 1];
    return (!!leaf && leaf.steps.length > 1) || chain.some((entry) => this.frameOf(entry).length > 1);
  }

  /**
   * Binds the outlet that shows this stack's own frame. Pages are created in it and native
   * operations are handed to it, starting with the ones that were queued while there was no outlet.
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

  /**
   * Binds the outlet of the frame inside `host`'s page (an unnamed `page-router-outlet` in its
   * template). It shows the pages below `host`'s page that the router navigates to, each as a page
   * of that frame. When the frame appears, the page the router already shows below `host`'s page
   * becomes its first page.
   *
   * Returns the outlet contexts the frame's outlet is registered in, which the injectors of the
   * pages it creates get as their children's contexts, as a stock outlet's do.
   */
  attachChildFrame(host: StackEntry, outlet: StackOutletHost): ChildrenOutletContexts {
    if (host.childFrame && host.childFrame !== outlet) {
      throw new Error(
        `NativeScript router: the page '${this.router.serializeUrl(host.current.url)}' already shows a frame. A page can show one unnamed page-router-outlet without routes; give the others a name or routes.`,
      );
    }
    const contexts = this.contextsBelow(host);
    if (!contexts) {
      throw new Error(`NativeScript router: the page of entry ${host.id} is not shown, so it cannot host a frame.`);
    }
    host.childFrame = outlet;
    this.childFrames.set(outlet, host);
    if (host.children.length === 0 && pagePaths(host.state.root, host.depth + 2).length > host.depth + 1) {
      const entry = new StackEntry(this.manager.nextEntryId(), this, host.leaf.current, host);
      host.children.push(entry);
      this.enqueue({ kind: 'push', entry }, host);
    } else if (host.children.length > 0) {
      // A frame that is created again starts with the page it showed last; the pages it held
      // before went with the native frame.
      const kept = host.children[host.children.length - 1];
      for (const gone of host.children.slice(0, -1)) {
        this.discard(gone);
      }
      host.children.splice(0, host.children.length, kept);
      this.enqueue({ kind: 'push', entry: kept }, host);
    }
    contexts.onChildOutletCreated(PRIMARY_OUTLET, outlet);
    const context = contexts.getContext(PRIMARY_OUTLET);
    if (context?.route && !outlet.isActivated) {
      outlet.activateWith(context.route, context.injector);
    }
    return contexts;
  }

  /** Unbinds the outlet of a frame inside a page, when it goes away; the page keeps that frame's history. */
  detachChildFrame(outlet: StackOutletHost): void {
    const host = this.childFrames.get(outlet);
    if (!host) {
      return;
    }
    this.childFrames.delete(outlet);
    if (host.childFrame === outlet) {
      host.childFrame = null;
    }
    const contexts = this.contextsBelow(host);
    if (contexts?.getContext(PRIMARY_OUTLET)?.outlet === outlet) {
      contexts.onChildOutletDestroyed(PRIMARY_OUTLET);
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
   * as an ordinary navigation, as on the web. Otherwise the innermost frame that has a page to go
   * back to loses its current page: its `canDeactivate` guards are asked, which may be asynchronous,
   * and nothing runs for the page that is returned to.
   */
  back(): Promise<boolean> {
    if (this.disposed) {
      return Promise.resolve(false);
    }
    const chain = this.chain;
    const leaf = chain[chain.length - 1];
    if (leaf && leaf.steps.length > 1) {
      this.undoRequested = true;
      const undone = this.router.navigateByUrl(leaf.steps[leaf.steps.length - 2].url);
      this.undoRequested = false;
      return undone;
    }
    return this.backToPreviousPage();
  }

  /**
   * What shows the frame a native back of this stack goes back in: the innermost frame of the current
   * pages that has a page to go back to. `null` when no frame has one.
   */
  nativeBackFrame(): StackPresenter | null {
    for (const entry of [...this.chain].reverse()) {
      if (this.frameOf(entry).length > 1) {
        return entry.frameHost ? entry.frameHost.childFrame : this.presenter;
      }
    }
    return null;
  }

  /** Whether some frame of the stack has a page to go back to. */
  canGoBackToPreviousPage(): boolean {
    return this.chain.some((entry) => this.frameOf(entry).length > 1);
  }

  /**
   * Every page of the stack, in every frame, covered or not.
   *
   * @internal
   */
  get allEntries(): StackEntry[] {
    const all: StackEntry[] = [];
    const visit = (entries: readonly StackEntry[]) => {
      for (const entry of entries) {
        all.push(entry);
        visit(entry.children);
      }
    };
    visit(this.history);
    return all;
  }

  /** Removes the current page of the innermost frame that has a page to go back to, with every step it has taken. */
  backToPreviousPage(): Promise<boolean> {
    if (this.disposed) {
      return Promise.resolve(false);
    }
    for (const entry of [...this.chain].reverse()) {
      if (this.frameOf(entry).length > 1) {
        return this.leaveTop(entry.frameHost);
      }
    }
    return Promise.resolve(false);
  }

  /**
   * Asked by the presenter at the moment a native back starts (gesture begin, back press), when
   * the platform still lets it be refused. `outlet` is the frame going back; the stack's own frame
   * when omitted.
   *
   * Only a synchronous answer counts: by the time an asynchronous guard answers, the native
   * navigation has either finished or been abandoned.
   */
  canNativePop(outlet?: StackOutletHost): boolean {
    this.askedAboutNativePop = null;
    const list = outlet ? this.entriesIn(outlet) : this.history;
    if (list.length < 2) {
      return true;
    }
    const removed = list[list.length - 1];
    const destination = list[list.length - 2];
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
   * Reports that the native side has already removed `removed`, pages of one frame. This cannot be
   * refused: the entries are dropped synchronously, no guard or resolver runs, and a navigation that
   * was in flight is aborted because the page it started from is no longer current.
   */
  nativeRemoved(removed: readonly StackEntry[]): void {
    const first = removed[0];
    if (!first) {
      return;
    }
    const list = this.frameOf(first);
    const gone = new Set(removed);
    const dropped = list.filter((entry) => gone.has(entry)).reverse();
    if (dropped.length === 0) {
      return;
    }
    const destination = list.filter((entry) => !gone.has(entry)).pop();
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
    this.restore(first.frameHost, dropped, destination);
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
      this.plan = null;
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
      this.plan = this.planFor(event.state, this.router.currentNavigation()?.extras);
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

  /**
   * Finds the shallowest frame whose page the navigation changes. Only frames that exist count: a
   * change below the page of a frame that shows no frame inside it stays in place. `clearHistory`
   * never stays in place: it replaces the page of the innermost frame.
   */
  private planFor(target: RouterStateSnapshot, extras: StackNavigationExtras | undefined): Plan {
    const chain = this.chain;
    if (chain.length === 0) {
      return { level: 0, host: null, replaced: null };
    }
    const current = this.stateManager.routerState.snapshot;
    const last = chain[chain.length - 1];
    const depth = chain.length + (last.childFrame ? 1 : 0);
    const targetPages = pagePaths(target.root, depth);
    const currentPages = pagePaths(current.root, depth);
    const replace = (level: number): Plan => ({
      level,
      host: level === 0 ? null : chain[level - 1],
      replaced: level === 0 ? current.root : (currentPages[level]?.[0] ?? null),
    });
    for (let level = 0; level < depth; level++) {
      if (level > 0 && !targetPages[level]) {
        if (currentPages[level]) {
          // A frame cannot show nothing: leaving one without a page replaces the page that shows it.
          return replace(level - 1);
        }
        break;
      }
      if (!samePagePath(targetPages[level], currentPages[level])) {
        return replace(level);
      }
    }
    return extras?.clearHistory ? replace(chain.length - 1) : { level: null, host: null, replaced: null };
  }

  private mayReuse(curr: ActivatedRouteSnapshot): boolean {
    const replaced = this.plan?.replaced;
    return !replaced || !curr.pathFromRoot.includes(replaced);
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
    const plan = this.plan ?? { level: 0, host: null, replaced: null };
    const chain = this.chain;
    if (plan.level === null) {
      const origin = chain[chain.length - 1];
      this.commit = { kind: 'step', step, origin, outlets };
      this.leave(origin, outlets);
      return;
    }
    const list = plan.host ? plan.host.children : this.history;
    const origin = list[list.length - 1];
    const kind = !origin
      ? 'push'
      : extras.clearHistory
        ? 'reset'
        : extras.replaceUrl || origin.transient
          ? 'replace'
          : 'push';
    const entry = new StackEntry(this.manager.nextEntryId(), this, step, plan.host);
    this.commit = { kind, step, origin, entry, host: plan.host, outlets };
    this.leave(entry, outlets);
  }

  /** Leaves `parts` with the page of `entry`, for the stacks of that page to take when they start. */
  private leave(entry: StackEntry, parts: readonly OutletPart[]): void {
    for (const part of parts) {
      entry.pendingOutlets.set(part.key, part);
    }
  }

  /**
   * The part left for `stack` with the page of `entry`, or with a page of the frames around or
   * inside it: a part is left with the page a navigation changes, which is not necessarily the one
   * whose template declares the stack.
   *
   * @internal
   */
  take(entry: StackEntry, stack: NavigationStack): OutletPart | undefined {
    const candidates = [entry];
    for (let host = entry.frameHost; host; host = host.frameHost) {
      candidates.push(host);
    }
    for (
      let child = entry.children[entry.children.length - 1];
      child;
      child = child.children[child.children.length - 1]
    ) {
      candidates.push(child);
    }
    for (const candidate of candidates) {
      for (const [key, part] of candidate.pendingOutlets) {
        if (part.id === stack.id || (part.name !== null && part.name === stack.name)) {
          candidate.pendingOutlets.delete(key);
          return part;
        }
      }
    }
    return undefined;
  }

  /**
   * The stack shown in the current pages a part of a URL names: the one with that id, else the one
   * with that name used most recently. Parts written at the root of the root stack's URL can also
   * name a layer.
   */
  private targetOf(pages: readonly StackEntry[], part: OutletPart): NavigationStack | undefined {
    const candidates = pages.flatMap((entry) => entry.embedded);
    if (part.atRoot && this.manager.isRoot(this)) {
      candidates.push(...this.manager.layerStacks.filter((stack) => stack !== this && stack.name !== null));
    }
    const byId = part.id ? candidates.find((stack) => stack.id === part.id) : undefined;
    return byId ?? this.manager.latest(candidates.filter((stack) => stack.name !== null && stack.name === part.name));
  }

  /**
   * Navigates the stacks a navigation that stays on the current pages addresses. All of them have to
   * exist: a part naming a stack the pages do not show fails the navigation, and nothing moves.
   */
  private forwardNow(parts: readonly OutletPart[]): Promise<boolean> {
    const chain = this.chain;
    const targets = parts.map((part) => ({ part, stack: this.targetOf(chain, part) }));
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

  /** Hands the parts left with `entry`'s page to the stacks of the current pages that already exist. */
  private forwardPending(entry: StackEntry): void {
    const chain = this.chain;
    for (const [key, part] of [...entry.pendingOutlets]) {
      const stack = this.targetOf(chain, part);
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
    this.plan = null;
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
        this.router.serializeUrl(commit.step.url) === this.router.serializeUrl(commit.origin.current.url)
      ) {
        steps[steps.length - 1] = commit.step;
      } else {
        steps.push(commit.step);
      }
      return;
    }

    const entry = commit.entry;
    const list = commit.host ? commit.host.children : this.history;
    if (commit.kind === 'push') {
      list.push(entry);
      this.enqueue({ kind: 'push', entry }, commit.host);
      this.forwardPending(entry);
      return;
    }
    const removed = commit.kind === 'reset' ? [...list].reverse() : list.slice(-1);
    for (const gone of removed) {
      this.discard(gone);
    }
    list.length -= removed.length;
    list.push(entry);
    this.enqueue({ kind: commit.kind, entry, removed }, commit.host);
    this.forwardPending(entry);
  }

  /**
   * Activation failed after the router had taken on the new state. The stock state manager has
   * already gone back to the previous state; whatever the failed page got to create is destroyed
   * and the page it was to replace is shown again.
   */
  private undoCommit(): void {
    const commit = this.commit;
    this.commit = null;
    this.plan = null;
    this.incoming = [];
    if (commit?.kind === 'step') {
      for (const part of commit.outlets) {
        commit.origin.pendingOutlets.delete(part.key);
      }
    }
    if (!commit || commit.kind === 'step') {
      return;
    }
    if (commit.host) {
      const page = pagePaths(commit.step.state.root, commit.entry.depth + 1)[commit.entry.depth]?.[0];
      const parent = page && this.parentContextsOf(page);
      if (page && parent) {
        this.deactivate(page, parent);
      }
      this.discard(commit.entry);
      this.show(commit.origin ?? commit.host);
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

  /** The entries of the frame `entry` is a page of. */
  private frameOf(entry: StackEntry): StackEntry[] {
    return entry.frameHost ? entry.frameHost.children : this.history;
  }

  private async leaveTop(host: StackEntry | null): Promise<boolean> {
    this.interrupt();
    const list = host ? host.children : this.history;
    const removed = list[list.length - 1];
    const destination = list[list.length - 2];
    const leaving = (this.leaving = new Leaving());
    const id = nextNavigationId(this.router);
    const url = this.router.serializeUrl(destination.url);
    this.router.emitStackEvent(
      new NavigationStart(id, url, 'popstate', { navigationId: destination.leaf.current.navigationId }),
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

    this.restore(host, [removed], destination);
    this.enqueue({ kind: 'pop', removed: [removed], to: destination }, host);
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
      new NavigationStart(id, url, 'popstate', { navigationId: destination.leaf.current.navigationId }),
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
   * Makes `destination` the current page of its frame again without navigating: destroys what
   * `removed` (top first) was showing, re-attaches what was detached from `destination`, and points
   * the router's state back at it. `host` names the frame: `null` for the stack's own.
   */
  private restore(host: StackEntry | null, removed: readonly StackEntry[], destination: StackEntry | undefined): void {
    const list = host ? host.children : this.history;
    const [live] = removed;
    if (live === list[list.length - 1]) {
      if (host) {
        const page = pagePaths(this.stateManager.routerState.root, live.depth + 1)[live.depth]?.[0];
        const parent = page && this.parentContextsOf(page);
        if (page && parent) {
          this.deactivate(page, parent);
        }
      } else {
        for (const route of live.state.root.children) {
          this.deactivate(route, this.contexts);
        }
      }
    }
    for (const entry of removed) {
      this.discard(entry);
    }
    const gone = new Set(removed);
    const remaining = list.filter((entry) => !gone.has(entry));
    list.length = 0;
    list.push(...remaining);

    if (destination) {
      const leaf = destination.leaf.current;
      this.stateManager.routerState = leaf.state;
      this.stateManager.currentUrlTree = leaf.url;
      this.stateManager.rawUrlTree = leaf.rawUrl;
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
   * Puts the router's current state back in the outlets, `entry` being the page it shows in the frame
   * that changed: what was detached from it is re-attached, and whatever
   * it has no live component for (it was covered before an outlet existed, or its components were
   * destroyed by a navigation that then failed) is created again.
   */
  private show(entry: StackEntry): void {
    this.restoring = entry;
    linkRouterState(this.stateManager.routerState);
    try {
      this.reattach(entry);
      for (const route of this.stateManager.routerState.root.children) {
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
    // The stock code stores a subtree's descendants before the subtree itself; they are re-attached
    // into the outlet contexts their ancestors bring back, so outermost first.
    const stored = entry.detached
      .splice(0)
      .sort((a, b) => a.snapshot.pathFromRoot.length - b.snapshot.pathFromRoot.length);
    for (const { snapshot, handle } of stored) {
      const subtree = readDetachedSubtree(handle);
      const parent = this.parentContextsOf(snapshot, true);
      if (!parent) {
        destroyDetachedRouteHandle(handle);
        continue;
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

  /**
   * The outlet contexts `route` is activated in: those of its closest ancestor that renders a
   * component, or the stack's own. With `create`, missing contexts are created on the way.
   */
  private parentContextsOf(
    route: { pathFromRoot: ReadonlyArray<{ component: unknown; outlet: string }> },
    create = false,
  ): ChildrenOutletContexts | null {
    let parent: ChildrenOutletContexts = this.contexts;
    for (const ancestor of route.pathFromRoot.slice(0, -1)) {
      if (ancestor.component) {
        const context = create ? parent.getOrCreateContext(ancestor.outlet) : parent.getContext(ancestor.outlet);
        if (!context) {
          return null;
        }
        parent = context.children;
      }
    }
    return parent;
  }

  /** The outlet contexts below the page of `entry`, where the outlet of a frame inside it registers. */
  private contextsBelow(entry: StackEntry): ChildrenOutletContexts | null {
    const page = pagePaths(this.contextState(entry).root, entry.depth + 1)[entry.depth];
    const route = page?.[page.length - 1];
    if (!route) {
      return null;
    }
    const parent = this.parentContextsOf(route);
    return parent?.getContext(route.outlet)?.children ?? null;
  }

  /** The live router state `entry`'s page is shown with: the one being committed or the current one. */
  private contextState(entry: StackEntry) {
    const commit = this.commit;
    if (commit && commit.kind !== 'step' && (commit.entry === entry || this.isAncestor(commit.entry, entry))) {
      return commit.step.state;
    }
    return this.stateManager.routerState;
  }

  private isAncestor(descendant: StackEntry, entry: StackEntry): boolean {
    for (let host = descendant.frameHost; host; host = host.frameHost) {
      if (host === entry) {
        return true;
      }
    }
    return false;
  }

  /**
   * Lets go of everything an entry that has left the stack still holds: the pages of the frame
   * inside it, stacks embedded in its page, and components kept alive for it.
   */
  private discard(entry: StackEntry): void {
    for (const child of entry.children.splice(0)) {
      this.discard(child);
    }
    if (entry.childFrame) {
      this.childFrames.delete(entry.childFrame);
      entry.childFrame = null;
    }
    for (const stack of entry.embedded.splice(0)) {
      this.manager.destroyStack(stack);
    }
    entry.selected = null;
    for (const { handle } of entry.detached.splice(0)) {
      destroyDetachedRouteHandle(handle);
    }
  }

  /**
   * Queues `operation` for the frame inside `host`'s page, or for the stack's own frame when `host`
   * is `null`. An operation for a frame that no longer exists when its turn comes is dropped: a
   * frame created again starts from the page it showed last.
   */
  private enqueue(operation: NativeOperation, host: StackEntry | null = null): void {
    this.operations = this.operations
      .then(() => {
        if (host) {
          return host.childFrame?.perform(operation);
        }
        return this.presenter
          ? this.presenter.perform(operation)
          : new Promise<StackPresenter>((resolve) => this.unpresented.push(resolve)).then((resolved) =>
              resolved.perform(operation),
            );
      })
      .catch((error) => {
        console.error(`NativeScript router: presenting a '${operation.kind}' on stack '${this.id}' failed.`, error);
      });
  }
}
