#!/usr/bin/env node
// Regenerates packages/angular/src/lib/router/upstream/ from angular/angular sources.
// Usage: node tools/router/sync-upstream.mjs --source <path-to-angular-checkout>
//          [--tag vX.Y.Z] [--out <dir>] [--no-nocheck]

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SCRIPT = 'tools/router/sync-upstream.mjs';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MANIFEST_PATH = path.join(repoRoot, 'tools/router/upstream-manifest.json');
const DEFAULT_OUT = 'packages/angular/src/lib/router/upstream';
const UPSTREAM_ROOT = 'packages/router/src';
const PUBLIC_MODULE = '@angular/router';
const MAX_LINE = 100;

class SyncError extends Error {}

function fail(message) {
  throw new SyncError(message);
}

function parseArgs(argv) {
  const args = { source: undefined, tag: undefined, out: DEFAULT_OUT, nocheck: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) fail(`${arg} needs a value`);
      return v;
    };
    switch (arg) {
      case '--source':
        args.source = value();
        break;
      case '--tag':
        args.tag = value();
        break;
      case '--out':
        args.out = value();
        break;
      case '--no-nocheck':
        args.nocheck = false;
        break;
      case '-h':
      case '--help':
        console.log(
          `Usage: node ${SCRIPT} --source <path-to-angular-checkout> [--tag vX.Y.Z] [--out <dir>] [--no-nocheck]`,
        );
        process.exit(0);
        break;
      default:
        fail(`Unknown argument: ${arg}`);
    }
  }
  if (!args.source) fail('--source <path-to-angular-checkout> is required');
  return args;
}

function git(source, gitArgs) {
  return execFileSync('git', ['-C', source, ...gitArgs], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function resolveTag(source, tag) {
  try {
    git(source, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
  } catch {
    fail(`Tag ${tag} does not exist in ${source}`);
  }
  return git(source, ['rev-parse', `${tag}^{commit}`]).trim();
}

function readUpstream(source, tag, file) {
  try {
    return git(source, ['show', `${tag}:${UPSTREAM_ROOT}/${file}`]);
  } catch {
    fail(`${UPSTREAM_ROOT}/${file} does not exist at ${tag}`);
  }
}

function loadManifest() {
  const raw = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const files = new Map();
  for (const entry of raw.files) {
    const file = typeof entry === 'string' ? entry : entry.path;
    const mode = typeof entry === 'string' ? 'full' : (entry.mode ?? 'full');
    if (mode !== 'full' && mode !== 'types') fail(`Manifest: unknown mode "${mode}" for ${file}`);
    if (files.has(file)) fail(`Manifest: duplicate entry ${file}`);
    files.set(file, mode);
  }
  return files;
}

/**
 * Names the public entry of the installed package exports under their own name, each mapped to
 * whether it is a runtime value. Aliased exports (`X as ɵY`) are internals and are excluded.
 */
function loadPublicApi() {
  const require = createRequire(path.join(repoRoot, 'package.json'));
  const pkgJsonPath = require.resolve(`${PUBLIC_MODULE}/package.json`);
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const typesEntry = path.resolve(path.dirname(pkgJsonPath), pkg.exports['.'].types);

  const program = ts.createProgram([typesEntry], {
    noEmit: true,
    skipLibCheck: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
  });
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(typesEntry);
  const exportsByName = new Map(checker.getExportsOfModule(checker.getSymbolAtLocation(sf)).map((s) => [s.name, s]));

  const isValue = new Map();
  const add = (name) => {
    const sym = exportsByName.get(name);
    if (!sym) fail(`${PUBLIC_MODULE}: cannot resolve public export ${name}`);
    const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    if (target.flags === ts.SymbolFlags.None) fail(`${PUBLIC_MODULE}: unresolved export ${name}`);
    isValue.set(name, (target.flags & ts.SymbolFlags.Value) !== 0);
  };
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt)) {
      if (!stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) {
        fail(`${typesEntry}: unsupported export form: ${stmt.getText(sf)}`);
      }
      for (const el of stmt.exportClause.elements) {
        if (!el.propertyName || el.propertyName.text === el.name.text) add(el.name.text);
      }
    } else if (ts.isExportAssignment(stmt)) {
      fail(`${typesEntry}: unsupported export assignment`);
    } else if (hasExportModifier(stmt)) {
      for (const name of declaredNames(stmt)) add(name);
    }
  }
  return { version: pkg.version, isValue };
}

