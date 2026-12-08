import { describe, expect, it } from 'vitest';
import { isAnalogNoise } from './analog-warnings.js';

describe('Analog Angular optimizer warnings', () => {
  it('drops "Sourcemap is likely to be incorrect" for analogjs-router-optimization', () => {
    expect(
      isAnalogNoise(
        'Sourcemap is likely to be incorrect: a plugin (analogjs-router-optimization) was used to transform files',
      ),
    ).toBe(true);
  });

  it('drops the same warning for @analogjs/vite-plugin-angular-optimizer', () => {
    expect(
      isAnalogNoise(
        'Sourcemap is likely to be incorrect: a plugin (@analogjs/vite-plugin-angular-optimizer) was used to transform files',
      ),
    ).toBe(true);
  });

  it('keeps the warning for other optimizer plugins', () => {
    // We only silence the analog plugins because they deliberately
    // skip sourcemap generation; other tools might expose a real
    // bug the user wants to know about.
    expect(
      isAnalogNoise('Sourcemap is likely to be incorrect: a plugin (some-other-plugin) was used to transform files'),
    ).toBe(false);
  });
});

describe('Analog "contains Angular decorators but is not in the TypeScript program" warnings', () => {
  const buildAnalogWarning = (filePath: string) =>
    [
      `warning: [@analogjs/vite-plugin-angular]: "${filePath}" contains Angular decorators but is not in the TypeScript program. Ensure it is included in your tsconfig.`,
      '  Plugin: @analogjs/vite-plugin-angular',
      `  File: ${filePath}`,
    ].join('\n');

  it('drops the multi-line warning shape Vite actually emits', () => {
    const msg = buildAnalogWarning('/Users/me/app/src/app/shared/services/schedule-time.service.ts');
    expect(isAnalogNoise(msg)).toBe(true);
  });

  it('drops the warning for any source path (services, components, pipes, directives)', () => {
    const paths = [
      '/abs/src/app/shared/services/foo.service.ts',
      '/abs/src/app/components/bar.component.ts',
      '/abs/src/app/pipes/baz.pipe.ts',
      '/abs/src/app/directives/qux.directive.ts',
      '/abs/src/app/utils/dynamic-import-target.ts',
    ];
    for (const p of paths) {
      expect(isAnalogNoise(buildAnalogWarning(p)), `should suppress for ${p}`).toBe(true);
    }
  });

  it('drops the single-line variant (no trailing Plugin/File lines)', () => {
    // Vite sometimes wraps the message without the multi-line
    // payload (e.g. when warnOnce dedupes). We must catch both
    // shapes — gating purely on the unique substring keeps the
    // match robust.
    const msg = `[@analogjs/vite-plugin-angular]: "/abs/foo.ts" contains Angular decorators but is not in the TypeScript program. Ensure it is included in your tsconfig.`;
    expect(isAnalogNoise(msg)).toBe(true);
  });

  it('handles ANSI-colored variants (picocolors-wrapped TTY output)', () => {
    const wrapped = `\u001b[33mwarning: [@analogjs/vite-plugin-angular]: "/abs/foo.ts" contains Angular decorators but is not in the TypeScript program. Ensure it is included in your tsconfig.\u001b[39m`;
    expect(isAnalogNoise(wrapped)).toBe(true);
  });

  it('does NOT suppress unrelated Analog warnings (only the decorator-missing-from-program one)', () => {
    // Guards against over-aggressive matching — any Analog
    // warning that ISN'T this specific message must still
    // surface so we don't silently swallow real diagnostics.
    expect(isAnalogNoise('warning: [@analogjs/vite-plugin-angular]: Failed to compile component template')).toBe(false);
    expect(isAnalogNoise('warning: [@analogjs/vite-plugin-angular]: Inline style URL could not be resolved')).toBe(
      false,
    );
  });

  it('does NOT suppress similar wording from non-Analog sources', () => {
    // Same hallmark phrase but from a different plugin → keep.
    // Defensive: if some other tool ever emits the same text we
    // shouldn't blindly hide it.
    expect(
      isAnalogNoise(
        'warning: [some-other-plugin]: file contains Angular decorators but is not in the TypeScript program',
      ),
    ).toBe(false);
  });
});

describe("Angular's HMR loader import", () => {
  const warning = (code: string) =>
    `warning: \n/app/src/home.component.ts\n240 |  import(${code}).then((m) => m.default)\nThe above dynamic import cannot be analyzed by Vite.`;

  it('drops the import-analysis warning for the component HMR loader', () => {
    expect(isAnalogNoise(warning('i0.ɵɵgetReplaceMetadataURL(id, t, import.meta.url)'))).toBe(true);
  });

  it('keeps the warning for app code', () => {
    expect(isAnalogNoise(warning('`./pages/${name}.ts`'))).toBe(false);
  });
});
