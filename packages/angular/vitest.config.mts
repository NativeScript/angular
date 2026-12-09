import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/packages/angular',
  resolve: { tsconfigPaths: true },
  test: {
    name: 'angular',
    watch: false,
    globals: true,
    environment: 'node',
    passWithNoTests: true,
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/packages/angular',
      provider: 'v8',
    },
  },
});
