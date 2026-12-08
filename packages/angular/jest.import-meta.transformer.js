// Jest runs specs as CommonJS, where `import.meta` is a syntax error. Source that
// reads it (`import.meta.hot`, `import.meta.url`) sees an empty object instead,
// which is what a build without a dev server provides.
exports.name = 'nativescript-import-meta';
exports.version = 1;

exports.factory = function factory({ configSet }) {
  const ts = configSet.compilerModule;
  return (context) => (sourceFile) => {
    const visit = (node) => {
      if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
        return ts.factory.createParenthesizedExpression(ts.factory.createObjectLiteralExpression([]));
      }
      return ts.visitEachChild(node, visit, context);
    };
    return ts.visitNode(sourceFile, visit);
  };
};
