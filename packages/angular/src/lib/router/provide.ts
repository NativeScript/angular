import { EnvironmentProviders, inject, makeEnvironmentProviders } from '@angular/core';
import { RouterFeatures, Routes, withComponentInputBinding } from '@angular/router';
import { FrameService } from '../legacy/frame.service';
import { NSLocationStrategy } from '../legacy/router/ns-location-strategy';
import { INPUT_BINDER, RoutedComponentInputBinder } from '../legacy/router/router-component-input-binder';
import { RouterExtensions } from '../legacy/router/router-extensions';
import { provideAndroidBackPress } from './android-back-press';
import { NavigationManager } from './core/manager';
import { provideStackRouter } from './core/provide';
import { InertNSLocationStrategy } from './inert-location-strategy';
import { StackRouterExtensions } from './router-extensions';

const COMPONENT_INPUT_BINDING_FEATURE_KIND = (withComponentInputBinding() as unknown as { ɵkind: unknown }).ɵkind;

/**
 * Sets up the experimental NativeScript router: the root `Router` is the router of the root
 * navigation stack, shown by a `page-router-outlet` using {@link PageStackOutlet}.
 *
 * `RouterExtensions`, `nsRouterLink` and `nsRouterLinkActive` work on the navigation stacks.
 * `withComponentInputBinding()` binds route data to the inputs of the pages' components (its options
 * are not taken over).
 *
 * @experimental
 */
export function provideExperimentalNativeScriptRouter(
  routes: Routes,
  ...features: RouterFeatures[]
): EnvironmentProviders {
  const inputBinding = features.some(
    (feature) => (feature as unknown as { ɵkind: unknown }).ɵkind === COMPONENT_INPUT_BINDING_FEATURE_KIND,
  );
  return makeEnvironmentProviders([
    provideStackRouter(routes, ...features),
    provideAndroidBackPress(),
    { provide: NSLocationStrategy, useClass: InertNSLocationStrategy },
    {
      provide: RouterExtensions,
      useFactory: () =>
        new StackRouterExtensions(inject(NavigationManager), null, inject(NSLocationStrategy), inject(FrameService)),
    },
    inputBinding ? [{ provide: INPUT_BINDER, useFactory: () => new RoutedComponentInputBinder({}) }] : [],
  ]);
}
