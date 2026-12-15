import path from 'node:path';
import type { Logger, Plugin, ViteDevServer } from 'vite';
import {
  createWorkerTypeCheckRunner,
  typeCheckConfigInputs,
  type AngularTypeCheckRequest,
  type AngularTypeCheckResult,
  type AngularTypeCheckRunner,
} from './build-type-check.js';

const CHECKED_FILE_RE = /\.(?:[cm]?tsx?|html|json)$/;
const DEBOUNCE_MS = 300;

/**
 * Checks the whole program after each save, on a worker thread, and keeps the latest result
 * in the terminal. It only reports: the dev server keeps serving, and HMR keeps applying, edits
 * with type errors. Runs one check at a time; saves during a check queue one more.
 */
export class ServeTypeCheck {
  private running = false;
  private queued = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastReport: string | undefined;
  private closed = false;

  constructor(
    private readonly runner: AngularTypeCheckRunner,
    private readonly request: AngularTypeCheckRequest,
    private readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>,
  ) {}

  /** A file the check reads changed. */
  schedule(): void {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), DEBOUNCE_MS);
  }

  async run(): Promise<void> {
    if (this.closed) return;
    if (this.running) {
      this.queued = true;
      return;
    }
    this.running = true;
    try {
      this.report(await this.runner.check(this.request));
    } catch (error) {
      if (!this.closed) {
        this.logger.warn(`Angular type check could not run: ${error instanceof Error ? error.message : error}`);
      }
    } finally {
      this.running = false;
    }
    if (this.queued) {
      this.queued = false;
      await this.run();
    }
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.runner.close();
  }

  private report(result: AngularTypeCheckResult): void {
    if (this.closed) return;
    const report = result.failed ? `TypeScript / Angular type errors:\n\n${result.diagnostics}` : result.diagnostics;
    // Saves that leave the diagnostics unchanged would only repeat them.
    if (report === this.lastReport) return;
    const hadErrors = this.lastReport !== undefined && this.lastReport !== '';
    this.lastReport = report;
    if (result.failed) this.logger.error(report, { timestamp: true });
    else if (report) this.logger.warn(report, { timestamp: true });
    else if (hadErrors) this.logger.info('Angular type check: no errors.', { timestamp: true });
  }
}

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
      const check = new ServeTypeCheck(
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