function hasExportModifier(node) {
  return !!node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

function bindingNames(name, out = []) {
  if (ts.isIdentifier(name)) out.push(name.text);
  else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bindingNames(el.name, out);
  return out;
}

function declaredNames(stmt) {
  if (ts.isVariableStatement(stmt)) {
    return stmt.declarationList.declarations.flatMap((d) => bindingNames(d.name));
  }
  if (
    ts.isClassDeclaration(stmt) ||
    ts.isFunctionDeclaration(stmt) ||
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt) ||
    ts.isEnumDeclaration(stmt) ||
    ts.isModuleDeclaration(stmt)
  ) {
    return stmt.name && ts.isIdentifier(stmt.name) ? [stmt.name.text] : [];
  }
  return [];
}

/** Exported top-level declarations of public names, grouped by name (overloads, merges). */
function exportedPublicDeclarations(sf, isValue) {
  const byName = new Map();
  for (const stmt of sf.statements) {
    if (!hasExportModifier(stmt)) continue;
    for (const name of declaredNames(stmt)) {
      if (!isValue.has(name)) continue;
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(stmt);
    }
  }
  return byName;
}

const isTypeOnlyDeclaration = (stmt) => ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt);

const isRelative = (spec) => spec.startsWith('./') || spec.startsWith('../');

function resolveRelative(fromFile, spec, manifest) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  for (const candidate of [`${base}.ts`, `${base}/index.ts`]) {
    if (manifest.has(candidate)) return candidate;
  }
  return null;
}

/** Whether an identifier refers to a binding in scope, as opposed to naming a member or label. */
function isReference(id) {
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p)) return p.expression === id;
  if (ts.isQualifiedName(p)) return p.left === id;
  if (ts.isExportSpecifier(p)) {
    if (p.parent.parent.moduleSpecifier) return false;
    return (p.propertyName ?? p.name) === id;
  }
  if (ts.isBindingElement(p) && p.propertyName === id) return false;
  if (
    (ts.isPropertyAssignment(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isPropertySignature(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isMethodSignature(p) ||
      ts.isGetAccessorDeclaration(p) ||
      ts.isSetAccessorDeclaration(p) ||
      ts.isEnumMember(p)) &&
    p.name === id
  ) {
    return false;
  }
  if ((ts.isLabeledStatement(p) || ts.isBreakStatement(p) || ts.isContinueStatement(p)) && p.label === id) {
    return false;
  }
  return true;
}

function collectReferences(sf, skip) {
  const refs = new Set();
  const visit = (node) => {
    if (skip.has(node) || ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node)) {
      if (isReference(node)) refs.add(node.text);
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return refs;
}

function formatList(prefix, items, suffix) {
  const single = `${prefix}{${items.join(', ')}}${suffix}`;
  if (single.length <= MAX_LINE && !single.includes('\n')) return single;
  return `${prefix}{\n${items.map((i) => `  ${i},`).join('\n')}\n}${suffix}`;
}

/** Start of a statement including the comments directly attached above it. */
function attachedStart(sf, node) {
  const text = sf.text;
  let start = node.getStart(sf);
  const comments = ts.getLeadingCommentRanges(text, node.pos) ?? [];
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i];
    if (!/^[ \t]*\r?\n?[ \t]*$/.test(text.slice(c.end, start))) break;
    if (text.slice(c.pos, c.end).includes('@license')) break;
    start = c.pos;
  }
  return start;
}

function lineStart(text, pos) {
  return text.lastIndexOf('\n', pos - 1) + 1;
}

function removalRange(sf, node) {
  const text = sf.text;
  const start = lineStart(text, attachedStart(sf, node));
  let end = node.end;
  const rest = /^[ \t]*(\r?\n|$)/.exec(text.slice(end));
  if (rest) end += rest[0].length;
  return [start, end];
}

