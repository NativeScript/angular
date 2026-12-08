// Runtime-import free so it can be unit tested without Angular or NativeScript.
import type { Injector, Type } from '@angular/core';
import type { View } from '@nativescript/core';
import type { NativeDialogConfig } from './cdk/dialog/dialog-config';
import type { NativeDialogRef } from './cdk/dialog/dialog-ref';
import type { NativeScriptHmrParticipant } from './tokens';

export interface NativeScriptHmrDialogOpened {
  ref: NativeDialogRef<unknown>;
  component: Type<unknown>;
  config: NativeDialogConfig;
}

/**
 * Dev-only hooks a Vite HMR runtime installs (`@nativescript/vite-angular/runtime`
 * does, from the app entry, only when HMR is on). Nothing installs one in
 * release builds or under webpack, and every hook is optional.
 */
export interface NativeScriptHmrExtension {
  /** Participants for an app run, saved and restored with the ones `NATIVESCRIPT_HMR_PARTICIPANTS` provides. */
  participants?(injector: Injector): readonly NativeScriptHmrParticipant[];
  /** Router start path for the app being bootstrapped; `undefined` keeps `START_PATH`. */
  startPath?(): string | undefined;
  /** The URL an HMR reboot is restoring, or `null`. */
  restoringRoute?(): string | null;
  /** Called after `NativeDialog` opens a component dialog. */
  dialogOpened?(dialog: NativeScriptHmrDialogOpened): void;
  /**
   * Set to present each modal through a stable wrapper view, so an in-place
   * template update can replace the component's root view. Receives the
   * wrapper and the component's host view once the modal is shown.
   */
  shareModalHostProps?(wrapper: View, componentHost: View | undefined): void;
}

let extension: NativeScriptHmrExtension | null = null;

/** Installs (or with `null`, removes) the dev HMR extension. */
export function ɵsetNativeScriptHmrExtension(value: NativeScriptHmrExtension | null): void {
  extension = value;
}

export function ɵgetNativeScriptHmrExtension(): NativeScriptHmrExtension | null {
  return extension;
}

/**
 * True while an HMR reboot is restoring the previous route. Start-up code can
 * skip its own initial navigation so it does not override the restored route.
 * Always false outside a Vite HMR session.
 */
export function isAngularHmrRestoringRoute(): boolean {
  return !!extension?.restoringRoute?.();
}

/** The route an HMR reboot is restoring, or `null`. */
export function getAngularHmrRestoringRoute(): string | null {
  return extension?.restoringRoute?.() ?? null;
}
