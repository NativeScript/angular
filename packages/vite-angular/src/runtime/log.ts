declare const __NS_ENV_VERBOSE__: boolean | undefined;

export function hmrLog(message: string): void {
  if (typeof __NS_ENV_VERBOSE__ !== 'undefined' && __NS_ENV_VERBOSE__) {
    console.info(`[@nativescript/vite-angular] ${message}`);
  }
}

export function hmrWarn(message: string, error?: unknown): void {
  if (error === undefined) {
    console.warn(`[@nativescript/vite-angular] ${message}`);
  } else {
    console.warn(`[@nativescript/vite-angular] ${message}`, error);
  }
}
