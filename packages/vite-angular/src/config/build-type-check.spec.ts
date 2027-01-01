import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  angularBuildTypeCheckPlugin,
  createAngularTypeChecker,
  typeCheckConfigInputs,
  type AngularTypeCheckResult,
  type AngularTypeCheckRunner,
} from './build-type-check.js';

// Inside the workspace node_modules so the fixture resolves @angular/core.
const cacheRoot = path.resolve(import.meta.dirname, '../../../../node_modules/.cache');
let root: string;

const files = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'ES2022',
      moduleResolution: 'bundler',
      experimentalDecorators: true,
      skipLibCheck: true,
    },
    angularCompilerOptions: { strictTemplates: true },
    files: ['src/main.ts'],
  }),
  'src/environment.ts': 'export const environment = { retries: 3 };\n',
  'src/environment.prod.ts': "export const environment = { retries: 'three' };\n",
  'src/main.ts': [
    "import { Component } from '@angular/core';",
    "import { environment } from './environment';",
    '',
    'export const retries: number = environment.retries;',
    '',
    "@Component({ selector: 'ns-probe', template: '<span>{{ title }}</span>' })",
    "export class ProbeComponent { title = 'probe'; }",
    '',
  ].join('\n'),
};

function write(rel: string, content: string) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function editMain(from: string, to: string) {
  const file = path.join(root, 'src/main.ts');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));
}

