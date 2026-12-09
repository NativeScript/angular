import { isDevMode } from '@angular/core';
import { ActivatedRoute, Router, UrlTree } from '@angular/router';
import { FrameService } from '../legacy/frame.service';
import { NSLocationStrategy } from '../legacy/router/ns-location-strategy';
import {
  BackNavigationOptions,
  ExtendedNavigationBehaviorOptions,
  ExtendedNavigationExtras,
  RouterExtensions,
} from '../legacy/router/router-extensions';
import { NavigationManager } from './core/manager';
import { NavigationStack } from './core/stack';

/**
 * Legacy's `RouterExtensions` API on navigation stacks, provided under the `RouterExtensions` token.
 *
 * Navigations go to the stack `relativeTo` belongs to, else to the bound stack (inside a page: the
 * stack of that page), else to the root stack. Going back applies to the stack of `relativeTo`,
 * else to the bound stack, else to the active stack and the stacks hosting it.
 *
 * @experimental
 */
export class StackRouterExtensions extends RouterExtensions {
  constructor(
    private readonly manager: NavigationManager,
    private readonly bound: NavigationStack | null,
    locationStrategy: NSLocationStrategy,
    frameService: FrameService,
  ) {
    super((bound ?? manager.root).router, locationStrategy, frameService);
  }

  override navigate(commands: unknown[], extras?: ExtendedNavigationExtras): Promise<boolean> {
    return this.routerFor(extras?.relativeTo).navigate(commands, extras);
  }

  override navigateByUrl(url: string | UrlTree, options?: ExtendedNavigationBehaviorOptions): Promise<boolean> {
    return this.router.navigateByUrl(url, options);
  }

  override back(options?: BackNavigationOptions): Promise<boolean> {
    // Without a stack to aim at, this is a back that names no stack: it starts at the active one and
    // bubbles to the stacks hosting it.
    return options?.relativeTo || this.bound ? this.stackFor(options).back() : this.manager.back();
  }

  override canGoBack(options?: BackNavigationOptions): boolean {
    return this.stackFor(options).canGoBack();
  }

  override backToPreviousPage(options?: BackNavigationOptions): Promise<boolean> {
    return this.stackFor(options).backToPreviousPage();
  }

  override canGoBackToPreviousPage(options?: BackNavigationOptions): boolean {
    const stack = this.stackFor(options);
    return stack.chain.some((entry) => (entry.frameHost ? entry.frameHost.children : stack.entries).length > 1);
  }

  private routerFor(route: ActivatedRoute | null | undefined): Router {
    return (route && this.manager.stackForRoute(route)?.router) || this.router;
  }

  private stackFor(options: BackNavigationOptions | undefined): NavigationStack {
    if (options?.outlets && isDevMode()) {
      console.warn(
        'NativeScript router: the `outlets` option of RouterExtensions has no meaning with the experimental router and is ignored. Pass `relativeTo` to pick the stack.',
      );
    }
    return (
      (options?.relativeTo && this.manager.stackForRoute(options.relativeTo)) ||
      this.bound ||
      this.manager.active ||
      this.manager.root
    );
  }
}
