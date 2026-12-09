import {
  ApplicationRef,
  ComponentRef,
  createComponent,
  EmbeddedViewRef,
  Injector,
  Optional,
  ViewContainerRef,
} from '@angular/core';
import { EventData, Frame, GridLayout, View } from '@nativescript/core';
import { Subject } from 'rxjs';
import { AppHostAsyncView, AppHostView } from '../../app-host-view';
import { NSLocationStrategy } from '../../legacy/router/ns-location-strategy';
import { didModalOpen, once } from '../../utils/general';
import { NgViewRef } from '../../view-refs';
import { getDefaultRootView, NATIVE_WINDOW } from '../../window';
import { DetachedLoader } from '../detached-loader';
import { ComponentPortal, TemplatePortal } from '../portal/common';
import { NativeScriptDomPortalOutlet } from '../portal/nsdom-portal-outlet';
import { NativeDialogConfig } from './dialog-config';

export class NativeModalRef {
  _id: string;
  stateChanged = new Subject<{ state: 'opened' | 'closed' | 'closing' }>();
  onDismiss = new Subject<void>();

  parentView: View;
  portalOutlet: NativeScriptDomPortalOutlet;
  detachedLoaderRef: ComponentRef<DetachedLoader>;
  modalViewRef: NgViewRef<any>;
  /**
   * The view presented with `showModal`: a container the dialog content is rendered into. It
   * outlives the content's root view, which Angular may replace in place (`ɵɵreplaceMetadata`).
   */
  modalView: GridLayout;

  private _closeCallback: () => void;
  private _isDismissed = false;

  constructor(
    private _config: NativeDialogConfig,
    private _injector: Injector,
    @Optional() private location?: NSLocationStrategy,
  ) {
    const windowRoot = getDefaultRootView(this._injector.get(NATIVE_WINDOW, null));
    const nativeElement =
      this._config.renderIn === 'root'
        ? windowRoot
        : this._config.renderIn === 'viewContainerRef'
          ? this._config.viewContainerRef?.element.nativeElement
          : this._config.renderIn;
    let parentView = nativeElement || windowRoot;

    if ((parentView instanceof AppHostView || parentView instanceof AppHostAsyncView) && parentView.ngAppRoot) {
      parentView = parentView.ngAppRoot;
    }

    // _ngDialogRoot is the first child of the previously detached proxy.
    // It should have 'viewController' (iOS) or '_dialogFragment' (Android) available for
    // presenting future modal views.
    while (parentView._modal || parentView._ngDialogRoot) {
      parentView = parentView._modal || parentView._ngDialogRoot;
    }
    this.parentView = parentView;

    this._closeCallback = once(() => {
      this.stateChanged.next({ state: 'closing' });
      if (!this._isDismissed) {
        this.modalView?.closeModal();
      }
    });
  }

  _generateDetachedContainer(vcRef?: ViewContainerRef) {
    if (vcRef) {
      this.detachedLoaderRef = vcRef.createComponent(DetachedLoader);
    } else {
      const appRef = this._injector.get(ApplicationRef);
      this.detachedLoaderRef = createComponent(DetachedLoader, {
        environmentInjector: appRef.injector,
        elementInjector: this._config.injector || this._config.viewContainerRef?.injector || this._injector,
      });
      appRef.attachView(this.detachedLoaderRef.hostView);
    }
    this.detachedLoaderRef.changeDetectorRef.detectChanges();
  }

  attachTemplatePortal<T>(portal: TemplatePortal<T>): EmbeddedViewRef<T> {
    this.startModalNavigation();
    const vcRef = portal.viewContainerRef || this._config.viewContainerRef;
    this._generateDetachedContainer(vcRef);
    portal.viewContainerRef = this.detachedLoaderRef.instance.vc;
    const targetView = new GridLayout();
    this.portalOutlet = new NativeScriptDomPortalOutlet(targetView, this._injector.get(ApplicationRef), this._injector);
    const templateRef = this.portalOutlet.attach(portal);
    this.modalViewRef = new NgViewRef(templateRef);

    this._showModal(targetView, () => new NgViewRef(templateRef).firstNativeLikeView);
    return templateRef;
  }

