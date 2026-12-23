import { fileURLToPath } from 'node:url';
import { build, type Rolldown } from 'vite';
import { expect, it } from 'vitest';

const NG = '\0nativescript-angular';

it('keeps @nativescript/angular in the bundle although the package is marked side-effect free', async () => {
  const result = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'side-effect-free-angular',
        enforce: 'pre',
        resolveId: (id) => (id === '@nativescript/angular' ? { id: NG, moduleSideEffects: false } : null),
        load: (id) =>
          id === NG ? 'globalThis.nsng = { apiVersion: 1 }; export function runNativeScriptAngularApp() {}' : null,
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: { entry: fileURLToPath(new URL('./index.ts', import.meta.url)), formats: ['es'] },
      rolldownOptions: {
        external: (id) =>
          id.startsWith('./experimental/') ||
          (/^(@angular|@nativescript)\//.test(id) && id !== '@nativescript/angular'),
      },
    },
  })) as Rolldown.RolldownOutput[];
  const code = result[0].output.map((file) => (file.type === 'chunk' ? file.code : '')).join('\n');

  expect(code).toContain('globalThis.nsng = { apiVersion: 1 }');
});
