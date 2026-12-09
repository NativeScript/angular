import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/packages/zone-js',
  resolve: { tsconfigPaths: true },
  test: {
    name: 'zone-js',
    watch: false,
    globals: true,
    environment: 'node',
    passWithNoTests: true,
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/packages/zone-js',
      provider: 'v8',
    },
  },
});
