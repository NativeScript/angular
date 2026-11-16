// Jest transformer for the ESM-only `.mjs` bundles under node_modules (e.g. @angular/*).
// ts-jest cannot be used for these: TypeScript treats a `.mjs` file name as ESM and keeps
// import/export as-is regardless of `module`, so the file is transpiled under a `.js` name.
const { createHash } = require('crypto');
const { readFileSync } = require('fs');
const ts = require('typescript');

// Jest's default cache key ignores the transformer itself and the TypeScript version.
const transformerKey = createHash('sha1').update(readFileSync(__filename)).update(ts.version).digest('hex');

module.exports = {
  getCacheKey(sourceText, sourcePath, { configString, instrument }) {
    return createHash('sha1')
      .update(transformerKey)
      .update(configString)
      .update(instrument ? 'instrument' : '')
      .update(sourcePath)
      .update(sourceText)
      .digest('hex');
  },
  process(sourceText, sourcePath) {
    const { outputText, sourceMapText } = ts.transpileModule(sourceText, {
      fileName: sourcePath.replace(/\.mjs$/, '.js'),
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        allowJs: true,
        sourceMap: true,
      },
    });
    return { code: outputText, map: sourceMapText };
  },
};
