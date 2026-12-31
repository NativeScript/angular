import path from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import { BackgroundTypeCheck } from './background-type-check.js';
import { createWorkerTypeCheckRunner, typeCheckConfigInputs, type AngularTypeCheckRunner } from './build-type-check.js';

const CHECKED_FILE_RE = /\.(?:[cm]?tsx?|html|json)$/;

/**
 * `angularConfig`'s `hmrTypeCheck: 'program'`: the whole-program check of `vite build`, run on the
 * dev server after each save, in place of Analog's per-file check.
 */
export function angularServeTypeCheckPlugin(opts: {
  tsconfig: string;
  fileReplacements: { replace: string; with: string }[];
  createRunner?: () => AngularTypeCheckRunner;
}): Plugin {
  return {
    name: 'ns-angular-serve-type-check',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      const check = new BackgroundTypeCheck(
        (opts.createRunner ?? createWorkerTypeCheckRunner)(),
        { tsconfig: opts.tsconfig, fileReplacements: opts.fileReplacements },
        server.config.logger,
      );
      const configInputs = new Set(typeCheckConfigInputs(opts.tsconfig));
      // The tsconfig chain can sit outside the project root, where Vite doesn't watch.
      server.watcher.add([...configInputs]);
      const onFile = (file: string) => {
        const resolved = path.resolve(file);
        if (
          configInputs.has(resolved) ||
          (CHECKED_FILE_RE.test(resolved) && !/[\\/]node_modules[\\/]/.test(resolved))
        ) {
          check.schedule();
        }
      };
      server.watcher.on('change', onFile);
      server.watcher.on('add', onFile);
      server.watcher.on('unlink', onFile);
      server.httpServer?.once('close', () => check.close());
      void check.run();
    },
  };
}
