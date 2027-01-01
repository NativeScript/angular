import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEMPLATE_SOURCE_LOCATIONS_TSCONFIG, templateSourceLocationsTsconfig } from './template-source-locations.js';

// Inside the workspace node_modules so the fixture resolves @angular/core.
const cacheRoot = path.resolve(import.meta.dirname, '../../../../node_modules/.cache');
let root: string;

const compilerOptions = {
  strict: true,
  target: 'ES2022',
  module: 'ES2022',
  moduleResolution: 'bundler',
  experimentalDecorators: true,
  skipLibCheck: true,
};

const files: Record<string, string> = {
  'tsconfig.json': JSON.stringify({
    compilerOptions,
    angularCompilerOptions: { strictTemplates: true },
    // Each file listed: TypeScript emits no file it reaches only through an import from inside node_modules.
    files: ['src/app/app.component.ts', 'src/app/inline.component.ts'],
  }),
  'src/app/app.component.ts': [
    "import { Component } from '@angular/core';",
    '',
    "@Component({ selector: 'ns-app', templateUrl: './app.component.html' })",
    'export class AppComponent {}',
    '',
  ].join('\n'),
  'src/app/app.component.html': '<StackLayout>\n  <Label text="Hi"></Label>\n</StackLayout>\n',
  'src/app/inline.component.ts': [
    "import { Component } from '@angular/core';",
    '',
    '@Component({',
    "  selector: 'ns-inline',",
    "  template: '<GridLayout><Button></Button></GridLayout>',",
    '})',
    'export class InlineComponent {}',
    '',
  ].join('\n'),
};

function write(rel: string, content: string) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const appTsconfig = () => path.join(root, 'tsconfig.json');
const wrapperPath = () => path.join(root, TEMPLATE_SOURCE_LOCATIONS_TSCONFIG);

const posix = (rel: string) => path.join(root, rel).replace(/\\/g, '/');

/** The JS compiler-cli emits for the fixture from `tsconfig`, with the project root as the current directory. */
async function emit(tsconfig: string): Promise<string> {
  const ngc = await import('@angular/compiler-cli');
  const config = ngc.readConfiguration(tsconfig, { noEmitOnError: false, outDir: undefined });
  expect(config.errors).toEqual([]);
  const host = ngc.createCompilerHost({ options: config.options });
  host.getCurrentDirectory = () => root;
  let out = '';
  host.writeFile = (fileName, text) => {
    if (fileName.endsWith('.js')) out += `// ${path.relative(root, fileName)}\n${text}\n`;
  };
  const program = new ngc.NgtscProgram(config.rootNames, config.options, host);
  await program.loadNgStructureAsync();
  program.emit();
  return out;
}

