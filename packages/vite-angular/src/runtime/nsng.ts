import type { NativeScriptAngularDevApi } from '@nativescript/angular';

/** The `nsng` development API version this runtime is written against. */
export const NSNG_API_VERSION = 1;

/** `globalThis.nsng`, published by `@nativescript/angular` in development mode. */
export function devApi(): NativeScriptAngularDevApi | null {
  const api = (globalThis as { nsng?: NativeScriptAngularDevApi }).nsng;
  return api?.apiVersion === NSNG_API_VERSION ? api : null;
}
