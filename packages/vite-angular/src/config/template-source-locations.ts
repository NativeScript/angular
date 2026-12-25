import fs from 'node:fs';
import path from 'node:path';
import type * as TS from 'typescript';
import { loadProjectTypeScript } from '../hmr/hmr-payload-rules-plugin.js';

/** Project-relative path of the tsconfig that turns on Angular's template source locations. */
export const TEMPLATE_SOURCE_LOCATIONS_TSCONFIG = 'node_modules/.ns-vite/tsconfig.angular-source-locations.json';

/**
 * Writes, under `projectRoot`, a tsconfig that extends `tsconfig` and sets Angular's
 * `enableTemplateSourceLocations`, and returns its path. Undefined, and nothing left on
 * disk, when it cannot be written or TypeScript reads it as a different program than
 * `tsconfig` (a config relying on the default `include`, or on `${configDir}`, resolves
 * against the directory of the config being read).
 */
export function templateSourceLocationsTsconfig(tsconfig: string, projectRoot: string): string | undefined {
  if (!fs.existsSync(tsconfig)) {
    return undefined;
  }
  const file = path.join(projectRoot, TEMPLATE_SOURCE_LOCATIONS_TSCONFIG);
  const content = `${JSON.stringify(
    {
      // `rootDir` and `rootDirs` stay the app's: the compiler names template files relative to them.
      extends: path.resolve(tsconfig).replace(/\\/g, '/'),
      angularCompilerOptions: { enableTemplateSourceLocations: true },
    },
    null,
    2,
  )}\n`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Rewritten only on change, so a watcher on it sees no edit.
    if (readText(file) !== content) {
      fs.writeFileSync(file, content);
    }
    const ts = loadProjectTypeScript(projectRoot);
    if (ts && sameProgram(ts, tsconfig, file)) {
      return file;
    }
  } catch {}
  fs.rmSync(file, { force: true });
  return undefined;
}

function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

function sameProgram(ts: typeof TS, original: string, wrapper: string): boolean {
  const host: TS.ParseConfigFileHost = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined };
  const read = (file: string) => {
    const parsed = ts.getParsedCommandLineOfConfigFile(file, undefined, host);
    if (!parsed) {
      return undefined;
    }
    return JSON.stringify({ fileNames: parsed.fileNames, options: { ...parsed.options, configFilePath: undefined } });
  };
  const expected = read(original);
  return expected !== undefined && read(wrapper) === expected;
}
