import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundTypeCheck } from './background-type-check.js';
import type { AngularTypeCheckResult, AngularTypeCheckRunner } from './build-type-check.js';

const TSCONFIG = path.resolve('/work/apps/app/tsconfig.app.json');
const request = { tsconfig: TSCONFIG, fileReplacements: [] };
const ok: AngularTypeCheckResult = { failed: false, diagnostics: '' };
const broken = (diagnostics = 'src/a.ts:1:1 - error TS2322') => ({ failed: true, diagnostics });

function fakeRunner(...results: AngularTypeCheckResult[]) {
  const runner = {
    check: vi.fn(() => Promise.resolve(results.shift() ?? ok)),
    close: vi.fn(),
  } satisfies AngularTypeCheckRunner;
  return runner;
}

function fakeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('BackgroundTypeCheck', () => {
  it('reports type errors without throwing, and says when they are fixed', async () => {
    const logger = fakeLogger();
    const check = new BackgroundTypeCheck(fakeRunner(broken(), ok), request, logger);

    await check.run();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('TS2322'), { timestamp: true });

    await check.run();
    expect(logger.info).toHaveBeenCalledWith('Angular type check: no errors.', { timestamp: true });
  });

  it('reports the same errors once', async () => {
    const logger = fakeLogger();
    const check = new BackgroundTypeCheck(fakeRunner(broken(), broken(), broken('other')), request, logger);

    await check.run();
    await check.run();
    expect(logger.error).toHaveBeenCalledTimes(1);

    await check.run();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('says nothing for a clean first check', async () => {
    const logger = fakeLogger();
    await new BackgroundTypeCheck(fakeRunner(ok), request, logger).run();
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('debounces saves into one check', async () => {
    const runner = fakeRunner();
    const check = new BackgroundTypeCheck(runner, request, fakeLogger());

    check.schedule();
    check.schedule();
    check.schedule();
    await vi.runAllTimersAsync();

    expect(runner.check).toHaveBeenCalledTimes(1);
  });

  it('runs one more check after a check that saves arrived during', async () => {
    let finish!: (result: AngularTypeCheckResult) => void;
    const runner = fakeRunner();
    runner.check.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const check = new BackgroundTypeCheck(runner, request, fakeLogger());

    const first = check.run();
    void check.run();
    void check.run();
    expect(runner.check).toHaveBeenCalledTimes(1);

    finish(ok);
    await first;
    expect(runner.check).toHaveBeenCalledTimes(2);
  });

  it('warns when the check cannot run', async () => {
    const logger = fakeLogger();
    const runner = fakeRunner();
    runner.check.mockImplementationOnce(() => Promise.reject(new Error('worker exited')));

    await new BackgroundTypeCheck(runner, request, logger).run();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('worker exited'));
  });

  it('stops checking once closed', async () => {
    const runner = fakeRunner();
    const check = new BackgroundTypeCheck(runner, request, fakeLogger());

    check.schedule();
    check.close();
    await vi.runAllTimersAsync();

    expect(runner.check).not.toHaveBeenCalled();
    expect(runner.close).toHaveBeenCalledOnce();
  });
});
