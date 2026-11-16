import { EnvironmentProviders } from '@angular/core';
import { RouterFeatures, Routes } from '@angular/router';
import { provideStackRouter } from './core/provide';

/**
 * Sets up the experimental NativeScript router: the root `Router` is the router of the root
 * navigation stack, shown by a `page-router-outlet` using {@link PageStackOutlet}.
 *
 * Not compatible with the legacy router's services (`RouterExtensions`, `NSLocationStrategy`,
 * `NSRouteReuseStrategy`, `nsRouterLink`), and does not support `withComponentInputBinding()` yet.
 *
 * @experimental
 */
export function provideExperimentalNativeScriptRouter(
  routes: Routes,
  ...features: RouterFeatures[]
): EnvironmentProviders {
  return provideStackRouter(routes, ...features);
}
