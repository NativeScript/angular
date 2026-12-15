import path from 'node:path';
import type { Connect, EnvironmentModuleGraph, Plugin } from 'vite';
import { resolveProjectMainEntryPath, viteUrlForFile } from '@nativescript/vite/framework';
import { ANGULAR_RUNTIME_MODULE } from '../flavor.js';
import { MODULE_URL_ENDPOINT } from '../runtime/experimental/module-url.js';

export interface ExperimentalRestorationOptions {
  route: boolean;
  dialog: boolean;
  /** Bases a component's debug info `filePath` may be relative to, tried in order. */
  idBases: readonly string[];
}

export function createExperimentalRestorationCode(
  options: Pick<ExperimentalRestorationOptions, 'route' | 'dialog'>,
): string {
  return [
    '',
    `import { enableExperimentalHmrRestoration as __nsEnableHmrRestoration } from ${JSON.stringify(ANGULAR_RUNTIME_MODULE)};`,
    `if (import.meta.hot) __nsEnableHmrRestoration(${JSON.stringify({ route: options.route, dialog: options.dialog })});`,
    '',
  ].join('\n');
}

type ClientModuleGraph = Pick<EnvironmentModuleGraph, 'getModulesByFile' | 'getModuleByUrl'>;

/**
 * Answers `MODULE_URL_ENDPOINT?file=<source file>` with `{ url }`: the URL import analysis
 * writes for that file now, `?t=` stamp included, so the device imports the module instance
 * the app it rebooted into uses. The graph can hold other nodes for the same file under other
 * URLs; importing one of those would evaluate the module again.
 */
export function createModuleUrlMiddleware(
  getClient: () => { root: string; graph: ClientModuleGraph },
  idBases: readonly string[],
): Connect.NextHandleFunction {
  return (req, res, next) => {
    const requested = new URL(req.url ?? '/', 'http://localhost');
    if (requested.pathname !== MODULE_URL_ENDPOINT) return next();
    const { root, graph } = getClient();
    servedUrl(graph, root, requested.searchParams.get('file'), idBases).then(
      (url) => {
        res.setHeader('Cache-Control', 'no-cache');
        if (!url) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ url }));
      },
      (error) => next(error),
    );
  };
}

async function servedUrl(
  graph: ClientModuleGraph,
  root: string,
  file: string | null,
  idBases: readonly string[],
): Promise<string | undefined> {
  if (!file) return undefined;
  const candidates = path.isAbsolute(file) ? [file] : idBases.map((base) => path.resolve(base, file));
  const loaded = candidates.find((candidate) => graph.getModulesByFile(candidate)?.size);
  if (!loaded) return undefined;
  const url = viteUrlForFile(loaded, root);
  const timestamp = (await graph.getModuleByUrl(url))?.lastHMRTimestamp ?? 0;
  return timestamp > 0 ? `${url}?t=${timestamp}` : url;
}

/**
 * `angularConfig`'s `experimentalHMRRouteRestoration` and `experimentalHMRDialogRestoration`:
 * the app entry enables them in the device runtime, and dialog restoration gets the endpoint it
 * finds edited component classes through.
 */
export function angularExperimentalRestorationPlugin(options: ExperimentalRestorationOptions): Plugin | undefined {
  if (!options.route && !options.dialog) return undefined;
  const code = createExperimentalRestorationCode(options);
  let entryFile: string | undefined;
  return {
    name: 'ns-angular-hmr-experimental-restoration',
    apply: 'serve',
    // After Analog's compile, which replaces the source it is given.
    enforce: 'post',
    configResolved(config) {
      entryFile = path.join(config.root, resolveProjectMainEntryPath(config.root));
    },
    configureServer(server) {
      if (options.dialog) {
        server.middlewares.use(
          createModuleUrlMiddleware(
            () => ({ root: server.config.root, graph: server.environments.client.moduleGraph }),
            options.idBases,
          ),
        );
      }
    },
    transform(source, id) {
      if (this.environment?.name !== 'client' || !entryFile) return null;
      // The same match as `@nativescript/vite`'s entry boundary plugin.
      if (path.resolve(id.split('?', 1)[0]) !== path.resolve(entryFile)) return null;
      // Appended, so the existing source map still holds.
      return { code: source + code, map: null };
    },
  };
}
