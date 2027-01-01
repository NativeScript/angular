import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin, type Rolldown } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { angularWorkerBuildPlugins } from './worker-build.js';

const PARTIAL_LIBRARY = `import * as i0 from '@angular/core';
export class Greeter {
  greet() { return 'hello'; }
}
Greeter.ɵfac = i0.ɵɵngDeclareFactory({ minVersion: '12.0.0', version: '22.0.0', ngImport: i0, type: Greeter, deps: [], target: i0.ɵɵFactoryTarget.Injectable });
Greeter.ɵprov = i0.ɵɵngDeclareInjectable({ minVersion: '12.0.0', version: '22.0.0', ngImport: i0, type: Greeter, providedIn: 'root' });
`;

describe('angularWorkerBuildPlugins', () => {
  // Inside the workspace, so `@angular/core` resolves as in an app.
  let dir: string;

  const write = (files: Record<string, string>) => {
    for (const [name, source] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), source);
  };

  /** Builds an app that starts `sample.worker.ts`, configured as Analog leaves it, and returns the worker's code. */
  const buildWorker = async (extraPlugins: Plugin[] = []) => {
    const { output } = (await build({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      oxc: false,
      define: { ngDevMode: 'false', ngJitMode: 'false' },
      build: { write: false, minify: false, rolldownOptions: { input: path.join(dir, 'main.ts') } },
      worker: { format: 'es', plugins: () => [...extraPlugins, ...angularWorkerBuildPlugins()] },
    })) as Rolldown.RolldownOutput;
    const worker = output.find((file) => /sample\.worker/.test(file.fileName));
    if (worker?.type !== 'asset') throw new Error('no worker bundle');
    return String(worker.source);
  };

  /** Loads a worker bundle and returns what it posted. */
  const run = async (code: string) => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-angular-worker-build-'));
    const postMessage = vi.fn();
    vi.stubGlobal('postMessage', postMessage);
    try {
      const file = path.join(outDir, 'worker.mjs');
      fs.writeFileSync(file, code);
      await import(/* @vite-ignore */ pathToFileURL(file).href);
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
    return postMessage.mock.calls.map(([message]) => message);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(import.meta.dirname, '.worker-build-'));
    write({
      'package.json': '{ "type": "module" }',
      'tsconfig.json': '{ "compilerOptions": { "target": "es2022", "experimentalDecorators": true } }',
      'main.ts': `new Worker(new URL('./sample.worker', import.meta.url), { type: 'module' });\n`,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('hands JavaScript to the worker plugins that run after the compilers', async () => {
    write({
      'sample.worker.ts': `import { double, type Input } from './double';\nconst input: Input = { value: 2 };\nconsole.log(double(input));\n`,
      'double.ts': `export interface Input { value: number }\nexport const double = (input: Input): number => input.value * 2;\n`,
    });
    const seen: Record<string, boolean> = {};
    await buildWorker([
      {
        name: 'reads-javascript',
        enforce: 'post',
        transform(code, id) {
          if (!id.startsWith(dir)) return;
          try {
            this.parse(code, { lang: 'js' });
            seen[path.basename(id)] = true;
          } catch {
            seen[path.basename(id)] = false;
          }
        },
      },
    ]);
    expect(seen).toEqual({ 'sample.worker.ts': true, 'double.ts': true });
  });

  it('links partially compiled libraries, so they load without the JIT compiler', async () => {
    write({
      'library.mjs': PARTIAL_LIBRARY,
      'sample.worker.ts': `import { Injector } from '@angular/core';\nimport { Greeter } from './library.mjs';\npostMessage(Injector.create({ providers: [Greeter] }).get(Greeter).greet());\n`,
    });
    const code = await buildWorker();
    // Not `not.toMatch`, which prints the whole bundle when it fails.
    expect(/ɵɵngDeclare\w+\(\{/.test(code)).toBe(false);
    expect(await run(code)).toEqual(['hello']);
  });

  it('keeps the decorators of the app classes a worker loads', async () => {
    write({
      'sample.worker.ts': `import { Injectable } from '@angular/core';\n@Injectable({ providedIn: 'root' })\nclass Counter {}\npostMessage(typeof Counter);\n`,
    });
    expect(await run(await buildWorker())).toEqual(['function']);
  });
});
