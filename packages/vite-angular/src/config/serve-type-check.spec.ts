import { EventEmitter } from 'node:events';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AngularTypeCheckResult, AngularTypeCheckRunner } from './build-type-check.js';
import { angularServeTypeCheckPlugin } from './serve-type-check.js';

const TSCONFIG = path.resolve('/work/apps/app/tsconfig.app.json');
const ok: AngularTypeCheckResult = { failed: false, diagnostics: '' };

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
