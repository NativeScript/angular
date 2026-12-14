import { NativeScriptConfig } from '@nativescript/core';

// NS_BUNDLER=webpack|vite picks the bundler. Unset, the app runs on Vite and its unit
// tests on webpack: the test entry (src/test.ts) loads specs with webpack's require.context.
const bundler = process.env.NS_BUNDLER ?? (process.argv.includes('test') ? 'webpack' : 'vite');

export default {
  id: 'org.nativescript.demong',
  appResourcesPath: 'App_Resources',
  bundler,
  bundlerConfigPath: bundler === 'vite' ? 'vite.config.mts' : 'webpack.config.js',
  android: {
    v8Flags: '--expose_gc',
    markingMode: 'none',
    codeCache: true,
    suppressCallJSMethodExceptions: false,
    discardUncaughtJsExceptions: true,
  },
  ios: {
    discardUncaughtJsExceptions: false,
  },
  appPath: 'src',
  cli: {
    packageManager: 'npm',
    additionalPathsToClean: ['.ns-vite-build'],
  },
} as NativeScriptConfig;