/** Merges whole-line removals separated only by whitespace and drops one now-redundant blank line. */
function normalizeRemovals(text, ranges) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && (r[0] <= last[1] || /^\s*$/.test(text.slice(last[1], r[0])))) {
      last[1] = Math.max(last[1], r[1]);
    } else {
      merged.push([...r]);
    }
  }
  for (const r of merged) {
    const blankBefore = r[0] >= 2 && text.slice(r[0] - 2, r[0]) === '\n\n';
    if (blankBefore && text[r[1]] === '\n') r[1] += 1;
    else if (blankBefore && r[1] === text.length) r[0] -= 1;
  }
  return merged;
}

function applyEdits(text, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let floor = Infinity;
  for (const e of sorted) {
    if (e.end > floor) fail(`internal: overlapping edits at ${e.start}-${e.end} (next starts at ${floor})`);
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    floor = e.start;
  }
  return out;
}

function transformFile(file, mode, source, ctx) {
  const { isValue, manifest } = ctx;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const removed = new Set();
  const edits = [];
  /** name -> {typeOnly: boolean} */
  const substituted = new Map();
  const imports = [];

  /** Public names whose exported declarations here are a different kind of thing; kept verbatim. */
  const collisions = [];

  const substitute = (name, typeOnly) => {
    const prev = substituted.get(name);
    substituted.set(name, { typeOnly: prev ? prev.typeOnly && typeOnly : typeOnly });
  };

  // A module-private declaration cannot be the public symbol, whatever its name. An exported one
  // is the public symbol only if it is the same kind of thing (value or type-only) as the package
  // export; otherwise it is an unrelated internal that happens to share the name.
  const publicDecls = exportedPublicDeclarations(sf, isValue);
  const substitutedStmts = new Set();
  for (const [name, stmts] of publicDecls) {
    const value = stmts.some((s) => !isTypeOnlyDeclaration(s));
    if (value !== isValue.get(name)) {
      collisions.push(name);
      continue;
    }
    substitute(name, !value);
    for (const s of stmts) substitutedStmts.add(s);
  }
  for (const stmt of substitutedStmts) {
    const names = declaredNames(stmt);
    const kept = names.filter((n) => !substituted.has(n));
    if (kept.length) {
      const where = `${file}:${sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1}`;
      fail(
        `${where}: statement declares public names (${names.filter((n) => substituted.has(n)).join(', ')}) ` +
          `together with names that must stay (${kept.join(', ')}); splitting it is not implemented`,
      );
    }
  }

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      imports.push(stmt);
      continue;
    }
    if (ts.isExportDeclaration(stmt)) {
      const spec = stmt.moduleSpecifier?.text;
      const named = stmt.exportClause && ts.isNamedExports(stmt.exportClause);
      if (spec && !isRelative(spec) && named) {
        // A re-export of a public name from another package must come from the public entry too,
        // and with the package's value/type nature, which the re-export statement does not state.
        const els = stmt.exportClause.elements;
        const pub = els.filter((el) => !el.propertyName && isValue.has(el.name.text));
        for (const el of pub) substitute(el.name.text, stmt.isTypeOnly || el.isTypeOnly || !isValue.get(el.name.text));
        if (pub.length === els.length) {
          removed.add(stmt);
        } else if (pub.length) {
          const kept = els.filter((el) => !pub.includes(el)).map((el) => el.getText(sf));
          const prefix = stmt.isTypeOnly ? 'export type ' : 'export ';
          edits.push({
            start: stmt.getStart(sf),
            end: stmt.end,
            text: formatList(prefix, kept, ` from ${stmt.moduleSpecifier.getText(sf)};`),
          });
        }
      }
      continue;
    }
    if (substitutedStmts.has(stmt)) {
      removed.add(stmt);
    } else if (mode === 'types' && !(isTypeOnlyDeclaration(stmt) || ts.isEnumDeclaration(stmt))) {
      removed.add(stmt);
    }
  }

  const refs = collectReferences(sf, removed);
  const missingImports = [];
  for (const imp of imports) {
    const clause = imp.importClause;
    if (!clause) continue;
    const spec = imp.moduleSpecifier.text;
    const keepDefault = clause.name && refs.has(clause.name.text);
    let namedText = null;
    let keptNames = [];
    let changed = !!clause.name && !keepDefault;
    if (clause.namedBindings) {
      if (ts.isNamespaceImport(clause.namedBindings)) {
        if (refs.has(clause.namedBindings.name.text)) namedText = clause.namedBindings.getText(sf);
        else changed = true;
      } else {
        const els = clause.namedBindings.elements;
        const kept = els.filter((el) => refs.has(el.name.text));
        keptNames = kept.map((el) => (el.propertyName ?? el.name).text);
        if (kept.length !== els.length) changed = true;
        if (kept.length) namedText = kept.map((el) => el.getText(sf));
      }
    }
    if (!keepDefault && namedText === null) {
      removed.add(imp);
      continue;
    }
    if (isRelative(spec) && !resolveRelative(file, spec, manifest)) {
      missingImports.push({ spec, names: keepDefault ? ['default', ...keptNames] : keptNames });
    }
    if (!changed) continue;
    const head = `import ${clause.isTypeOnly ? 'type ' : ''}${keepDefault ? clause.name.text : ''}`;
    const from = ` from ${imp.moduleSpecifier.getText(sf)};`;
    let text;
    if (Array.isArray(namedText)) text = formatList(`${head}${keepDefault ? ', ' : ''}`, namedText, from);
    else if (namedText) text = `${head}${keepDefault ? ', ' : ''}${namedText}${from}`;
    else text = `${head}${from}`;
    edits.push({ start: imp.getStart(sf), end: imp.end, text });
  }
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && !removed.has(stmt) && stmt.moduleSpecifier) {
      const spec = stmt.moduleSpecifier.text;
      if (isRelative(spec) && !resolveRelative(file, spec, manifest)) {
        const names =
          stmt.exportClause && ts.isNamedExports(stmt.exportClause)
            ? stmt.exportClause.elements.map((el) => (el.propertyName ?? el.name).text)
            : ['*'];
        missingImports.push({ spec, names });
      }
    }
  }

  const ranges = normalizeRemovals(
    source,
    [...removed].map((node) => removalRange(sf, node)),
  );
  for (const [start, end] of ranges) edits.push({ start, end, text: '' });

  if (substituted.size) {
    const names = [...substituted.keys()].sort();
    const items = names.map((n) => (substituted.get(n).typeOnly ? `type ${n}` : n));
    const block = formatList('import ', items, ` from '${PUBLIC_MODULE}';`) + '\n' + formatList('export ', items, ';');
    const lastImport = imports[imports.length - 1];
    const swallowed = lastImport && ranges.find(([s, e]) => lastImport.end >= s && lastImport.end < e);
    if (swallowed) {
      edits.push({ start: swallowed[0], end: swallowed[0], text: `${block}\n` });
    } else if (lastImport) {
      edits.push({ start: lastImport.end, end: lastImport.end, text: `\n${block}` });
    } else {
      const first = sf.statements[0];
      const at = first ? lineStart(source, attachedStart(sf, first)) : source.length;
      edits.push({ start: at, end: at, text: `${block}\n\n` });
    }
  }

  return {
    text: applyEdits(source, edits),
    substituted: [...substituted.keys()].sort(),
    collisions: collisions.sort(),
    missingImports,
  };
}

