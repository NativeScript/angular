/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.io/license
 */

import { ViewContainerRef, Binding, Injector } from '@angular/core';
import { ShowModalOptions, View } from '@nativescript/core';

export type NativeShowModalOptions = Partial<Omit<ShowModalOptions, 'cancelable' | 'closeCallback'>>;
/**
 * Configuration for opening a modal dialog with the MatDialog service.
 */
export class NativeDialogConfig<D = any> {
  /**
   * Where the attached component should live in Angular's *logical* component tree.
   * This affects what is available for injection and the change detection order for the
   * component instantiated inside of the dialog. This does not affect where the dialog
   * content will be rendered.
   */
  viewContainerRef?: ViewContainerRef;

  /**
   * Injector used for the instantiation of the component to be attached. If provided,
   * takes precedence over the injector indirectly provided by `ViewContainerRef`.
   */
  injector?: Injector;

  /** Where to render the actual dialog in. By default it renders using the native view of the ViewContainerRef */
  renderIn?: 'root' | 'viewContainerRef' | View = 'viewContainerRef';

  /** ID for the dialog. If omitted, a unique one will be generated. */
  id?: string;

  /** Whether the dialog has a backdrop. */
  hasBackdrop?: boolean = true;

  /** Whether the user can use escape or clicking on the backdrop to close the modal. */
  disableClose?: boolean = false;

  /** Data being injected into the child component. */
  data?: D | null = null;

  /**
   * Whether the dialog should close when the user goes backwards/forwards in history.
   * Note that this usually doesn't include clicking on links (unless the user is using
   * the `HashLocationStrategy`).
   */
  closeOnNavigation?: boolean = true;

  /**
   * Bindings to apply to the component rendered inside the dialog.
   * Does nothing for template-based dialogs.
   */
  bindings?: Binding[];

  nativeOptions?: NativeShowModalOptions = {};

  /**
   * Context for a template opened as the dialog, merged over the default `$implicit` (the dialog
   * data) and `dialogRef`. Does nothing for component dialogs.
   */
  templateContext?: Record<string, any> | (() => Record<string, any>);

  /**
   * Creates the view that is presented as the modal, with the dialog content rendered inside it.
   * Defaults to a `GridLayout`. Return a `Page` to give the modal its own view controller on iOS,
   * or any layout to style or position the content.
   *
   * Called once per dialog; returning nothing uses the default. It must return a new view that
   * Angular doesn't render: a view from a template can be replaced by HMR while it is presented.
   * A `ContentView` (and so a `Page`) holds a single root view, so the content must then have
   * exactly one.
   */
  host?: () => View | null | undefined;

  // TODO(jelbourn): add configuration for lifecycle hooks, ARIA labelling.
}
