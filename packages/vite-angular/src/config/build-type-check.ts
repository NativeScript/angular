import { createHash } from 'node:crypto';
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

type VersionedSourceFile = TS.SourceFile & { version?: string };

/** What a check leaves for the next one of the same project. */
interface PreviousCheck {
  key: string;
  program: NgProgram;
  builder: TS.SemanticDiagnosticsBuilderProgram;
  /** By file name; an unchanged file has to stay the same object for Angular and TypeScript to reuse its results. */
  sourceFiles: Map<string, VersionedSourceFile>;
  /** Templates and styles, with the contents they were checked with and the files of their components. */
  resources: Map<string, { content: string | undefined; usedBy: TS.SourceFile[] }>;
  withAngularDiagnostics: TS.SourceFile[];
}

/**
 * Type-checks an Angular project the way `ngc` does (TypeScript diagnostics
 * plus Angular structural and template diagnostics, honouring the tsconfig's
 * `angularCompilerOptions`) without emitting. After its first check, the
 * returned function checks only what the changes since the last one affect.
 */
export function createAngularTypeChecker(): (request: AngularTypeCheckRequest) => Promise<AngularTypeCheckResult> {
  let previous: PreviousCheck | undefined;

  return async (request) => {
    const ngc: CompilerCli = await import('@angular/compiler-cli');
    // The compiler's own copy: a program can't be handed to another one.
    const ts: typeof TS = createRequire(createRequire(import.meta.url).resolve('@angular/compiler-cli/package.json'))(
      'typescript',
    );

    const config = ngc.readConfiguration(request.tsconfig, {
      noEmit: true,
      suppressOutputPathCheck: true,
      outDir: undefined,
    });
    if (ngc.exitCodeFromResult(config.errors) !== 0) {
      return { failed: true, diagnostics: ngc.formatDiagnostics(config.errors) };
    }

    const key = JSON.stringify([request, config.options]);
    if (previous?.key !== key) previous = undefined;

    const host = ngc.createCompilerHost({ options: config.options });
    const replacements = new Map(
      request.fileReplacements.map((r) => [path.resolve(r.replace), path.resolve(r.with)] as const),
    );
    // ts.createCompilerHost's getSourceFile reads through host.readFile, so
    // redirecting readFile is enough to compile `with` under `replace`'s name.
    const readFile = host.readFile.bind(host);
    const read = new Map<string, string | undefined>();
    host.readFile = (fileName) => {
      if (!read.has(fileName)) read.set(fileName, readFile(replacements.get(path.resolve(fileName)) ?? fileName));
      return read.get(fileName);
    };
    const sourceFiles = previous?.sourceFiles ?? new Map<string, VersionedSourceFile>();
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion, onError) => {
      const known = sourceFiles.get(fileName);
      if (known && known.text === host.readFile(fileName)) return known;
      const sourceFile = getSourceFile(fileName, languageVersion, onError, true);
      if (sourceFile) sourceFiles.set(fileName, sourceFile);
      else sourceFiles.delete(fileName);
      return sourceFile;
    };
    const changedResources = [...(previous?.resources ?? [])].filter(
      ([file, { content }]) => host.readFile(file) !== content,
    );
    host.getModifiedResourceFiles = () => new Set(changedResources.map(([file]) => file));

    const program = new ngc.NgtscProgram(config.rootNames, config.options, host, previous?.program);
    const tsProgram = program.getTsProgram();
    for (const sourceFile of tsProgram.getSourceFiles() as readonly VersionedSourceFile[]) {
      sourceFile.version ??= createHash('sha256').update(sourceFile.text).digest('hex');
    }
    const builder = ts.createSemanticDiagnosticsBuilderProgram(tsProgram, host, previous?.builder);
    const { compiler } = program;
    await compiler.analyzeAsync();

    const affected = affectedFiles(builder, compiler.ignoreForDiagnostics);
    for (const [, { usedBy }] of changedResources) for (const sourceFile of usedBy) affected.add(sourceFile);
    // What fixes one of these may be unknown to Angular, such as a template that didn't exist.
    for (const sourceFile of previous?.withAngularDiagnostics ?? []) affected.add(sourceFile);

    const resources: PreviousCheck['resources'] = new Map();
    const withAngularDiagnostics: TS.SourceFile[] = [];
    const optimizeFor = affected.size === 1 ? ngc.OptimizeFor.SingleFile : ngc.OptimizeFor.WholeProgram;
    const diagnostics: TS.Diagnostic[] = [
      ...compiler.getOptionDiagnostics(),
      ...builder.getOptionsDiagnostics(),
      ...builder.getGlobalDiagnostics(),
    ];
    for (const sourceFile of builder.getSourceFiles()) {
      if (compiler.ignoreForDiagnostics.has(sourceFile)) continue;
      diagnostics.push(...builder.getSyntacticDiagnostics(sourceFile), ...builder.getSemanticDiagnostics(sourceFile));
      if (sourceFile.isDeclarationFile) continue;
      for (const resource of compiler.getResourceDependencies(sourceFile)) {
        const known = resources.get(resource);
        if (known) known.usedBy.push(sourceFile);
        else resources.set(resource, { content: host.readFile(resource), usedBy: [sourceFile] });
      }
      if (!affected.has(sourceFile)) continue;
      const angularDiagnostics = compiler.getDiagnosticsForFile(sourceFile, optimizeFor);
      if (angularDiagnostics.length) withAngularDiagnostics.push(sourceFile);
      diagnostics.push(...angularDiagnostics);
    }

    for (const fileName of sourceFiles.keys()) {
      if (!tsProgram.getSourceFile(fileName)) sourceFiles.delete(fileName);
    }
    previous = { key, program, builder, sourceFiles, resources, withAngularDiagnostics };

    return {
      failed: ngc.exitCodeFromResult(diagnostics) !== 0,
      diagnostics: ngc.formatDiagnostics(diagnostics),
      declarationFiles: tsProgram
        .getSourceFiles()
        .map((sourceFile) => path.resolve(sourceFile.fileName))
        .filter(isProjectDeclarationFile),
    };
  };
}

const TEMPLATE_CHECK_SUFFIX = '.ngtypecheck.ts';

/**
 * The files whose diagnostics may differ from the last check's. Angular checks
 * a file's templates in a file of its own next to it, so a change that only
 * affects that one, such as in the type of an input a template sets, counts
 * for the file the template belongs to.
 */
function affectedFiles(
  builder: TS.SemanticDiagnosticsBuilderProgram,
  ignored: ReadonlySet<TS.SourceFile>,
): Set<TS.SourceFile> {
  const affected = new Set<TS.SourceFile>();
  for (;;) {
    const next = builder.getSemanticDiagnosticsOfNextAffectedFile(undefined, (sourceFile) => {
      if (!ignored.has(sourceFile) || !sourceFile.fileName.endsWith(TEMPLATE_CHECK_SUFFIX)) return false;
      const owner = builder.getSourceFile(`${sourceFile.fileName.slice(0, -TEMPLATE_CHECK_SUFFIX.length)}.ts`);
      if (owner) affected.add(owner);
      return true;
    });
    if (!next) return affected;
    // Without a file name it is the whole program.
    if ('fileName' in next.affected) affected.add(next.affected);
    else for (const sourceFile of next.affected.getSourceFiles()) affected.add(sourceFile);
  }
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