/**
 * The value/type test cannot tell two same-kind declarations apart, so at most one exported
 * declaration of each public name may pass it anywhere in the upstream tree.
 */
function checkNoSameKindImpostors(source, tag, isValue) {
  const files = git(source, ['ls-tree', '-r', '--name-only', tag, UPSTREAM_ROOT])
    .split('\n')
    .filter((f) => f.endsWith('.ts'));
  const owners = new Map();
  for (const f of files) {
    const text = git(source, ['show', `${tag}:${f}`]);
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    for (const [name, stmts] of exportedPublicDeclarations(sf, isValue)) {
      if (stmts.some((s) => !isTypeOnlyDeclaration(s)) !== isValue.get(name)) continue;
      if (!owners.has(name)) owners.set(name, []);
      owners.get(name).push(f.slice(UPSTREAM_ROOT.length + 1));
    }
  }
  const ambiguous = [...owners].filter(([, fs]) => fs.length > 1);
  if (ambiguous.length) {
    fail(
      'Public names declared by more than one upstream file; cannot tell which is the public symbol:\n' +
        ambiguous.map(([n, fs]) => `  ${n}: ${fs.join(', ')}`).join('\n'),
    );
  }
}

function exportedNames(sf) {
  const names = new Set();
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) names.add(el.name.text);
      } else if (!stmt.exportClause) {
        names.add('*');
      }
    } else if (hasExportModifier(stmt)) {
      for (const n of declaredNames(stmt)) names.add(n);
    }
  }
  return names;
}