beforeAll(() => {
  fs.mkdirSync(cacheRoot, { recursive: true });
  root = fs.mkdtempSync(path.join(cacheRoot, 'vite-angular-type-check-'));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('createAngularTypeChecker', () => {
  const tsconfig = () => path.join(root, 'tsconfig.json');

  const reset = () => {
    for (const [rel, content] of Object.entries(files)) write(rel, content);
  };

  it('passes a clean project', async () => {
    reset();
    const result = await createAngularTypeChecker()({ tsconfig: tsconfig(), fileReplacements: [] });
    expect(result).toMatchObject({ failed: false, diagnostics: '' });
  });

  it('reports a TypeScript error with its file and position', async () => {
    reset();
    editMain('export const retries', 'export const probe: number = "not a number";\nexport const retries');
    const result = await createAngularTypeChecker()({ tsconfig: tsconfig(), fileReplacements: [] });
    expect(result.failed).toBe(true);
    expect(stripVTControlCharacters(result.diagnostics)).toMatch(/src\/main\.ts:4:14 - error TS2322/);
    expect(result.diagnostics).toContain("Type 'string' is not assignable to type 'number'.");
  });

  it('reports template errors under strictTemplates', async () => {
    reset();
    editMain('{{ title }}', '{{ missingProperty }}');
    const result = await createAngularTypeChecker()({ tsconfig: tsconfig(), fileReplacements: [] });
    expect(result.failed).toBe(true);
    expect(result.diagnostics).toContain("Property 'missingProperty' does not exist on type 'ProbeComponent'.");
  });

  it('checks the replacement file in place of the replaced one', async () => {
    reset();
    const result = await createAngularTypeChecker()({
      tsconfig: tsconfig(),
      fileReplacements: [
        { replace: path.join(root, 'src/environment.ts'), with: path.join(root, 'src/environment.prod.ts') },
      ],
    });
    expect(result.failed).toBe(true);
    expect(result.diagnostics).toContain("Type 'string' is not assignable to type 'number'.");
  });

  it('picks up a fix on the next check from the same checker', async () => {
    reset();
    editMain('{{ title }}', '{{ missingProperty }}');
    const check = createAngularTypeChecker();
    expect((await check({ tsconfig: tsconfig(), fileReplacements: [] })).failed).toBe(true);
    editMain('{{ missingProperty }}', '{{ title }}');
    expect(await check({ tsconfig: tsconfig(), fileReplacements: [] })).toMatchObject({
      failed: false,
      diagnostics: '',
    });
  });

  describe('after an edit', () => {
    const child = (input: string, type = 'string') =>
      [
        "import { Component, input } from '@angular/core';",
        `@Component({ selector: 'ns-child', template: '{{ ${input}() }}' })`,
        `export class ChildComponent { ${input} = input.required<${type}>(); }`,
        '',
      ].join('\n');
    const parent = [
      "import { Component } from '@angular/core';",
      "import { ChildComponent } from './child';",
      "import { value } from './model';",
      "@Component({ selector: 'ns-parent', imports: [ChildComponent], templateUrl: './parent.html' })",
      'export class ParentComponent { value = value(); }',
      '',
    ].join('\n');
    const project = {
      'tsconfig.json': files['tsconfig.json'].replace('"files":["src/main.ts"]', '"include":["src/**/*.ts"]'),
      'src/child.ts': child('label'),
      'src/parent.ts': parent,
      'src/parent.html': '<ns-child [label]="value" />',
      'src/model.ts': "export const value = (): string => 'a';\n",
      'src/other.ts': 'export const other = 1;\n',
    };

    let dir: string;
    const at = (rel: string) => path.join(dir, rel);
    const save = (rel: string, content: string) => fs.writeFileSync(at(rel), content);
    const request = () => ({ tsconfig: at('tsconfig.json'), fileReplacements: [] });

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(root, 'edits-'));
      fs.mkdirSync(at('src'));
      for (const [rel, content] of Object.entries(project)) save(rel, content);
    });

    type Edit = [name: string, edit: () => void, code: string | undefined];
    const cases: Record<string, Edit[]> = {
      'another component’s template': [
        ['renames an input', () => save('src/child.ts', child('title')), 'NG8002'],
        ['follows it in the template', () => save('src/parent.html', '<ns-child [title]="value" />'), undefined],
        ['changes its type', () => save('src/child.ts', child('title', 'number')), 'TS2322'],
      ],
      'a file further away': [
        ['changes a type', () => save('src/model.ts', 'export const value = (): number => 1;\n'), 'TS2322'],
        ['changes it back', () => save('src/model.ts', project['src/model.ts']), undefined],
      ],
      'files that come and go': [
        ['imports a missing file', () => save('src/other.ts', "export { late } from './late';\n"), 'TS2307'],
        ['creates it', () => save('src/late.ts', 'export const late = 1;\n'), undefined],
        ['deletes it', () => fs.rmSync(at('src/late.ts')), 'TS2307'],
      ],
      'a template that comes and goes': [
        ['deletes it', () => fs.rmSync(at('src/parent.html')), 'NG2008'],
        ['creates it', () => save('src/parent.html', project['src/parent.html']), undefined],
      ],
      'a global declaration': [
        [
          'declares it with the wrong type',
          () => {
            save('src/globals.d.ts', 'declare const sdk: number;\n');
            save('src/other.ts', 'export const other: string = sdk;\n');
          },
          'TS2322',
        ],
        ['fixes it', () => save('src/globals.d.ts', 'declare const sdk: string;\n'), undefined],
      ],
    };

    it.each(Object.entries(cases))('reports what a new checker would: %s', async (_name, edits) => {
      const check = createAngularTypeChecker();
      expect(await check(request())).toMatchObject({ failed: false, diagnostics: '' });
      for (const [name, edit, code] of edits) {
        edit();
        const result = await check(request());
        expect(result, name).toEqual(await createAngularTypeChecker()(request()));
        expect(result.failed, name).toBe(!!code);
        if (code) expect(stripVTControlCharacters(result.diagnostics), name).toContain(code);
      }
    });

    it('checks only the templates the edit affects and those with errors', async () => {
      const ngc = await import('@angular/compiler-cli');
      const { options, rootNames } = ngc.readConfiguration(at('tsconfig.json'));
      const { compiler } = new ngc.NgtscProgram(rootNames, options, ngc.createCompilerHost({ options }));
      const checked = vi.spyOn(Object.getPrototypeOf(compiler), 'getDiagnosticsForFile');
      const checkedFiles = () =>
        checked.mock.calls.map(([file]) => path.basename((file as { fileName: string }).fileName));

      try {
        save('src/broken.ts', child('label').replace('label() }}', 'missing }}').replaceAll('hild', 'roken'));
        const check = createAngularTypeChecker();
        await check(request());
        // Angular's generated template code is new to the second check.
        await check(request());

        checked.mockClear();
        save('src/parent.html', '<ns-child [label]="value" /> ');
        const result = await check(request());
        expect(checkedFiles().sort()).toEqual(['broken.ts', 'parent.ts']);
        expect(result.diagnostics).toContain("'missing'");
      } finally {
        checked.mockRestore();
      }
    });
  });
}, 60_000);

