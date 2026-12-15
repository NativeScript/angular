import { EventEmitter } from 'node:events';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AngularTypeCheckResult, AngularTypeCheckRunner } from './build-type-check.js';
import { angularServeTypeCheckPlugin, ServeTypeCheck } from './serve-type-check.js';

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

describe('ServeTypeCheck', () => {
  it('reports type errors without throwing, and says when they are fixed', async () => {
    const logger = fakeLogger();
    const check = new ServeTypeCheck(fakeRunner(broken(), ok), request, logger);

    await check.run();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('TS2322'), { timestamp: true });

    await check.run();
    expect(logger.info).toHaveBeenCalledWith('Angular type check: no errors.', { timestamp: true });
  });

  it('reports the same errors once', async () => {
    const logger = fakeLogger();
    const check = new ServeTypeCheck(fakeRunner(broken(), broken(), broken('other')), request, logger);

    await check.run();
    await check.run();
    expect(logger.error).toHaveBeenCalledTimes(1);

    await check.run();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('says nothing for a clean first check', async () => {
    const logger = fakeLogger();
    await new ServeTypeCheck(fakeRunner(ok), request, logger).run();
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('debounces saves into one check', async () => {
    const runner = fakeRunner();
    const check = new ServeTypeCheck(runner, request, fakeLogger());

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
    const check = new ServeTypeCheck(runner, request, fakeLogger());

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

    await new ServeTypeCheck(runner, request, logger).run();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('worker exited'));
  });

  it('stops checking once closed', async () => {
    const runner = fakeRunner();
    const check = new ServeTypeCheck(runner, request, fakeLogger());

    check.schedule();
    check.close();
    await vi.runAllTimersAsync();

    expect(runner.check).not.toHaveBeenCalled();
    expect(runner.close).toHaveBeenCalledOnce();
  });
});

describe('angularServeTypeCheckPlugin', () => {
  function serve() {
    const runner = fakeRunner();
    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() });
    const httpServer = new EventEmitter();
    const plugin = angularServeTypeCheckPlugin({
      tsconfig: TSCONFIG,
      fileReplacements: [],
      createRunner: () => runner,
    });
    (plugin.configureServer as (server: unknown) => void)({
      watcher,
      httpServer,
      config: { logger: fakeLogger() },
    });
    return { runner, watcher, httpServer };
  }

  it('checks when the dev server starts and after each source save', async () => {
    const { runner, watcher } = serve();
    await vi.runAllTimersAsync();
    expect(runner.check).toHaveBeenCalledTimes(1);

    watcher.emit('change', path.resolve('/work/apps/app/src/app/item.component.html'));
    await vi.runAllTimersAsync();
    expect(runner.check).toHaveBeenCalledTimes(2);

    watcher.emit('change', path.resolve('/work/apps/app/src/app.css'));
    watcher.emit('change', path.resolve('/work/node_modules/pkg/index.d.ts'));
    await vi.runAllTimersAsync();
    expect(runner.check).toHaveBeenCalledTimes(2);
  });

  it('watches the tsconfig, and stops the worker with the dev server', async () => {
    const { runner, watcher, httpServer } = serve();
    expect(watcher.add).toHaveBeenCalledWith(expect.arrayContaining([TSCONFIG]));

    httpServer.emit('close');
    expect(runner.close).toHaveBeenCalledOnce();
  });
});
