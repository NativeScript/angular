import type { Plugin } from 'vite';

const VITE_ENV_IMPORT = 'import "/@vite/env";';

/**
 * Keeps the config's `define` values in the workers of a dev session. A worker gets them from the `/@vite/env` import
 * Vite adds to its entry, and Analog compiles an entry of the Angular program from disk, without that import.
 * Goes after Analog's plugins.
 */
export function angularWorkerDevDefinesPlugin(): Plugin {
  return {
    name: 'ns-angular-worker-dev-defines',
    apply: 'serve',
    transform: {
      // `@nativescript/vite` requests every worker as a module.
      filter: { id: /[?&]worker_file&type=module(?:&|$)/ },
      handler(code) {
        if (code.includes('/@vite/env')) return null;
        // On the first line, so no line moves and the incoming source map still fits.
        return { code: VITE_ENV_IMPORT + code, map: null };
      },
    },
  };
}
