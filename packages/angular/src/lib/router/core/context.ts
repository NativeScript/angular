import type { NavigationStack } from './stack';

/**
 * What a navigation whose guards are running was started by:
 * - `forward`: a navigation through the router (`navigate`, a link, a redirect);
 * - `back`: the router going back (`back()`, `backToPreviousPage()`, `Location.back()`);
 * - `native-back`: the platform about to go back (a back button or gesture), which it lets the
 *   guards refuse only at that moment.
 */
export type GuardTrigger = 'forward' | 'back' | 'native-back';

export interface GuardNavigation {
  readonly stack: NavigationStack;
  readonly trigger: GuardTrigger;
  /** Only an answer given synchronously counts; one given later is ignored. */
  readonly synchronous: boolean;
}

/**
 * Injectable in guards: describes the navigation they are being asked about, which plain Angular
 * guards cannot tell apart (a native back has to be answered synchronously, a router back need not).
 */
export class NavigationContext {
  /** @internal */
  navigation: GuardNavigation | null = null;

  constructor(readonly stack: NavigationStack) {}

  /** The navigation whose guards are running, or `null` when none is. */
  get current(): GuardNavigation | null {
    return this.navigation;
  }
}
