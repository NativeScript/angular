import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@nativescript/vite/framework', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveProjectMainEntryPath: () => 'src/main.ts',
}));

import { angularExperimentalRestorationPlugin, createModuleUrlMiddleware } from './experimental-restoration-plugin.js';

const ROOT = path.resolve('/work/apps/app');
const WORKSPACE = path.resolve('/work');
const ENTRY = path.join(ROOT, 'src/main.ts');

function plugin(route: boolean, dialog: boolean) {
  const p = angularExperimentalRestorationPlugin({ route, dialog, idBases: [WORKSPACE, ROOT] });
  (p?.configResolved as ((config: { root: string }) => void) | undefined)?.({ root: ROOT });
  return p;
}

function transform(p: ReturnType<typeof plugin>, id: string, environment = 'client') {
  const hook = p!.transform as (this: unknown, code: string, id: string) => { code: string } | null;
  return hook.call({ environment: { name: environment } }, 'runApp();\n', id)?.code ?? null;
}

describe('experimental restoration plugin', () => {
  it('is left out when no restoration is enabled', () => {
    expect(plugin(false, false)).toBeUndefined();
  });

  it('enables the configured restorations from the app entry, after its own code', () => {
    const code = transform(plugin(true, false), `${ENTRY}?t=1`)!;

    expect(code.startsWith('runApp();\n')).toBe(true);
    expect(code).toContain(`from "@nativescript/vite-angular/runtime"`);
    expect(code).toContain('__nsEnableHmrRestoration({"route":true,"dialog":false})');
  });

  it('leaves other modules and environments alone', () => {
    const p = plugin(true, true);
    expect(transform(p, path.join(ROOT, 'src/app/app.component.ts'))).toBeNull();
    expect(transform(p, ENTRY, 'ssr')).toBeNull();
  });
});

async function call(middleware: ReturnType<typeof createModuleUrlMiddleware>, url: string) {
  const res = {
    statusCode: 200,
    body: undefined as string | undefined,
    setHeader: () => undefined,
    end: undefined as unknown as (body?: string) => void,
  };
  const next = vi.fn();
  await new Promise<void>((resolve) => {
    res.end = (body?: string) => {
      res.body = body;
      resolve();
    };
    next.mockImplementation(() => resolve());
    middleware({ url } as any, res as any, next);
  });
  return { res, next };
}

describe('module URL endpoint', () => {
  const FILE = path.join(ROOT, 'src/app/dialog.component.ts');
  const imported = { url: '/src/app/dialog.component.ts', lastHMRTimestamp: 0 };
  // Another node for the same file, under a URL the app never imports.
  const duplicate = { url: `/@fs/${FILE}`, lastHMRTimestamp: 7 };
  const byUrl = new Map([
    [imported.url, imported],
    [duplicate.url, duplicate],
  ]);
  const graph = {
    getModulesByFile: (file: string) => (file === FILE ? new Set([duplicate, imported]) : undefined),
    getModuleByUrl: (url: string) => Promise.resolve(byUrl.get(url)),
  };
  const middleware = createModuleUrlMiddleware(() => ({ root: ROOT, graph: graph as any }), [WORKSPACE, ROOT]);
  const lookup = (file: string) => `/@ns-angular/hmr/module?file=${encodeURIComponent(file)}`;

  it('answers with the URL the app imports a file under, resolving its path against each base', async () => {
    const { res } = await call(middleware, lookup('apps/app/src/app/dialog.component.ts'));

    expect(JSON.parse(res.body!)).toEqual({ url: '/src/app/dialog.component.ts' });
  });

  it('stamps the URL with its module’s last HMR timestamp, as import analysis does', async () => {
    imported.lastHMRTimestamp = 42;

    const { res } = await call(middleware, lookup('src/app/dialog.component.ts'));

    expect(JSON.parse(res.body!)).toEqual({ url: '/src/app/dialog.component.ts?t=42' });
    imported.lastHMRTimestamp = 0;
  });

  it('answers 404 for a file the app has not loaded', async () => {
    const { res } = await call(middleware, lookup('src/app/missing.component.ts'));

    expect(res.statusCode).toBe(404);
  });

  it('passes other requests on', async () => {
    const { next } = await call(middleware, '/src/app/dialog.component.ts');

    expect(next).toHaveBeenCalledOnce();
  });
});