// Outside any node_modules, whose declaration files are never watched.
function writeWatchFixture() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vite-angular-watch-inputs-'));
  const fixture = {
    'tsconfig.base.json': JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true, types: [] } }),
    'tsconfig.json': JSON.stringify({
      extends: './tsconfig.base.json',
      files: ['src/main.ts', 'src/globals.d.ts'],
      include: ['typings/**/*.d.ts'],
    }),
    'src/main.ts': 'export const sdk: number = android.sdk;\n',
    'src/globals.d.ts': '/// <reference path="../types/android.d.ts" />\n',
    'types/android.d.ts': '/// <reference path="./android-api.d.ts" />\ndeclare const android: { sdk: number };\n',
    'types/android-api.d.ts': 'declare const androidApi: number;\n',
    'typings/extra.d.ts': 'declare const extra: string;\n',
  };
  for (const [rel, content] of Object.entries(fixture)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return { dir, at: (rel: string) => path.join(dir, rel) };
}

describe('type check watch inputs', () => {
  let fixture: ReturnType<typeof writeWatchFixture>;

  beforeAll(() => {
    fixture = writeWatchFixture();
  });

  afterAll(() => {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });

  it('lists the tsconfig, its extends chain, its declaration files and their reference targets', () => {
    expect(typeCheckConfigInputs(fixture.at('tsconfig.json')).sort()).toEqual(
      [
        fixture.at('tsconfig.json'),
        fixture.at('tsconfig.base.json'),
        fixture.at('src/globals.d.ts'),
        fixture.at('types/android.d.ts'),
        fixture.at('types/android-api.d.ts'),
        fixture.at('typings/extra.d.ts'),
      ].sort(),
    );
  });

  it('lists only the tsconfig when it cannot be read', () => {
    expect(typeCheckConfigInputs(fixture.at('missing/tsconfig.json'))).toEqual([fixture.at('missing/tsconfig.json')]);
  });

  it('reports the declaration files the program read, reference targets included', async () => {
    const result = await createAngularTypeChecker()({ tsconfig: fixture.at('tsconfig.json'), fileReplacements: [] });
    expect(result.failed).toBe(false);
    expect(result.declarationFiles).toEqual(
      expect.arrayContaining([fixture.at('src/globals.d.ts'), fixture.at('types/android.d.ts')]),
    );
    expect(result.declarationFiles?.some((file) => file.includes('node_modules'))).toBe(false);
  });
}, 60_000);