function localBindings(sf) {
  const names = new Set();
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      const c = stmt.importClause;
      if (c.name) names.add(c.name.text);
      if (c.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.add(c.namedBindings.name.text);
        else for (const el of c.namedBindings.elements) names.add(el.name.text);
      }
    } else {
      for (const n of declaredNames(stmt)) names.add(n);
    }
  }
  return names;
}

/**
 * Every relative import in the output must name something its target still exports, and every
 * public name a file exports must be the binding imported from the package.
 */
function checkGeneratedGraph(outputs, manifest, isValue) {
  const parsed = new Map(
    [...outputs].map(([file, { text }]) => [
      file,
      ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
    ]),
  );
  const exportsOf = new Map([...parsed].map(([f, sf]) => [f, exportedNames(sf)]));
  const problems = [];
  for (const [file, sf] of parsed) {
    const locals = localBindings(sf);
    const fromPackage = new Set();
    const allowed = new Set(outputs.get(file).collisions);
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && stmt.moduleSpecifier.text === PUBLIC_MODULE) {
        for (const el of stmt.importClause?.namedBindings?.elements ?? []) fromPackage.add(el.name.text);
      }
    }
    const checkPublic = (exported, ok) => {
      if (isValue.has(exported) && !ok && !allowed.has(exported)) {
        problems.push(`${file}: exports public name ${exported} that is not the ${PUBLIC_MODULE} binding`);
      }
    };
    for (const stmt of sf.statements) {
      const isImport = ts.isImportDeclaration(stmt);
      const isExport = ts.isExportDeclaration(stmt);
      if (isExport && !stmt.moduleSpecifier && stmt.exportClause) {
        for (const el of stmt.exportClause.elements) {
          const local = (el.propertyName ?? el.name).text;
          if (!locals.has(local)) problems.push(`${file}: exports ${local}, which is not declared`);
          checkPublic(el.name.text, fromPackage.has(local));
        }
      } else if (isExport && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        const spec = stmt.moduleSpecifier.text;
        for (const el of stmt.exportClause.elements) {
          checkPublic(el.name.text, isRelative(spec) || spec === PUBLIC_MODULE);
        }
      } else if (!isImport && !isExport && hasExportModifier(stmt)) {
        for (const n of declaredNames(stmt)) checkPublic(n, false);
      }
      if (!(isImport || isExport) || !stmt.moduleSpecifier) continue;
      const spec = stmt.moduleSpecifier.text;
      if (!isRelative(spec)) continue;
      const target = resolveRelative(file, spec, manifest);
      if (!target) continue;
      const targetExports = exportsOf.get(target);
      let names = [];
      if (isImport && stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
        names = stmt.importClause.namedBindings.elements.map((el) => (el.propertyName ?? el.name).text);
      } else if (isExport && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        names = stmt.exportClause.elements.map((el) => (el.propertyName ?? el.name).text);
      }
      if (isImport && stmt.importClause?.name) names.push('default');
      for (const n of names) {
        if (!targetExports.has(n) && !targetExports.has('*')) {
          problems.push(`${file}: imports ${n} from ${spec}, which ${target} no longer exports`);
        }
      }
    }
  }
  if (problems.length) fail(`Generated import graph is broken:\n  ${problems.join('\n  ')}`);
}

function banner(file, tag, nocheck) {
  return [
    ...(nocheck ? ['// @ts-nocheck'] : []),
    `// Vendored from angular/angular ${UPSTREAM_ROOT}/${file} at ${tag}.`,
    `// Generated by ${SCRIPT}, do not edit.`,
    '',
    '',
  ].join('\n');
}