beforeEach(() => {
  fs.mkdirSync(cacheRoot, { recursive: true });
  root = fs.mkdtempSync(path.join(cacheRoot, 'vite-angular-source-locations-'));
  for (const [rel, content] of Object.entries(files)) write(rel, content);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('templateSourceLocationsTsconfig', () => {
  it("writes a tsconfig under node_modules that extends the app's and turns the locations on", async () => {
    const wrapper = templateSourceLocationsTsconfig(appTsconfig(), root);

    expect(wrapper).toBe(wrapperPath());
    expect(JSON.parse(fs.readFileSync(wrapperPath(), 'utf8'))).toEqual({
      extends: appTsconfig().replace(/\\/g, '/'),
      angularCompilerOptions: { enableTemplateSourceLocations: true },
    });
    const ngc = await import('@angular/compiler-cli');
    const app = ngc.readConfiguration(appTsconfig());
    const read = ngc.readConfiguration(wrapper as string);
    expect(read.rootNames).toEqual(app.rootNames);
    expect(read.options).toMatchObject({ strictTemplates: true, enableTemplateSourceLocations: true });
    expect(app.options.enableTemplateSourceLocations).toBeUndefined();
  });

  it('makes the compiler tag each template element with its project-relative file, line and column', async () => {
    const located = await emit(templateSourceLocationsTsconfig(appTsconfig(), root) as string);

    expect(located).toContain('ɵɵattachSourceLocations("src/app/app.component.html", [[0, 0, 0, 0], [1, 16, 1, 2]])');
    // An inline template is located in its component's class file.
    expect(located).toMatch(
      /ɵɵattachSourceLocations\("src\/app\/inline\.component\.ts", \[\[0, \d+, 4, \d+\], \[1, \d+, 4, \d+\]\]\)/,
    );

    const plain = await emit(appTsconfig());
    expect(plain).toContain('AppComponent');
    expect(plain).not.toContain('ɵɵattachSourceLocations');
    expect(plain).not.toContain('src/app/app.component.html');
  });

  it('leaves an unchanged tsconfig untouched', () => {
    templateSourceLocationsTsconfig(appTsconfig(), root);
    const past = new Date(2000, 0, 1);
    fs.utimesSync(wrapperPath(), past, past);

    templateSourceLocationsTsconfig(appTsconfig(), root);

    expect(fs.statSync(wrapperPath()).mtime).toEqual(past);
  });

  it('turns the locations off, leaving no file and saying why, when the app tsconfig depends on its own directory', () => {
    const reasons: string[] = [];
    const onOff = (reason: string) => reasons.push(reason);
    // Without `files` or `include`, TypeScript includes the files under the config it reads.
    write('tsconfig.json', JSON.stringify({ compilerOptions }));
    expect(templateSourceLocationsTsconfig(appTsconfig(), root, onOff)).toBeUndefined();
    expect(fs.existsSync(wrapperPath())).toBe(false);

    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: { ...compilerOptions, rootDir: '${configDir}/src' },
        files: ['src/app/app.component.ts'],
      }),
    );
    expect(templateSourceLocationsTsconfig(appTsconfig(), root, onOff)).toBeUndefined();
    expect(fs.existsSync(wrapperPath())).toBe(false);

    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: { ...compilerOptions, paths: { '@lib': ['${configDir}/lib/index.ts'] } },
        files: ['src/app/app.component.ts'],
      }),
    );
    expect(templateSourceLocationsTsconfig(appTsconfig(), root, onOff)).toBeUndefined();
    expect(fs.existsSync(wrapperPath())).toBe(false);

    expect(reasons).toEqual([
      expect.stringMatching(/other root files .*no `files` or `include`/),
      expect.stringMatching(/other compiler options .*: rootDir$/),
      expect.stringMatching(/other compiler options .*: paths$/),
    ]);
  });

  it('keeps them on, with the same program, for `paths` without `baseUrl` inherited from another folder', async () => {
    write('lib/index.ts', 'export const lib = 1;\n');
    write(
      'config/tsconfig.base.json',
      JSON.stringify({ compilerOptions: { ...compilerOptions, paths: { '@lib': ['../lib/index.ts'] } } }),
    );
    write(
      'tsconfig.json',
      JSON.stringify({ extends: './config/tsconfig.base.json', files: ['src/app/app.component.ts'] }),
    );

    const wrapper = templateSourceLocationsTsconfig(appTsconfig(), root);

    expect(wrapper).toBe(wrapperPath());
    const ngc = await import('@angular/compiler-cli');
    const { default: ts } = await import('typescript');
    const app = ngc.readConfiguration(appTsconfig());
    const read = ngc.readConfiguration(wrapper as string);
    expect(read.rootNames).toEqual(app.rootNames);
    expect(read.options.enableTemplateSourceLocations).toBe(true);
    const resolveLib = (options: typeof app.options) =>
      ts.resolveModuleName('@lib', posix('src/app/app.component.ts'), options, ts.sys).resolvedModule?.resolvedFileName;
    expect(resolveLib(app.options)).toBe(posix('lib/index.ts'));
    expect(resolveLib(read.options)).toBe(posix('lib/index.ts'));
  });

  it('writes nothing for an app without the tsconfig', () => {
    const missing = path.join(root, 'tsconfig.app.json');
    const reasons: string[] = [];
    expect(templateSourceLocationsTsconfig(missing, root, (reason) => reasons.push(reason))).toBeUndefined();
    expect(fs.existsSync(path.join(root, 'node_modules'))).toBe(false);
    expect(reasons).toEqual([`${missing} does not exist`]);
  });
});
