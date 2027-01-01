import { ErrorHandler, type Injector } from '@angular/core';
import { NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';
import { filter, take } from 'rxjs/operators';
import { hmrLog } from '../log.js';
import type { HmrRebootHook } from '../reboot.js';

const REPLAY_ATTEMPTS = 3;
// Module state, per window: this runtime is evaluated once per dev session, so it outlives app reboots.
/** URL to replay in the next app; kept until one restores it, so failed reboots keep it. */
const pending = new Map<string, string>();
/** URL a rebooted app is navigating back to. */
const restoring = new Map<string, string>();

/** Navigates each window of a rebooted app back to the URL it was on. */
export const routeRestoration: HmrRebootHook = {
  name: 'route restoration',
  capture: ({ key, injector }) => void captureRoute(key, injector),
  restore: ({ key, injector }) => restoreRoute(key, injector),
};

/** Saves the window's URL. */
export function captureRoute(key: string, injector: Injector): string | undefined {
  const router = injector.get(Router, null);
  if (!router) {
    return undefined;
  }
  // A reboot during a restore keeps the restore target rather than the app's start URL.
  const url = restoring.get(key) ?? pending.get(key) ?? router.url;
  pending.set(key, url);
  return url;
}

/**
 * Navigates the rebooted app back to the saved URL once its initial navigation settled. The
 * app boots at its start route, so the replay lands on top of it and back returns there.
 */
export async function restoreRoute(key: string, injector: Injector): Promise<void> {
  const url = pending.get(key);
  const router = injector.get(Router, null);
  if (!url || !router) {
    return;
  }
  pending.delete(key);
  restoring.set(key, url);
  try {
    await whenNavigationSettled(router);
    if (router.url !== url) {
      await replay(router, url, injector);
    }
    hmrLog(`restored route ${url}`);
  } finally {
    restoring.delete(key);
  }
}

function whenNavigationSettled(router: Router): Promise<unknown> {
  if (router.navigated && !router.getCurrentNavigation()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => router.events.pipe(filter(isNavigationSettled), take(1)).subscribe(resolve));
}

function isNavigationSettled(e: unknown): e is NavigationEnd | NavigationCancel | NavigationError {
  return e instanceof NavigationEnd || e instanceof NavigationCancel || e instanceof NavigationError;
}

/**
 * Navigations the rebooted app starts on its own (a tab view selecting its default outlet)
 * can supersede the replayed URL, so it is replayed again once the superseding one settles.
 */
async function replay(router: Router, url: string, injector: Injector): Promise<void> {
  for (let attempt = 0; attempt < REPLAY_ATTEMPTS; attempt++) {
    // `animated` is read by page-router-outlet; the stock router ignores it.
    const extras = { animated: false } as Parameters<Router['navigateByUrl']>[1];
    const navigated = await router.navigateByUrl(url, extras).catch((error: unknown) => {
      reportNavigationError(injector, error);
      return false;
    });
    if (navigated) {
      return;
    }
    if (!router.getCurrentNavigation()) {
      // Rejected (a guard, a missing route) rather than superseded.
      return;
    }
    await whenNavigationSettled(router);
  }
}

/**
 * The router rejects a navigation with what a guard, resolver or the routed component's
 * constructor or `ngOnInit` threw. Reported like Angular reports its initial navigation's.
 */
function reportNavigationError(injector: Injector, error: unknown): void {
  const handler = injector.get(ErrorHandler, null);
  if (handler) {
    handler.handleError(error);
  } else {
    console.error(error);
  }
}
