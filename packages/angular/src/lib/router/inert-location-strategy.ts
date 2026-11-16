/**
 * Stands in for legacy's `NSLocationStrategy` under the experimental router, for the dialog services
 * that report modals to it (`ModalDialogService`, `NativeDialogService`, `NativeModalRef`). Their
 * modal-depth bookkeeping has nothing to drive here: a modal with an outlet is a stack of its own.
 *
 * Only the members those services call exist.
 */
export class InertNSLocationStrategy {
  _beginModalNavigation(): void {
    // Nothing to track.
  }

  _closeModalNavigation(): void {
    // Nothing to track.
  }
}
