import { createRequire } from 'node:module';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type * as TS from 'typescript';
import type { Logger, Plugin } from 'vite';
import { BackgroundTypeCheck } from './background-type-check.js';

export interface AngularTypeCheckRequest {
  tsconfig: string;
  /** Absolute paths: `replace` is read with the contents of `with`. */
  fileReplacements: { replace: string; with: string }[];
}

export interface AngularTypeCheckResult {
  failed: boolean;
  /** Formatted with file, line, column and a code frame; empty when there is nothing to report. */
  diagnostics: string;
  /** The project's own declaration files the check read, `/// <reference path>` targets included. */
  declarationFiles?: string[];
}

export interface AngularTypeCheckRunner {
  check(request: AngularTypeCheckRequest): Promise<AngularTypeCheckResult>;
  close(): void;
}

type CompilerCli = typeof import('@angular/compiler-cli');
type NgProgram = InstanceType<CompilerCli['NgtscProgram']>;

/**
 * Type-checks an Angular project the way `ngc` does (TypeScript diagnostics
 * plus Angular structural and template diagnostics, honouring the tsconfig's
 * `angularCompilerOptions`) without emitting. The returned function reuses
 * the previous program so repeated checks in one process are incremental.
 */
export function createAngularTypeChecker(): (request: AngularTypeCheckRequest) => Promise<AngularTypeCheckResult> {
  let oldProgram: NgProgram | undefined;
  let oldKey: string | undefined;

  return async (request) => {
    const ngc: CompilerCli = await import('@angular/compiler-cli');

    const config = ngc.readConfiguration(request.tsconfig, {
      noEmit: true,
      suppressOutputPathCheck: true,
      outDir: undefined,
    });
    if (ngc.exitCodeFromResult(config.errors) !== 0) {
      return { failed: true, diagnostics: ngc.formatDiagnostics(config.errors) };
    }

    const host = ngc.createCompilerHost({ options: config.options });
    const replacements = new Map(
      request.fileReplacements.map((r) => [path.resolve(r.replace), path.resolve(r.with)] as const),
    );
    if (replacements.size) {
      // ts.createCompilerHost's getSourceFile reads through host.readFile, so
      // redirecting readFile is enough to compile `with` under `replace`'s name.
      const readFile = host.readFile.bind(host);
      host.readFile = (fileName) => readFile(replacements.get(path.resolve(fileName)) ?? fileName);
    }

    const key = JSON.stringify([request, config.options]);
    const program = new ngc.NgtscProgram(
      config.rootNames,
      config.options,
      host,
      key === oldKey ? oldProgram : undefined,
    );
    await program.compiler.analyzeAsync();
    oldProgram = program;
    oldKey = key;

    const diagnostics = ngc.defaultGatherDiagnostics(program);
    return {
      failed: ngc.exitCodeFromResult(diagnostics) !== 0,
      diagnostics: ngc.formatDiagnostics(diagnostics),
      declarationFiles: program
        .getTsProgram()
        .getSourceFiles()
        .map((sourceFile) => path.resolve(sourceFile.fileName))
        .filter(isProjectDeclarationFile),
    };
  };
}

function isProjectDeclarationFile(fileName: string): boolean {
  return /\.d\.[cm]?ts$/.test(fileName) && !/[\\/]node_modules[\\/]/.test(fileName);
}

function loadTypeScript(tsconfig: string): typeof TS | undefined {
  for (const from of [tsconfig, import.meta.url]) {
    try {
      return createRequire(from)('typescript') as typeof TS;
    } catch {
      // Not resolvable from this base; try the next.
    }
  }
  return undefined;
}

/**
 * The type check's inputs that are not modules: `tsconfig`, every file in
 * its `extends` chain, the project's own declaration files it lists
 * (`files` plus `include` matches), and the `/// <reference path>` targets
 * reachable from those.
 */
export function typeCheckConfigInputs(tsconfig: string): string[] {
  const ts = loadTypeScript(tsconfig);
  const inputs = new Set([path.resolve(tsconfig)]);
  if (!ts) return [...inputs];
  // A missing or unreadable tsconfig is reported by the type check itself.
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfig, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => undefined,
  });
  // Set by getParsedCommandLineOfConfigFile, but typed only through CompilerOptions' index signature.
  const configFile = parsed?.options.configFile as TS.TsConfigSourceFile | undefined;
  for (const file of configFile?.extendedSourceFiles ?? []) inputs.add(path.resolve(file));
  const declarations = (parsed?.fileNames ?? []).filter(isProjectDeclarationFile).map((file) => path.resolve(file));
  // Reference targets are otherwise known only from a finished type check,
  // which a first build that fails while bundling never reaches.
  for (let file = declarations.pop(); file; file = declarations.pop()) {
    if (inputs.has(file)) continue;
    inputs.add(file);
    const text = ts.sys.readFile(file);
    if (!text) continue;
    for (const { fileName } of ts.preProcessFile(text, false, false).referencedFiles) {
      const target = path.resolve(path.dirname(file), fileName);
      if (isProjectDeclarationFile(target) && ts.sys.fileExists(target)) declarations.push(target);
    }
  }
  return [...inputs];
}

