import {
  APP_BOOTSTRAP_LISTENER,
  ApplicationInitStatus,
  ApplicationRef,
  Binding,
  ComponentRef,
  createComponent,
  DirectiveWithBindings,
  ErrorHandler,
  NgZone,
  Type,
} from '@angular/core';
import { View } from '@nativescript/core';

export interface BootstrapComponentOptions {
  /** The view the component is created in, such as the `host` of a window context. */
  hostElement?: View;
  /** Directives applied to the component's host, such as the `directives` of a window context. */
  directives?: (Type<unknown> | DirectiveWithBindings<unknown>)[];
  bindings?: Binding[];
}

/**
 * Bootstraps a root component into an existing application, like `ApplicationRef.bootstrap()`:
 * the component is attached to the application, rendered, listed in `appRef.components`, and
 * `APP_BOOTSTRAP_LISTENER`s (the router's initial navigation among them) run for it.
 *
 * Use it instead of `appRef.bootstrap(component, { hostElement })`, which only accepts a DOM
 * `Element` as host and throws on NativeScript, where `Element` is not defined.
 */
export function bootstrapComponent<C>(
  appRef: ApplicationRef,
  component: Type<C>,
  options: BootstrapComponentOptions = {},
): ComponentRef<C> {
  const injector = appRef.injector;
  return injector.get(NgZone).run(() => {
    if (!injector.get(ApplicationInitStatus).done) {
      throw new Error('Cannot bootstrap as there are still asynchronous initializers running.');
    }
    appRef.componentTypes.push(component);
    const componentRef = createComponent(component, {
      environmentInjector: injector,
      hostElement: options.hostElement as unknown as Element,
      directives: options.directives,
      bindings: options.bindings,
    });
    componentRef.onDestroy(() => {
      appRef.detachView(componentRef.hostView);
      const index = appRef.components.indexOf(componentRef);
      if (index > -1) {
        appRef.components.splice(index, 1);
      }
    });
    appRef.attachView(componentRef.hostView);
    try {
      appRef.tick();
    } catch (err) {
      injector.get(ErrorHandler).handleError(err);
    }
    appRef.components.push(componentRef);
    injector.get(APP_BOOTSTRAP_LISTENER, []).forEach((listener) => listener(componentRef));
    return componentRef;
  });
}
