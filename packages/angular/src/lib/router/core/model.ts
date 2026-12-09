import type { OutletPart } from './outlets';
import type { NavigationStack } from './stack';
import type {
  ActivatedRouteSnapshot,
  RouterOutletContract,
  DetachedRouteHandle,
  NavigationBehaviorOptions,
  RouterState,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router';

export interface StackNavigationExtras extends NavigationBehaviorOptions {
  /** Makes the destination the only entry of the stack. */
  clearHistory?: boolean;
  /**
   * Options for the navigations of the stacks a URL addresses through named outlets, keyed by the
   * outlet as written in the URL or by stack name: `{ tab1: { clearHistory: true } }`.
   */
  outletExtras?: Record<string, StackNavigationExtras>;
}

/** One router state an entry has shown. An entry gains a step for each navigation that stays on its page. */
export interface EntryStep {
  readonly navigationId: number;
  readonly url: UrlTree;
  readonly rawUrl: UrlTree;
  readonly state: RouterState;
  readonly extras: StackNavigationExtras;
  /** Shown but not kept: the next forward navigation replaces it. */
  readonly transient: boolean;
}

/** A subtree the stock activation code detached when the entry was covered by another page. */
export interface DetachedRoute {
  readonly snapshot: ActivatedRouteSnapshot;
  readonly handle: DetachedRouteHandle;
}

/**
 * One page of a stack, in the stack's own frame or in a frame shown inside one of its pages (an
 * unnamed `page-router-outlet` in the page's template). Page entries never share `ActivatedRoute`
 * instances with each other, so an entry that is covered keeps showing its own state until it is
 * returned to.
 */
export class StackEntry {
  /**
   * In-place states of this page, oldest first: navigations that changed no frame's page.
   *
   * @internal
   */
  readonly steps: EntryStep[];
  /** @internal */
  readonly detached: DetachedRoute[] = [];
  /**
   * The stacks shown inside this entry's page (tabs, nested frames). The entry owns them: they are
   * destroyed when it leaves its stack, by whatever path.
   *
   * @internal
   */
  readonly embedded: NavigationStack[] = [];
  /**
   * The embedded stack the user is looking at, when the page shows several.
   *
   * @internal
   */
  selected: NavigationStack | null = null;
  /**
   * Parts of URLs addressed to stacks of this page that did not exist yet when the page was
   * navigated to; each is taken by the stack it names when that stack starts. Keyed as written.
   *
   * @internal
   */
  readonly pendingOutlets = new Map<string, OutletPart>();
  /**
   * The pages of the frame shown inside this entry's page, oldest first. They belong to this entry
   * and go with it.
   *
   * @internal
   */
  readonly children: StackEntry[] = [];
  /**
   * What shows the frame inside this entry's page, while it exists.
   *
   * @internal
   */
  childFrame: StackOutletHost | null = null;
  /** 0 for a page of the stack's own frame, 1 for a page of a frame inside one of those, and so on. */
  readonly depth: number;

  constructor(
    readonly id: number,
    /** Known from the moment the entry is created, before it is part of the stack's history. */
    readonly stack: NavigationStack,
    first: EntryStep,
    /** The entry whose page shows the frame this entry is a page of; `null` in the stack's own frame. */
    readonly frameHost: StackEntry | null = null,
  ) {
    this.steps = [first];
    this.depth = frameHost ? frameHost.depth + 1 : 0;
  }

  /** The latest in-place state of this page itself. */
  get current(): EntryStep {
    return this.steps[this.steps.length - 1];
  }

  /**
   * The entry the user sees below this one: the current page of the frame inside this page, of the
   * frame inside that one, and so on; this entry when its page shows no frame. Its state is the state
   * of the whole stack whenever this entry is current.
   */
  get leaf(): StackEntry {
    const child = this.children[this.children.length - 1];
    return child ? child.leaf : this;
  }

  get url(): UrlTree {
    return this.leaf.current.url;
  }

  get state(): RouterState {
    return this.leaf.current.state;
  }

  get snapshot(): RouterStateSnapshot {
    return this.leaf.current.state.snapshot;
  }

  get transient(): boolean {
    return this.current.transient;
  }
}

/**
 * The single native change a committed page navigation asks for. `removed` lists entries top first.
 * Navigations that stay on the current page produce no operation.
 */
export type NativeOperation =
  | { readonly kind: 'push'; readonly entry: StackEntry }
  | { readonly kind: 'pop'; readonly removed: readonly StackEntry[]; readonly to: StackEntry }
  | { readonly kind: 'replace'; readonly entry: StackEntry; readonly removed: readonly StackEntry[] }
  | { readonly kind: 'reset'; readonly entry: StackEntry; readonly removed: readonly StackEntry[] };

/**
 * Applies committed navigations to whatever shows the stack.
 *
 * Operations of one stack are handed over strictly one at a time: the next one is not started
 * until the promise returned for the previous one has settled.
 *
 * An operation describes the state to reach, not a movement to perform. The native side can get
 * there first (the user swipes back while a `pop` is still queued), so a presenter has to treat an
 * operation whose result is already shown as done.
 */
export interface StackPresenter {
  perform(operation: NativeOperation): void | Promise<void>;
}

/**
 * What shows a frame of a stack (its own, or one inside one of its pages): the outlet its pages are
 * created in, which also drives the native side.
 */
export type StackOutletHost = RouterOutletContract & StackPresenter;
