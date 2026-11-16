import type {
  ChildrenOutletContexts,
  NavigationBehaviorOptions,
  RouterState,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router';

export interface StackNavigationExtras extends NavigationBehaviorOptions {
  /** Makes the destination the only entry of the stack. */
  clearHistory?: boolean;
}

/** One page of a stack. It owns its router state, so entries never share `ActivatedRoute` instances. */
export interface StackEntry {
  readonly id: number;
  /** Navigation that created the entry; reported as `restoredState` when the entry is returned to. */
  readonly navigationId: number;
  readonly url: UrlTree;
  readonly snapshot: RouterStateSnapshot;
  readonly state: RouterState;
  readonly contexts: ChildrenOutletContexts;
  readonly extras: StackNavigationExtras;
  /** Shown but not kept: the next forward navigation removes it from the stack. */
  readonly transient: boolean;
}

/**
 * The single native change a committed navigation asks for. `removed` lists entries top first.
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
 */
export interface StackPresenter {
  perform(operation: NativeOperation): void | Promise<void>;
}
