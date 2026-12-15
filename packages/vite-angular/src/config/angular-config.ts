import { mergeConfig, type UserConfig, type Plugin } from 'vite';
import path from 'path';
import fs from 'node:fs';
import angular from '@analogjs/vite-plugin-angular';
import {
  baseConfig,
  getCliFlags,
  getMonorepoWorkspaceRoot,
  getProjectTSConfigPath,
  resolveTypeCheckMode,
  resolveVerboseFlag,
  type TypeCheckMode,
} from '@nativescript/vite/framework';
import * as nsViteFramework from '@nativescript/vite/framework';
import { registerAngularFlavor } from '../flavor.js';
import { angularExperimentalRestorationPlugin } from '../hmr/experimental-restoration-plugin.js';
import { angularHmrPayloadRulesPlugins } from '../hmr/hmr-payload-rules-plugin.js';
import { angularUnlinkedPartialsGuardPlugin } from './unlinked-partials-guard.js';
import { stripJsComments } from './strip-js-comments.js';
import { tsFallbackTransformPlugin } from './ts-fallback-transform.js';
import { angularBuildTypeCheckPlugin } from './build-type-check.js';
import { angularServeTypeCheckPlugin } from './serve-type-check.js';
import { templateSourceLocationsTsconfig } from './template-source-locations.js';

/**
 * In-place component HMR opt-out (`NS_VITE_ANGULAR_LIVE_RELOAD=0`).
 *
 * Off means no in-place updates: every Angular edit becomes Vite's full
 * reload. `0`, `false`, `off` and `no` (case-insensitive) turn it off;
 * anything else, including unset, keeps it on. Read once at module load.
 */
const angularLiveReloadDisabledByEnv: boolean = (() => {
  const raw = process.env.NS_VITE_ANGULAR_LIVE_RELOAD;
  if (typeof raw !== 'string') return false;
  const v = raw.trim().toLowerCase();
  return v === '0' || v === 'false' || v === 'off' || v === 'no';
})();

const projectRoot = process.cwd();
// Analog needs a path even when the app has no tsconfig of its own.
const tsConfig = getProjectTSConfigPath() ?? path.resolve(projectRoot, 'tsconfig.app.json');