describe('angularBuildTypeCheckPlugin', () => {
  function fakeRunner(result: AngularTypeCheckResult) {
    const runner: AngularTypeCheckRunner = {
      check: vi.fn(async () => result),
      close: vi.fn(),
    };
    return runner;
  }

  function hookContext(watchMode = false) {
    return {
      meta: { watchMode },
      error: vi.fn((message: string) => {
        throw new Error(message);
      }),
      warn: vi.fn(),
      addWatchFile: vi.fn(),
    };
  }

  function run(plugin: ReturnType<typeof angularBuildTypeCheckPlugin>, ctx: ReturnType<typeof hookContext>) {
    const call = (hook: unknown, ...args: unknown[]) => (hook as (...a: unknown[]) => unknown).call(ctx, ...args);
    return {
      configResolved: (logger: object) => call(plugin.configResolved, { logger }),
      buildStart: () => call(plugin.buildStart),
      buildEnd: (error?: Error) => call(plugin.buildEnd, error),
      closeBundle: () => call(plugin.closeBundle),
      closeWatcher: () => call(plugin.closeWatcher),
    };
  }

  const options = { tsconfig: '/app/tsconfig.json', fileReplacements: [] };

  it('only applies to vite build', () => {
    expect(angularBuildTypeCheckPlugin(options).apply).toBe('build');
  });

  it('fails the build with the diagnostics', async () => {
    const runner = fakeRunner({ failed: true, diagnostics: 'src/a.ts:1:7 - error TS2322: nope' });
    const ctx = hookContext();
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, createRunner: () => runner }), ctx);

    hooks.buildStart();
    await expect(hooks.buildEnd()).rejects.toThrow('src/a.ts:1:7 - error TS2322: nope');
    expect(runner.check).toHaveBeenCalledWith({ tsconfig: '/app/tsconfig.json', fileReplacements: [] });
  });

  it('fails the build when the check itself cannot run', async () => {
    const runner: AngularTypeCheckRunner = {
      check: vi.fn(async () => Promise.reject(new Error('no tsconfig'))),
      close: vi.fn(),
    };
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, createRunner: () => runner }), hookContext());

    hooks.buildStart();
    await expect(hooks.buildEnd()).rejects.toThrow('Angular type check could not run: no tsconfig');
  });

  it('warns about diagnostics that are not errors', async () => {
    const ctx = hookContext();
    const runner = fakeRunner({ failed: false, diagnostics: 'warning NG8107' });
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, createRunner: () => runner }), ctx);

    hooks.buildStart();
    await hooks.buildEnd();
    expect(ctx.error).not.toHaveBeenCalled();
    expect(ctx.warn).toHaveBeenCalledWith('warning NG8107');
  });

  it('reports type errors as a warning with failOnError: false', async () => {
    const ctx = hookContext();
    const runner = fakeRunner({ failed: true, diagnostics: 'src/a.ts:1:7 - error TS2322: nope' });
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, failOnError: false, createRunner: () => runner }), ctx);

    hooks.buildStart();
    await hooks.buildEnd();
    expect(ctx.error).not.toHaveBeenCalled();
    expect(ctx.warn).toHaveBeenCalledWith(expect.stringContaining('src/a.ts:1:7 - error TS2322: nope'));
  });

  it('reports a check that could not run as a warning with failOnError: false', async () => {
    const ctx = hookContext();
    const runner: AngularTypeCheckRunner = {
      check: vi.fn(async () => Promise.reject(new Error('no tsconfig'))),
      close: vi.fn(),
    };
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, failOnError: false, createRunner: () => runner }), ctx);

    hooks.buildStart();
    await hooks.buildEnd();
    expect(ctx.error).not.toHaveBeenCalled();
    expect(ctx.warn).toHaveBeenCalledWith('Angular type check could not run: no tsconfig');
  });

  it('leaves a build that already failed alone', async () => {
    const ctx = hookContext();
    const runner = fakeRunner({ failed: true, diagnostics: 'x' });
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, createRunner: () => runner }), ctx);

    hooks.buildStart();
    await hooks.buildEnd(new Error('bundling failed'));
    expect(ctx.error).not.toHaveBeenCalled();
  });

  it('closes the runner after a one-off build', async () => {
    const runner = fakeRunner({ failed: false, diagnostics: '' });
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, createRunner: () => runner }), hookContext());

    hooks.buildStart();
    await hooks.buildEnd();
    hooks.closeBundle();
    expect(runner.close).toHaveBeenCalledTimes(1);
  });

  describe('watch inputs', () => {
    let fixture: ReturnType<typeof writeWatchFixture>;

    beforeAll(() => {
      fixture = writeWatchFixture();
    });

    afterAll(() => {
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    });

    const watched = (ctx: ReturnType<typeof hookContext>) => ctx.addWatchFile.mock.calls.map(([file]) => file);

    it('watches the tsconfig, its extends parent and its declaration files in watch mode', async () => {
      const ctx = hookContext(true);
      const runner = fakeRunner({ failed: false, diagnostics: '' });
      const hooks = run(
        angularBuildTypeCheckPlugin({
          tsconfig: fixture.at('tsconfig.json'),
          fileReplacements: [],
          createRunner: () => runner,
        }),
        ctx,
      );

      hooks.buildStart();
      expect(watched(ctx)).toEqual(
        expect.arrayContaining([
          fixture.at('tsconfig.json'),
          fixture.at('tsconfig.base.json'),
          fixture.at('src/globals.d.ts'),
        ]),
      );
      expect(watched(ctx)).not.toContain(fixture.at('src/main.ts'));
    });

    it('watches reference targets even when bundling fails before the check finishes', async () => {
      const ctx = hookContext(true);
      const runner = fakeRunner({ failed: true, diagnostics: 'x' });
      const hooks = run(
        angularBuildTypeCheckPlugin({
          tsconfig: fixture.at('tsconfig.json'),
          fileReplacements: [],
          createRunner: () => runner,
        }),
        ctx,
      );

      hooks.buildStart();
      await hooks.buildEnd(new Error('bundling failed'));
      expect(watched(ctx)).toEqual(
        expect.arrayContaining([fixture.at('types/android.d.ts'), fixture.at('types/android-api.d.ts')]),
      );
    });

    it('watches the declaration files the check read on later builds', async () => {
      const ctx = hookContext(true);
      // Read by the program but not reachable from the tsconfig's own files.
      const reference = fixture.at('types/from-program.d.ts');
      const runner = fakeRunner({ failed: false, diagnostics: '', declarationFiles: [reference] });
      const hooks = run(
        angularBuildTypeCheckPlugin({
          tsconfig: fixture.at('tsconfig.json'),
          fileReplacements: [],
          createRunner: () => runner,
        }),
        ctx,
      );

      hooks.buildStart();
      expect(watched(ctx)).not.toContain(reference);
      hooks.closeBundle();
      await vi.waitFor(() => {
        hooks.buildStart();
        expect(watched(ctx)).toContain(reference);
      });

      ctx.addWatchFile.mockClear();
      hooks.buildStart();
      expect(watched(ctx)).toContain(reference);
    });

    it('watches nothing in a one-off build', async () => {
      const ctx = hookContext(false);
      const runner = fakeRunner({
        failed: false,
        diagnostics: '',
        declarationFiles: [fixture.at('types/android.d.ts')],
      });
      const hooks = run(
        angularBuildTypeCheckPlugin({
          tsconfig: fixture.at('tsconfig.json'),
          fileReplacements: [],
          createRunner: () => runner,
        }),
        ctx,
      );

      hooks.buildStart();
      await hooks.buildEnd();
      expect(ctx.addWatchFile).not.toHaveBeenCalled();
    });
  });

  it('checks after a watch rebuild without holding it up, and reports type errors without failing it', async () => {
    let finish!: (result: AngularTypeCheckResult) => void;
    const runner = {
      check: vi.fn(() => new Promise<AngularTypeCheckResult>((resolve) => (finish = resolve))),
      close: vi.fn(),
    };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const ctx = hookContext(true);
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, createRunner: () => runner }), ctx);

    hooks.configResolved(logger);
    hooks.buildStart();
    await hooks.buildEnd();
    expect(runner.check).not.toHaveBeenCalled();

    hooks.closeBundle();
    expect(runner.check).toHaveBeenCalledTimes(1);
    finish({ failed: true, diagnostics: 'src/a.ts:1:7 - error TS2322: nope' });
    await vi.waitFor(() =>
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('TS2322'), { timestamp: true }),
    );
    expect(ctx.error).not.toHaveBeenCalled();
  });

  it('keeps one runner across watch rebuilds and closes it with the watcher', async () => {
    const runner = fakeRunner({ failed: false, diagnostics: '' });
    const createRunner = vi.fn(() => runner);
    const hooks = run(angularBuildTypeCheckPlugin({ ...options, createRunner }), hookContext(true));

    for (let i = 0; i < 2; i++) {
      hooks.buildStart();
      await hooks.buildEnd();
      hooks.closeBundle();
      // Lets the check finish: a rebuild during one queues the next.
      await new Promise((resolve) => setTimeout(resolve));
    }
    expect(createRunner).toHaveBeenCalledTimes(1);
    expect(runner.check).toHaveBeenCalledTimes(2);
    expect(runner.close).not.toHaveBeenCalled();

    hooks.closeWatcher();
    expect(runner.close).toHaveBeenCalledTimes(1);
  });
});
