import type { Injector } from '@angular/core';
import { NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';
import { filter, take } from 'rxjs/operators';
import { hmrLog } from './log.js';

const REPLAY_ATTEMPTS = 3;
// Router-private caches written onto route config objects. Route modules that are not re-evaluated
// keep their config objects across reboots, so these would otherwise pin classes from before the edit.
const ROUTE_CACHE_KEYS = [
  '_loadedComponent',
  '_loadedInjector',
  '_loadedNgModuleFactory',
  '_loadedRoutes',
  '_injector',
];

// Module state, per window: this runtime is evaluated once per dev session, so it outlives app reboots.
/** URL to replay in the next app; kept until one restores it, so failed reboots keep it. */
const pending = new Map<string, string>();
/** URL a rebooted app is navigating back to. */
const restoring = new Map<string, string>();

/** Saves the window's URL and drops the router caches that would pin the old app's classes. */
export function captureRoute(key: string, injector: Injector): string | undefined {
  const router = injector.get(Router, null);
  if (!router) {
    return undefined;
  }
  // A reboot during a restore keeps the restore target rather than the app's start URL.
  const url = restoring.get(key) ?? pending.get(key) ?? router.url;
  pending.set(key, url);
  clearRouteConfigCaches(router.config);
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
      await replay(router, url);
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
async function replay(router: Router, url: string): Promise<void> {
  for (let attempt = 0; attempt < REPLAY_ATTEMPTS; attempt++) {
    // `animated` is read by page-router-outlet; the stock router ignores it.
    const extras = { animated: false } as Parameters<Router['navigateByUrl']>[1];
    if (await router.navigateByUrl(url, extras).catch(() => false)) {
      return;
    }
    if (!router.getCurrentNavigation()) {
      // Rejected (a guard, a missing route) rather than superseded.
      return;
    }
    await whenNavigationSettled(router);
  }
}

export function clearRouteConfigCaches(routes: unknown[] | undefined | null): void {
  const seen = new Set<unknown>();
  const visit = (route: Record<string, unknown> | null | undefined) => {
    if (!route || typeof route !== 'object' || seen.has(route)) {
      return;
    }
    seen.add(route);
    for (const child of [route.children, route._loadedRoutes]) {
      if (Array.isArray(child)) {
        child.forEach(visit);
      }
    }
    for (const key of ROUTE_CACHE_KEYS) {
      if (!(key in route)) {
        continue;
      }
      if (key === '_injector' || key === '_loadedInjector') {
        try {
          (route[key] as { destroy?: () => void } | undefined)?.destroy?.();
        } catch {
          // already destroyed with the app
        }
      }
      delete route[key];
    }
  };
  routes?.forEach(visit as (route: unknown) => void);
}