function normalizeAngularWatchPath(filePath: string): string {
  return filePath
    .split('?', 1)[0]
    .replace(/\\/g, '/')
    .replace(/^file:\/\//, '');
}

function normalizeAngularWatchKey(filePath: string): string {
  const normalizedPath = normalizeAngularWatchPath(filePath);
  const fileSystemPath = normalizedPath.startsWith('/@fs/') ? normalizedPath.slice('/@fs'.length) : normalizedPath;
  const normalizedProjectRoot = projectRoot.replace(/\\/g, '/').replace(/\/$/, '');

  if (normalizedProjectRoot && fileSystemPath.startsWith(normalizedProjectRoot)) {
    const relative = fileSystemPath.slice(normalizedProjectRoot.length);
    return relative.startsWith('/') ? relative : `/${relative}`;
  }

  return fileSystemPath;
}

function getAngularWatchKeys(filePath: string): string[] {
  const normalizedPath = normalizeAngularWatchPath(filePath);
  const keys = new Set<string>();
  keys.add(normalizedPath);
  keys.add(normalizeAngularWatchKey(normalizedPath));
  return Array.from(keys).filter(Boolean);
}

function resolveAngularWatchFilePath(filePath: string): string {
  const normalizedPath = normalizeAngularWatchPath(filePath);
  const fileSystemPath = normalizedPath.startsWith('/@fs/') ? normalizedPath.slice('/@fs'.length) : normalizedPath;

  if (path.isAbsolute(fileSystemPath) && fs.existsSync(fileSystemPath)) {
    return fileSystemPath;
  }

  if (fileSystemPath.startsWith('/')) {
    return path.resolve(projectRoot, `.${fileSystemPath}`);
  }

  return path.resolve(projectRoot, fileSystemPath);
}

function extractComponentAssetPaths(code: string, componentId: string): string[] {
  const componentPath = normalizeAngularWatchPath(componentId);
  const assetPaths = new Set<string>();
  const resolveAssetPath = (assetPath: string) =>
    normalizeAngularWatchPath(path.resolve(path.dirname(componentPath), assetPath));

  // Blank out `//` and `/* */` comments before scanning. The regexes below
  // are intentionally simple (no JS parser) so they would otherwise match
  // commented-out `templateUrl` / `styleUrls` declarations and register
  // phantom asset deps via `addWatchFile`. In current Rolldown-Vite that
  // also enrolls them as `_addedImports`, which `vite:import-analysis`
  // then tries to resolve — surfacing as a misleading
  // `Failed to resolve import "<file>" from "<importer>". Does the file
  // exist?` pre-transform error if the file (predictably) doesn't exist.
  const scanCode = stripJsComments(code);

  const templateUrlMatch = scanCode.match(/templateUrl\s*:\s*['"](.+?\.(?:html|htm))['"]/);
  if (templateUrlMatch) {
    assetPaths.add(resolveAssetPath(templateUrlMatch[1]));
  }

  const styleUrlMatch = scanCode.match(/styleUrl\s*:\s*['"](.+?\.(?:css|less|sass|scss))['"]/);
  if (styleUrlMatch) {
    assetPaths.add(resolveAssetPath(styleUrlMatch[1]));
  }

  const styleUrlsMatch = scanCode.match(/styleUrls\s*:\s*\[([\s\S]*?)\]/m);
  if (styleUrlsMatch) {
    for (const match of styleUrlsMatch[1].matchAll(/['"](.+?\.(?:css|less|sass|scss))['"]/g)) {
      assetPaths.add(resolveAssetPath(match[1]));
    }
  }

  return Array.from(assetPaths);
}

/**
 * File replacement entry forwarded to `@analogjs/vite-plugin-angular`.
 * `replace` and `with` may be absolute paths or paths relative to
 * `workspaceRoot` (when supplied). The Analog plugin matches against the
 * resolved id with `endsWith(replace)`, so absolute paths Just Work in Nx
 * / pnpm / Rush layouts where the source tree may live above the project
 * root.
 */
export interface AngularFileReplacement {
  replace: string;
  with: string;
  ssr?: string;
}

export type HmrTypeCheck = 'file' | 'program';

/** `@nativescript/vite`'s `agent` option: `false` turns `@nativescript/vite-agent` off. */
export type AngularDevAgentSetting = boolean | Record<string, unknown>;

type IsDevAgentActive = (options: { mode: string; setting: AngularDevAgentSetting | undefined }) => boolean;

function isDevAgentActive(mode: string, setting: AngularDevAgentSetting | undefined): boolean {
  // A @nativescript/vite without it cannot load the agent.
  if (!('isDevAgentActive' in nsViteFramework)) return false;
  const check = (nsViteFramework as { isDevAgentActive?: IsDevAgentActive }).isDevAgentActive;
  return typeof check === 'function' && check({ mode, setting });
}

function createAngularPlugins(opts: {
  hmrActive: boolean;
  /** The tsconfig Analog compiles with; the type checkers keep the app's. */
  analogTsconfig: string;
  fileReplacements?: AngularFileReplacement[];
  workspaceRoot?: string;
  typeCheck: TypeCheckMode;
  hmrTypeCheck?: HmrTypeCheck;
  experimentalHMRRouteRestoration?: boolean;
  experimentalHMRDialogRestoration?: boolean;
}): Plugin[] {
  const verbose = resolveVerboseFlag();
  const programCheckOnServe = opts.hmrActive && opts.typeCheck !== 'off' && opts.hmrTypeCheck === 'program';
  const hmrAngularLiveReload = opts.hmrActive && !angularLiveReloadDisabledByEnv;
  const assetToComponents = new Map<string, Set<string>>();
  const componentToAssets = new Map<string, Set<string>>();
  const pendingComponentInvalidations = new Set<string>();
  const analogWorkspaceRoot = opts.workspaceRoot ?? getMonorepoWorkspaceRoot(process.cwd()) ?? process.cwd();
  const resolveFileReplacements = () =>
    (opts.fileReplacements ?? []).flatMap((r) =>
      r.with
        ? [{ replace: path.resolve(analogWorkspaceRoot, r.replace), with: path.resolve(analogWorkspaceRoot, r.with) }]
        : [],
    );

  const untrackComponentAssets = (componentPath: string) => {
    const previousAssets = componentToAssets.get(componentPath);
    if (!previousAssets) return;

    for (const assetPath of previousAssets) {
      const components = assetToComponents.get(assetPath);
      if (!components) continue;
      components.delete(componentPath);
      if (components.size === 0) {
        assetToComponents.delete(assetPath);
      }
    }

    componentToAssets.delete(componentPath);
  };

  const trackComponentAssets = (componentPath: string, assetPaths: string[]) => {
    untrackComponentAssets(componentPath);
    if (assetPaths.length === 0) return;

    const normalizedAssets = new Set(assetPaths.flatMap((assetPath) => getAngularWatchKeys(assetPath)));
    componentToAssets.set(componentPath, normalizedAssets);

    for (const assetPath of normalizedAssets) {
      const components = assetToComponents.get(assetPath) || new Set<string>();
      components.add(componentPath);
      assetToComponents.set(assetPath, components);
    }
  };

  return [
    // Allow external html template changes to trigger hot reload: Make .ts files depend on their .html templates
    {
      name: 'angular-template-deps',
      enforce: 'pre',
      transform(code, id) {
        const componentPath = normalizeAngularWatchPath(id);
        const componentKey = normalizeAngularWatchKey(id);
        if (!componentKey.endsWith('.ts')) return null;

        const assetPaths = extractComponentAssetPaths(code, componentPath);
        trackComponentAssets(componentKey, assetPaths);

        for (const assetPath of assetPaths) {
          this.addWatchFile(assetPath);
        }
        // First fence of the HTML→TS invalidation pipeline: no [tracking]
        // log for a component means the watcher can never fire for it.
        if (verbose) {
          console.info(
            `[ns-hmr][angular-template-deps] [tracking] componentKey=${componentKey} assets=${assetPaths.length} (${assetPaths.slice(0, 4).join(', ')})`,
          );
        }
        return null;
      },
      watchChange(id) {
        const changedPath = normalizeAngularWatchPath(id);
        const components = new Set<string>();
        for (const assetKey of getAngularWatchKeys(changedPath)) {
          for (const componentPath of assetToComponents.get(assetKey) || []) {
            components.add(componentPath);
          }
        }
        if (components?.size) {
          for (const componentPath of components) {
            pendingComponentInvalidations.add(componentPath);
          }
          if (verbose) {
            console.info(
              `[ns-hmr][angular-template-deps] watchChange [via assetToComponents] changed=${changedPath} → invalidating ${components.size} component(s):`,
              Array.from(components),
            );
          }
          return;
        }

        if (/\.(html|htm)$/i.test(changedPath)) {
          const componentPath = changedPath.replace(/\.(html|htm)$/i, '.ts');
          const exists = fs.existsSync(resolveAngularWatchFilePath(componentPath));
          if (exists) {
            const componentKey = normalizeAngularWatchKey(componentPath);
            pendingComponentInvalidations.add(componentKey);
            if (verbose) {
              console.info(
                `[ns-hmr][angular-template-deps] watchChange [via fallback .html→.ts] changed=${changedPath} componentKey=${componentKey}`,
              );
            }
          } else {
            // Truly anomalous: a watched template/style asset has no companion
            // `.ts` file, so we cannot route the edit through the Angular
            // HMR pipeline. Always-on warning so it surfaces in non-verbose
            // runs — silent fallback would hide a real wiring break.
            console.warn(
              `[ns-hmr][angular-template-deps] watchChange [no companion .ts found] changed=${changedPath} expectedTs=${componentPath}`,
            );
          }
        }
      },
      shouldTransformCachedModule({ id }) {
        const componentPath = normalizeAngularWatchKey(id);
        if (!pendingComponentInvalidations.has(componentPath)) return null;

        pendingComponentInvalidations.delete(componentPath);
        if (verbose) {
          console.info(
            `[ns-hmr][angular-template-deps] shouldTransformCachedModule → re-transform componentKey=${componentPath}`,
          );
        }
        return true;
      },
    },
    ...angular({
      // `liveReload` turns on Angular's in-place component HMR: compiled
      // components listen for `angular:component-update` and fetch their new
      // metadata from Analog's `/@ng/component?c=` middleware, which matches
      // `req.url.includes('/@ng/component')`, so any device URL prefix still
      // reaches it. `ns-angular-hmr-rules` turns the updates Angular can't
      // apply in place into full reloads.
      liveReload: hmrAngularLiveReload,
      // NativeScript has no <link> to load stylesheet URLs; inline styles reach the
      // device in the component definition and style edits arrive as component updates.
      externalizeStyles: false,
      tsconfig: opts.analogTsconfig,
      // Forward Angular-style file replacements (e.g. `environment.ts`
      // → `environment.stg.ts`) directly into the Analog plugin so the
      // Angular TypeScript host (which reads source files via its own
      // CompilerHost, bypassing Vite's load chain) sees the swap. This
      // is the same hook Angular CLI uses for `fileReplacements` in
      // `angular.json` build configurations.
      fileReplacements: opts.fileReplacements ?? [],
      // The base Analog resolves relative `fileReplacements` and tsconfig include
      // globs against: the monorepo root when there is one.
      workspaceRoot: analogWorkspaceRoot,
      // One checker per mode. Analog's per-file check rejects a bad edit on
      // the dev server (it has no report-only setting, so `warn` runs it as
      // well); in `vite build`, and on the dev server with `hmrTypeCheck:
      // 'program'`, it would repeat the whole-program check.
      disableTypeChecking: !(opts.typeCheck !== 'off' && opts.hmrActive) || programCheckOnServe,
    }),
    ...(hmrAngularLiveReload ? angularHmrPayloadRulesPlugins({ workspaceRoot: analogWorkspaceRoot }) : []),
    ...(opts.hmrActive
      ? [
          angularExperimentalRestorationPlugin({
            route: !!opts.experimentalHMRRouteRestoration,
            dialog: !!opts.experimentalHMRDialogRestoration,
            idBases: [analogWorkspaceRoot, process.cwd()],
          }),
        ].filter((plugin): plugin is Plugin => !!plugin)
      : []),
    // Analog turns off Vite's TypeScript transform; this strips files outside the Angular program.
    ...(opts.hmrActive ? [tsFallbackTransformPlugin({ verbose })] : []),
    angularUnlinkedPartialsGuardPlugin(),
    ...(programCheckOnServe
      ? [angularServeTypeCheckPlugin({ tsconfig: tsConfig, fileReplacements: resolveFileReplacements() })]
      : []),
    ...(opts.typeCheck !== 'off' && !opts.hmrActive
      ? [
          angularBuildTypeCheckPlugin({
            tsconfig: tsConfig,
            fileReplacements: resolveFileReplacements(),
            failOnError: opts.typeCheck === 'error',
          }),
        ]
      : []),
  ];
}

export const angularConfig = ({
  mode,
  fileReplacements,
  workspaceRoot,
  typeCheck,
  hmrTypeCheck,
  experimentalHMRRouteRestoration,
  experimentalHMRDialogRestoration,
  agent,
}: {
  mode: string;
  /**
   * Angular CLI–style file replacements (e.g. `environment.ts` →
   * `environment.stg.ts`) forwarded to `@analogjs/vite-plugin-angular`'s
   * `replaceFiles` plugin AND to the Angular TypeScript CompilerHost.
   *
   * Required for monorepo apps that need configuration-specific
   * environment files: the Angular host reads source files via its own
   * file-system layer, so a Vite `resolveId`/`load` plugin alone cannot
   * swap a `.ts` file for `vite serve` / HMR — the host will still
   * compile the original source from disk. Passing the list here ensures
   * the host sees the replacement before TypeScript ever parses the
   * file, matching how Angular CLI's `fileReplacements` works.
   */
  fileReplacements?: AngularFileReplacement[];
  /**
   * Workspace root used by `@analogjs/vite-plugin-angular` to resolve
   * relative `fileReplacements` paths. Absolute paths bypass this.
   * Defaults to `process.cwd()`.
   */
  workspaceRoot?: string;
  /**
   * Report TypeScript and Angular template type errors: on the HMR dev server
   * Analog checks each edited file and rejects an edit with errors; `vite
   * build` checks the whole program once and fails the build (`'warn'`
   * reports without failing it). `true` or `'error'` (the default), `'warn'`,
   * or `false` / `'off'`. `--env.typecheck` and then `NS_VITE_TYPECHECK`
   * override it, with the values and precedence of `@nativescript/vite`.
   */
  typeCheck?: boolean | TypeCheckMode;
  /**
   * How the HMR dev server type-checks, when `typeCheck` is on. `'file'` (the default): Analog
   * checks each file it compiles and rejects an edit with type errors. `'program'`: the whole
   * program is checked after each save, on a worker thread, and type errors are reported in the
   * terminal without blocking HMR, including errors an edit causes in files it didn't touch.
   */
  hmrTypeCheck?: HmrTypeCheck;
  /**
   * Experimental: after an HMR reboot, navigate each window back to the route it was on, by
   * replaying its URL on top of the app's start route.
   */
  experimentalHMRRouteRestoration?: boolean;
  /**
   * Experimental: after an HMR reboot, reopen the component dialogs that were open, with their
   * edited classes and the config they were opened with.
   */
  experimentalHMRDialogRestoration?: boolean;
  /**
   * `@nativescript/vite-agent`, which `@nativescript/vite` loads on the HMR dev server when the
   * app has it installed; `false` (or `NS_VITE_AGENT=0`) turns it off. While it is on, the app is
   * compiled with Angular's `enableTemplateSourceLocations`, so the agent can name the template
   * line of each view. Other values are passed to `@nativescript/vite`.
   */
  agent?: AngularDevAgentSetting;
}): UserConfig => {
  // From `mode`, not NODE_ENV: `vite build` sets NODE_ENV to production
  // before it loads the config.
  const hmrActive = mode === 'development' && !!getCliFlags()?.hmr;
  const useSingleBundleDevOutput = mode === 'development' && !hmrActive;
  const templateLocationsTsconfig = isDevAgentActive(mode, agent)
    ? templateSourceLocationsTsconfig(tsConfig, projectRoot)
    : undefined;
  // Before baseConfig, which generates the boot module from the flavor.
  registerAngularFlavor({ templateSourceLocations: !!templateLocationsTsconfig });
  const plugins = createAngularPlugins({
    hmrActive,
    analogTsconfig: templateLocationsTsconfig ?? tsConfig,
    fileReplacements,
    workspaceRoot,
    typeCheck: resolveTypeCheckMode(typeCheck),
    hmrTypeCheck,
    experimentalHMRRouteRestoration,
    experimentalHMRDialogRestoration,
  });
  const angularAliases: { find: RegExp; replacement: string }[] = [
    // Map Angular deep ESM paths to bare package ids
    { find: /^@angular\/([^/]+)\/fesm2022\/.*\.mjs$/, replacement: '@angular/$1' },
    { find: /^@nativescript\/angular\/fesm2022\/.*\.mjs$/, replacement: '@nativescript/angular' },
    // RxJS esm5 → esm redirects removed: Vite 8 enforces the rxjs `exports` field,
    // blocking deep path aliases. Instead, the `es2015` resolve condition is added
    // below so rxjs resolves to its modern ESM builds via the exports map.
  ];

  const baseOptions = { mode, flavor: 'angular', ...(agent === undefined ? {} : { agent }) };
  const config = mergeConfig(baseConfig(baseOptions), {
    plugins,
    resolve: {
      alias: angularAliases,
      // Add 'es2015' condition so RxJS resolves to dist/esm (modern ESM) rather
      // than dist/esm5 via the 'default' condition. This avoids the esm5 module
      // explosion and OOM while respecting the package's exports field in Vite 8.
      conditions: ['es2015'],
    },
  });

  if (useSingleBundleDevOutput) {
    const build = (config.build ??= {}) as NonNullable<UserConfig['build']> as Record<string, any>;
    const rolldownOptions = (build.rolldownOptions ??= {}) as Record<string, any>;
    const outputConfigs = Array.isArray(rolldownOptions.output)
      ? rolldownOptions.output
      : [rolldownOptions.output ?? {}];

    for (const output of outputConfigs) {
      // Angular non-HMR reloads are more reliable when rebuilds keep a single boot bundle.
      // This avoids watch-time chunk alias/name drift that can leave the native app reloading into stale split points.
      delete output.chunkFileNames;
      output.codeSplitting = false;
    }

    rolldownOptions.output = Array.isArray(rolldownOptions.output) ? outputConfigs : outputConfigs[0];
  }

  return config;
};
