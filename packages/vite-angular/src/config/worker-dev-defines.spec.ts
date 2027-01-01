import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Plugin } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { angularWorkerDevDefinesPlugin } from './worker-dev-defines.js';

const WORKER_SOURCE = 'console.log(__SOME_DEFINE__);\n';

/** Like Analog's compiler: answers with what it emits from the file on disk, whatever `code` holds. */
const compilesFromDisk: Plugin = {
  name: 'compiles-from-disk',
  transform: (_code, id) => ({ code: fs.readFileSync(id.split('?', 1)[0], 'utf8'), map: null }),
};

describe('angularWorkerDevDefinesPlugin', () => {
  let root: string;

  const envImports = async (url: string, plugins: Plugin[]) => {
    const server = await createServer({
      configFile: false,
      root,
      logLevel: 'silent',
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      plugins,
    });
    try {
      const code = (await server.transformRequest(url))?.code ?? '';
      expect(code).toContain('__SOME_DEFINE__');
      return code.match(/import\s*"[^"]*\/env[^"]*"/g)?.length ?? 0;
    } finally {
      await server.close();
    }
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ns-angular-worker-defines-')));
    fs.writeFileSync(path.join(root, 'sample.worker.js'), WORKER_SOURCE);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('runs on the dev server only', () => {
    expect(angularWorkerDevDefinesPlugin().apply).toBe('serve');
  });

  it("restores the define values of a worker entry when a compiler drops Vite's import", async () => {
    const url = '/sample.worker.js?worker_file&type=module';
    expect(await envImports(url, [compilesFromDisk])).toBe(0);
    expect(await envImports(url, [compilesFromDisk, angularWorkerDevDefinesPlugin()])).toBe(1);
  });

  it('adds nothing when the import is still there', async () => {
    expect(await envImports('/sample.worker.js?worker_file&type=module', [angularWorkerDevDefinesPlugin()])).toBe(1);
  });

  it('leaves other modules alone', async () => {
    expect(await envImports('/sample.worker.js', [compilesFromDisk, angularWorkerDevDefinesPlugin()])).toBe(0);
  });
});
