import type { Logger } from 'vite';
import type { AngularTypeCheckRequest, AngularTypeCheckResult, AngularTypeCheckRunner } from './build-type-check.js';

const DEBOUNCE_MS = 300;

/**
 * Checks the whole program after each save, on a worker thread, and keeps the latest result
 * in the terminal. It only reports: edits with type errors still reach the app. Runs one check
 * at a time; saves during a check queue one more.
 */
export class BackgroundTypeCheck {
  private running = false;
  private queued = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastReport: string | undefined;
  private closed = false;

  constructor(
    private readonly runner: AngularTypeCheckRunner,
    private readonly request: AngularTypeCheckRequest,
    private readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>,
    private readonly onResult?: (result: AngularTypeCheckResult) => void,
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
      const result = await this.runner.check(this.request);
      this.onResult?.(result);
      this.report(result);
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
