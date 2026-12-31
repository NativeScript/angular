import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { transformWithOxc, type Plugin, type Rolldown } from 'vite';
import { DEFINES_PARTIAL_FUNCTIONS, JS_ID, PARTIAL_DECLARATION } from './unlinked-partials-guard.js';

interface Babel {
  transformAsync(code: string, options: object): Promise<{ code: string; map: Rolldown.ExistingRawSourceMap } | null>;
}

async function createLinker() {
  // The linker builds its output with the Babel its own package depends on, whose major differs between Angular versions.
  const compilerCli = createRequire(import.meta.url).resolve('@angular/compiler-cli/package.json');
  const babelEntry = createRequire(compilerCli).resolve('@babel/core');
  const [{ ConsoleLogger, LogLevel, NodeJSFileSystem }, { createEs2015LinkerPlugin }, { transformAsync }] =
    await Promise.all([
      import('@angular/compiler-cli'),
      import('@angular/compiler-cli/linker/babel'),
      import(pathToFileURL(babelEntry).href) as Promise<Babel>,
    ]);
  const linkerPlugin = createEs2015LinkerPlugin({
    fileSystem: new NodeJSFileSystem(),
    logger: new ConsoleLogger(LogLevel.warn),
    linkerJitMode: false,
    sourceMapping: false,
  });
  return (code: string, file: string) =>
    transformAsync(code, {
      filename: file,
      plugins: [linkerPlugin],
      sourceMaps: true,
      inputSourceMap: false,
      compact: false,
      configFile: false,
      babelrc: false,
      browserslistConfigFile: false,
    });
}

/**
 * What a bundled worker needs from the Angular build: Vite gives worker bundles only `worker.plugins`, so Analog
 * doesn't run there, but its `oxc: false` still applies. Components, directives and the other decorated classes of
 * the app itself are not AOT-compiled in a worker.
 * @returns Fresh plugins, for one worker bundle.
 */
export function angularWorkerBuildPlugins(): Plugin[] {
  let linker: ReturnType<typeof createLinker> | undefined;
  return [
    {
      // Rolldown would strip the types itself, but only after the plugins that parse JavaScript have run.
      name: 'ns-angular-worker-typescript',
      transform: {
        filter: { id: /\.(?:m?ts|tsx)(?:\?|$)/ },
        async handler(code, id) {
          const result = await transformWithOxc(code, id.split('?', 1)[0]);
          return { code: result.code, map: result.map, moduleType: 'js' };
        },
      },
    },
    {
      name: 'ns-angular-worker-linker',
      transform: {
        filter: { id: { include: JS_ID, exclude: DEFINES_PARTIAL_FUNCTIONS }, code: PARTIAL_DECLARATION },
        async handler(code, id) {
          const link = await (linker ??= createLinker());
          const result = await link(code, id.split('?', 1)[0]);
          return result && { code: result.code, map: result.map };
        },
      },
    },
  ];
}