function upstreamMd(tag, sha, manifest, outputs) {
  const rows = [...manifest].map(([file, mode]) => {
    const subs = outputs.get(file).substituted;
    return `| \`${file}\` | ${mode} | ${subs.length ? subs.map((s) => `\`${s}\``).join(', ') : '-'} |`;
  });
  const collisionRows = [...outputs]
    .filter(([, o]) => o.collisions.length)
    .map(([file, o]) => `- \`${file}\`: ${o.collisions.map((c) => `\`${c}\``).join(', ')}`);
  return [
    '# Vendored `@angular/router` internals',
    '',
    `Generated by \`${SCRIPT}\`. Do not edit anything in this directory by hand; change the`,
    'manifest (`tools/router/upstream-manifest.json`) or the script and regenerate.',
    '',
    `- Upstream: angular/angular \`${UPSTREAM_ROOT}\``,
    `- Tag: \`${tag}\``,
    `- Commit: \`${sha}\``,
    '',
    '## Regenerate',
    '',
    '```sh',
    'npm run router:sync-upstream -- --source <path-to-angular-checkout>',
    '```',
    '',
    'The tag defaults to the installed `@angular/router` version.',
    '',
    '## Files',
    '',
    `Declarations of names that \`${PUBLIC_MODULE}\` exports publicly are removed and re-exported`,
    'from the installed package, so these files never define a second copy of a public class or token.',
    '',
    `| File | Mode | Taken from \`${PUBLIC_MODULE}\` |`,
    '| --- | --- | --- |',
    ...rows,
    '',
    ...(collisionRows.length
      ? [
          '## Kept despite a public name',
          '',
          'These exported declarations share a name with a public export but are a different kind of',
          'thing (a value where the package exports a type, or the reverse), so they are unrelated',
          'internals and are vendored verbatim. Importing these names from here does not give the',
          'public symbol.',
          '',
          ...collisionRows,
          '',
        ]
      : []),
  ].join('\n');
}

function resolveOutDir(out) {
  const outDir = path.resolve(process.cwd(), out);
  const rel = path.relative(repoRoot, outDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    fail(`--out must be a directory inside ${repoRoot} and not the repository root: ${outDir}`);
  }
  return outDir;
}

function clearOutDir(outDir) {
  if (!fs.existsSync(outDir)) return;
  const entries = fs.readdirSync(outDir);
  if (entries.length && !entries.includes('UPSTREAM.md')) {
    fail(
      `Refusing to delete ${outDir}: it is not empty and has no UPSTREAM.md, so it was not generated by this script`,
    );
  }
  fs.rmSync(outDir, { recursive: true, force: true });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const source = path.resolve(args.source);
  const outDir = resolveOutDir(args.out);
  const { version, isValue } = loadPublicApi();
  const installedTag = `v${version}`;
  const tag = args.tag ?? installedTag;
  if (tag !== installedTag) {
    fail(
      `--tag ${tag} does not match the installed ${PUBLIC_MODULE} ${version}; vendored code must match the package it runs against`,
    );
  }
  const sha = resolveTag(source, tag);
  const manifest = loadManifest();

  const outputs = new Map();
  const missing = [];
  for (const [file, mode] of manifest) {
    const result = transformFile(file, mode, readUpstream(source, tag, file), { isValue, manifest });
    outputs.set(file, { ...result, text: banner(file, tag, args.nocheck) + result.text });
    for (const m of result.missingImports) missing.push({ file, ...m });
  }
  if (missing.length) {
    fail(
      'Relative imports to files that are not in the manifest:\n' +
        missing.map((m) => `  ${m.file} -> ${m.spec}: ${m.names.join(', ')}`).join('\n'),
    );
  }
  checkGeneratedGraph(outputs, manifest, isValue);
  checkNoSameKindImpostors(source, tag, isValue);

  clearOutDir(outDir);
  for (const [file, { text }] of outputs) {
    const dest = path.join(outDir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  fs.writeFileSync(path.join(outDir, 'UPSTREAM.md'), upstreamMd(tag, sha, manifest, outputs));
  console.log(
    `Vendored ${outputs.size} files from ${tag} (${sha.slice(0, 12)}) into ${path.relative(repoRoot, outDir)}`,
  );
  for (const [file, { collisions }] of outputs) {
    if (collisions.length) {
      console.log(
        `  kept ${file}: ${collisions.join(', ')} (unrelated to the public ${collisions.length > 1 ? 'names' : 'name'})`,
      );
    }
  }
}

try {
  main();
} catch (e) {
  if (e instanceof SyncError) {
    console.error(`sync-upstream: ${e.message}`);
    process.exit(1);
  }
  throw e;
}
