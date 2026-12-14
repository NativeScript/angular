import type { Injector } from '@angular/core';
import { NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';
import { NSRouteReuseStrategy, type NativeScriptHmrParticipant } from '@nativescript/angular';
import { filter, take } from 'rxjs/operators';
import { hmrLog, hmrWarn } from './log.js';

const RESTORE_GRACE_MS = 1000;
const RESTORE_TIMEOUT_MS = 10000;
const FORWARD_ATTEMPTS = 3;
const NAMED_OUTLET_URL = /\([\w-]+:/;
// Router-private caches written onto route config objects. Route modules that are not re-evaluated
// keep their config objects across reboots, so these would otherwise pin classes from before the edit.
const ROUTE_CACHE_KEYS = [
  '_loadedComponent',
  '_loadedInjector',
  '_loadedNgModuleFactory',
  '_loadedRoutes',
  '_injector',
];

interface RouteState {
  /** URL the next app boots at; kept until a booted app restores it, so failed reboots keep it. */
  pending?: string;
  /** Named-outlet URL to navigate to once the reboot's initial navigation settles. */
  forward?: string;
  /** URL being restored, from the reboot's bootstrap until shortly after navigation settles. */
  restoring?: string;
  timer?: ReturnType<typeof setTimeout>;
}

// Module state: this runtime is evaluated once per dev session, so it outlives app reboots.
const state: RouteState = {};

export const ROUTE_PARTICIPANT_KEY = '@nativescript/vite-angular:route';

export function routeParticipant(injector: Injector): NativeScriptHmrParticipant {
  return { key: ROUTE_PARTICIPANT_KEY, save: () => captureRoute(injector), restore: () => replayRoute(injector) };
}

/**
 * Start path for the app being bootstrapped, or undefined when there is nothing to restore.
 * A named-outlet URL cannot be a start path, so it boots at `/` and is replayed after the
 * initial navigation.
 */
export function hmrStartPath(): string | undefined {
  const target = state.pending;
  if (!target) {
    return undefined;
  }
  state.restoring = target;
  clearTimeout(state.timer);
  state.timer = setTimeout(endRestore, RESTORE_TIMEOUT_MS);
  if (NAMED_OUTLET_URL.test(target)) {
    state.forward = target;
    return '/';
  }
  state.forward = undefined;
  return target;
}

export function restoringRoute(): string | null {
  return state.restoring ?? null;
}

function captureRoute(injector: Injector): string | undefined {
  const router = injector.get(Router, null);
  if (!router) {
    return undefined;
  }
  // A reboot during a restore keeps the restore target rather than the interim `/`.
  state.pending = state.restoring ?? router.url;
  try {
    injector.get(NSRouteReuseStrategy, null)?.clearAllCaches();
  } catch (error) {
    // The URL is what the next app needs; a reuse cache in a bad state must not lose it.
    hmrWarn('Could not clear the route reuse caches before the reboot.', error);
  }
  clearRouteConfigCaches(router.config);
  return state.pending;
}

function replayRoute(injector: Injector): void {
  state.pending = undefined;
  if (!state.restoring) {
    return;
  }
  const router = injector.get(Router, null);
  const forward = state.forward;
  state.forward = undefined;
  if (!router) {
    endRestore();
    return;
  }
  const settled = async (succeeded: boolean) => {
    if (forward && succeeded) {
      await navigateForward(router, forward);
    }
    clearTimeout(state.timer);
    state.timer = setTimeout(endRestore, RESTORE_GRACE_MS);
  };
  if (router.navigated && !router.getCurrentNavigation()) {
    void settled(true);
    return;
  }
  router.events.pipe(filter(isNavigationSettled), take(1)).subscribe((e) => void settled(e instanceof NavigationEnd));
}

function isNavigationSettled(e: unknown): e is NavigationEnd | NavigationCancel | NavigationError {
  return e instanceof NavigationEnd || e instanceof NavigationCancel || e instanceof NavigationError;
}

/**
 * Navigations the rebooted app starts on its own (a tab view selecting its default outlet)
 * can supersede the replayed URL, so it is replayed again once the superseding one settles.
 */
async function navigateForward(router: Router, url: string): Promise<void> {
  for (let attempt = 0; attempt < FORWARD_ATTEMPTS; attempt++) {
    if (await router.navigateByUrl(url).catch(() => false)) {
      return;
    }
    if (!router.getCurrentNavigation()) {
      // Rejected (a guard, a missing route) rather than superseded.
      return;
    }
    await new Promise<void>((resolve) =>
      router.events.pipe(filter(isNavigationSettled), take(1)).subscribe(() => resolve()),
    );
  }
}

function endRestore(): void {
  clearTimeout(state.timer);
  state.timer = undefined;
  state.forward = undefined;
  if (state.restoring) {
    hmrLog(`restored route ${state.restoring}`);
    state.restoring = undefined;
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