  attachComponentPortal<T>(portal: ComponentPortal<T>): ComponentRef<T> {
    this.startModalNavigation();

    const targetView = new GridLayout();
    this.portalOutlet = new NativeScriptDomPortalOutlet(targetView, this._injector.get(ApplicationRef), this._injector);
    const componentRef = this.portalOutlet.attach(portal);
    componentRef.changeDetectorRef.detectChanges();
    this.modalViewRef = new NgViewRef(componentRef);
    // Dialogs opened from this component present from the container, which owns the
    // viewController (iOS) / dialog fragment (Android).
    (<any>this.modalViewRef.view)._ngDialogRoot = targetView;

    this._showModal(targetView, () => new NgViewRef(componentRef).firstNativeLikeView);
    return componentRef;
  }

  _startExitAnimation() {
    this._closeCallback();
  }

  /**
   * Presents `modalView` with the content's root as it is at each moment given by `contentRoot`.
   * Core reads some presentation state from the presented view only, so the container takes the
   * root's numeric size (the iOS form sheet size) and re-raises the modal events and Android's
   * dialog back press on the root, where templates bind them.
   */
  private _showModal(modalView: GridLayout, contentRoot: () => View | null | undefined): void {
    this.modalView = modalView;
    modalView['__ng_modal_id__'] = this._id;
    // Registered before showModal so it runs ahead of core's own loaded handler, once the root's
    // CSS has been applied. Percentages stay on the root: they resolve against the same space.
    modalView.once(View.loadedEvent, () => {
      const root = contentRoot();
      if (root && typeof root.width === 'number') {
        modalView.width = root.width;
      }
      if (root && typeof root.height === 'number') {
        modalView.height = root.height;
      }
    });
    const forward = (args: EventData & { cancel?: boolean }) => {
      const current = contentRoot();
      if (current && current !== modalView) {
        const forwarded = { ...args, object: current };
        current.notify(forwarded);
        if ('cancel' in args) {
          args.cancel = forwarded.cancel;
        }
      }
    };
    for (const eventName of [View.showingModallyEvent, View.shownModallyEvent, 'activityBackPressed']) {
      modalView.on(eventName, forward);
    }
    modalView.once(View.shownModallyEvent, () => this.stateChanged.next({ state: 'opened' }));
    const userOptions = this._config.nativeOptions || {};
    this.parentView.showModal(modalView, {
      context: null,
      ...userOptions,
      closeCallback: () => this._onDismissed(),
      cancelable: !this._config.disableClose,
    });
    if (!didModalOpen(this.parentView, modalView)) {
      this._handleFailedOpen();
    }
  }

  /**
   * Runs when core reports the native dismissal as complete (the `showModal` closeCallback —
   * on iOS the `dismissViewControllerAnimated` completion handler). The `unloaded` listener
   * must not be attached before this point: a view also unloads for unrelated reasons (e.g.
   * the app going to the background), which would signal 'closed' while the modal is still
   * presented and make the next `showModal` fail.
   */
  private async _onDismissed(): Promise<void> {
    this._isDismissed = true;
    // Emits 'closing' when the dismissal was native-initiated (back button, swipe-down)
    // and NativeDialogRef.close() was never called.
    this._closeCallback();

    // Core tears the view down right after this callback returns, so the listener has to be
    // attached synchronously, before any await.
    const modalView = this.modalView;
    const whenUnloaded = modalView?.isLoaded
      ? new Promise<void>((resolve) => modalView.once(View.unloadedEvent, () => resolve()))
      : Promise.resolve();

    await this.location?._closeModalNavigation();
    this.onDismiss.next();
    this.onDismiss.complete();

    await whenUnloaded;
    this.stateChanged.next({ state: 'closed' });
  }

  /**
   * Rolls back everything that was set up to present the modal when NativeScript silently
   * failed to actually present it. Without this the modal navigation stack stays incremented
   * (blocking further navigation) and the attached view/loader leak on the `ApplicationRef`.
   */
  private _handleFailedOpen(): never {
    this._isDismissed = true;
    this.location?._closeModalNavigation();
    this.portalOutlet?.dispose();
    this.detachedLoaderRef?.destroy();
    throw new Error(
      'Failed to open dialog: the modal view could not be presented. This usually happens when another modal is already being presented.',
    );
  }

  dispose() {
    this.portalOutlet.dispose();
  }
  private startModalNavigation() {
    const frame = this.parentView instanceof Frame ? this.parentView : this.parentView?.page?.frame || Frame.topmost();

    this.location?._beginModalNavigation(frame);
  }
}