interface WorkerReply {
  id: number;
  result?: AngularTypeCheckResult;
  error?: string;
}

/** Runs the checker on a worker thread so it overlaps with bundling instead of blocking plugin hooks. */
export function createWorkerTypeCheckRunner(): AngularTypeCheckRunner {
  let worker: Worker | undefined;
  let nextId = 0;
  const pending = new Map<number, { resolve: (r: AngularTypeCheckResult) => void; reject: (e: Error) => void }>();

  const failAll = (error: Error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    worker = undefined;
  };

  const ensureWorker = () => {
    if (worker) return worker;
    const w = new Worker(new URL('./build-type-check-worker.js', import.meta.url));
    w.unref();
    w.on('message', ({ id, result, error }: WorkerReply) => {
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (result) entry.resolve(result);
      else entry.reject(new Error(error ?? 'Angular type check failed'));
    });
    w.on('error', failAll);
    w.on('exit', (code) => failAll(new Error(`Angular type check worker exited with code ${code}`)));
    worker = w;
    return w;
  };

  return {
    check(request) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ensureWorker().postMessage({ id, request });
      });
    },
    close() {
      const w = worker;
      worker = undefined;
      void w?.terminate();
    },
  };
}

/**
 * The whole-program type check for `vite build`, in place of Analog's
 * per-file check, which `angularConfig` leaves to the dev server. The check
 * starts in `buildStart` and is awaited in `buildEnd`; errors fail the build.
 *
 * With `--watch` it runs after each rebuild instead and only reports, so a
 * rebuild doesn't wait for a check that takes longer than it does. Edits to
 * the tsconfig or declaration files also trigger a rebuild.
 */
export function angularBuildTypeCheckPlugin(opts: {
  tsconfig: string;
  fileReplacements: { replace: string; with: string }[];
  /** `false` reports type errors, and a check that could not run, as warnings without failing the build. Defaults to `true`. */
  failOnError?: boolean;
  createRunner?: () => AngularTypeCheckRunner;
}): Plugin {
  const failOnError = opts.failOnError ?? true;
  const createRunner = opts.createRunner ?? createWorkerTypeCheckRunner;
  const request: AngularTypeCheckRequest = { tsconfig: opts.tsconfig, fileReplacements: opts.fileReplacements };
  let logger: Logger;
  let runner: AngularTypeCheckRunner | undefined;
  let pending: Promise<AngularTypeCheckResult | Error> | undefined;
  let background: BackgroundTypeCheck | undefined;
  let lastDeclarationFiles: readonly string[] = [];

  return {
    name: 'ns-angular-type-check',
    apply: 'build',
    configResolved(config) {
      logger = config.logger;
    },
    buildStart() {
      if (this.meta.watchMode) {
        // Rolldown only watches modules in the bundle graph, and none of these are.
        const inputs = new Set([...typeCheckConfigInputs(opts.tsconfig), ...lastDeclarationFiles]);
        for (const file of inputs) this.addWatchFile(file);
        background ??= new BackgroundTypeCheck(createRunner(), request, logger, (result) => {
          lastDeclarationFiles = result.declarationFiles ?? lastDeclarationFiles;
        });
        return;
      }
      runner ??= createRunner();
      // Settled into a value so a build that fails before buildEnd leaves no unhandled rejection.
      pending = runner
        .check(request)
        .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
    },
    async buildEnd(error) {
      const check = pending;
      pending = undefined;
      if (!check || error) return;
      const result = await check;
      if (result instanceof Error) {
        const message = `Angular type check could not run: ${result.message}`;
        if (failOnError) this.error(message);
        this.warn(message);
        return;
      }
      if (result.failed) {
        const message = `TypeScript / Angular type errors:\n\n${result.diagnostics}`;
        if (failOnError) this.error(message);
        this.warn(message);
      } else if (result.diagnostics) {
        this.warn(result.diagnostics);
      }
    },
    closeBundle() {
      // Once the files are written, so the check doesn't compete with the rebuild for the CPU.
      void background?.run();
      runner?.close();
      runner = undefined;
    },
    closeWatcher() {
      background?.close();
      background = undefined;
    },
  };
}
