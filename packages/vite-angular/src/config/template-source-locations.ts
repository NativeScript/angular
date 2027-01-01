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
 * against the directory of the config being read). `onOff` then gets the reason.
 */
export function templateSourceLocationsTsconfig(
  tsconfig: string,
  projectRoot: string,
  onOff?: (reason: string) => void,
): string | undefined {
  if (!fs.existsSync(tsconfig)) {
    onOff?.(`${tsconfig} does not exist`);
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
  let reason: string | undefined;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Rewritten only on change, so a watcher on it sees no edit.
    if (readText(file) !== content) {
      fs.writeFileSync(file, content);
    }
    const ts = loadProjectTypeScript(projectRoot);
    reason = ts ? programDifference(ts, tsconfig, file) : 'TypeScript cannot be loaded from the project';
    if (!reason) {
      return file;
    }
  } catch (error) {
    reason = `${file}: ${error instanceof Error ? error.message : String(error)}`;
  }
  fs.rmSync(file, { force: true });
  onOff?.(reason);
  return undefined;
}

function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** Why TypeScript reads `wrapper` as a different program than `original`, if it does. */
function programDifference(ts: typeof TS, original: string, wrapper: string): string | undefined {
  const host: TS.ParseConfigFileHost = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined };
  const read = (file: string) => ts.getParsedCommandLineOfConfigFile(file, undefined, host);
  const expected = read(original);
  const actual = read(wrapper);
  if (!expected || !actual) {
    return `TypeScript cannot read ${expected ? wrapper : original}`;
  }
  if (JSON.stringify(actual.fileNames) !== JSON.stringify(expected.fileNames)) {
    return "TypeScript finds other root files through it than through the app's tsconfig (no `files` or `include`?)";
  }
  const options = [expected.options, actual.options].map((o) => ({ ...o, configFilePath: undefined }));
  const differing = Object.keys({ ...options[0], ...options[1] }).filter(
    (key) => JSON.stringify(options[0][key]) !== JSON.stringify(options[1][key]),
  );
  return differing.length
    ? `TypeScript reads other compiler options through it than through the app's tsconfig: ${differing.join(', ')}`
    : undefined;
}
