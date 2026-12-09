import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const ROOT = process.cwd();
const SRC = path.join(ROOT, 'src');

const RESOLVE_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  allowImportingTsExtensions: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
  lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
};

const RESOLUTION_CACHE = ts.createModuleResolutionCache(ROOT, f => f, RESOLVE_OPTIONS);

interface ExtractedImports {
  specifiers: string[];
  dynamicErrors: string[];
}

/** Extract static and literal dynamic import/export specifiers using TypeScript AST, flagging non-literal dynamic imports. */
function extractImports(filePath: string, text: string = fs.readFileSync(filePath, 'utf8')): ExtractedImports {
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false);
  const specifiers: string[] = [];
  const dynamicErrors: string[] = [];
  const literalText = (expr: ts.Expression): string | null =>
    ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) ? expr.text : null;

  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const lit = literalText(node.moduleSpecifier);
      if (lit !== null) specifiers.push(lit);
      else dynamicErrors.push(`non-literal module specifier: ${node.moduleSpecifier.getText(sf)}`);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const first = node.arguments[0];
      const lit = first ? literalText(first) : null;
      if (lit !== null) specifiers.push(lit);
      else dynamicErrors.push(`non-literal dynamic import: ${node.getText(sf)}`);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const lit = literalText(node.moduleReference.expression);
      if (lit !== null) specifiers.push(lit);
      else dynamicErrors.push(`non-literal import=require: ${node.getText(sf)}`);
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument) && (ts.isStringLiteral(node.argument.literal) || ts.isNoSubstitutionTemplateLiteral(node.argument.literal))) {
        specifiers.push(node.argument.literal.text);
      } else {
        dynamicErrors.push(`non-literal import() type: ${node.getText(sf)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { specifiers, dynamicErrors };
}

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTs(full));
    else if (/\.(?:ts|mts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out.sort();
}

const relFromSrc = (p: string): string => path.relative(SRC, p).replace(/\\/g, '/');

/** Resolve a specifier using TypeScript's NodeNext resolver so `./lut.js` resolves to `lut.ts`. */
function resolveModule(fromFile: string, spec: string): string | null {
  const res = ts.resolveModuleName(spec, fromFile, RESOLVE_OPTIONS, ts.sys, RESOLUTION_CACHE).resolvedModule;
  return res ? path.resolve(res.resolvedFileName) : null;
}

const FORBIDDEN_DOM_GLOBALS = new Set([
  'window', 'document', 'localStorage', 'sessionStorage', 'indexedDB',
  'navigator', 'location', 'history', 'screen',
  'HTMLElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node', 'Document', 'Window',
  'ResizeObserver', 'IntersectionObserver', 'MutationObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'matchMedia', 'customElements',
]);

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (true) {
    if (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isTypeAssertionExpression(cur) || ts.isNonNullExpression(cur) || ts.isSatisfiesExpression(cur)) {
      cur = cur.expression;
    } else {
      return cur;
    }
  }
}

function isDeclarationName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (
    (ts.isParameter(p) && p.name === node) ||
    (ts.isVariableDeclaration(p) && p.name === node) ||
    (ts.isBindingElement(p) && (p.name === node || p.propertyName === node)) ||
    (ts.isPropertyAssignment(p) && p.name === node) ||
    (ts.isPropertySignature(p) && p.name === node) ||
    (ts.isPropertyDeclaration(p) && p.name === node) ||
    (ts.isMethodDeclaration(p) && p.name === node) ||
    (ts.isMethodSignature(p) && p.name === node) ||
    (ts.isFunctionDeclaration(p) && p.name === node) ||
    (ts.isClassDeclaration(p) && p.name === node) ||
    (ts.isInterfaceDeclaration(p) && p.name === node) ||
    (ts.isTypeAliasDeclaration(p) && p.name === node) ||
    (ts.isEnumDeclaration(p) && p.name === node) ||
    (ts.isEnumMember(p) && p.name === node) ||
    (ts.isImportSpecifier(p) && (p.name === node || p.propertyName === node)) ||
    (ts.isExportSpecifier(p) && (p.name === node || p.propertyName === node))
  );
}

function hasDomLibDeclaration(sym: ts.Symbol | undefined): boolean {
  const decls = sym?.getDeclarations();
  if (!decls || decls.length === 0) return false;
  return decls.some(d => /^lib\.dom(?:\.|\b).*\.d\.ts$/i.test(path.basename(d.getSourceFile().fileName)));
}

function isGlobalRootSymbol(checker: ts.TypeChecker, node: ts.Expression): boolean {
  const base = unwrapExpr(node);
  if (!ts.isIdentifier(base)) return false;
  if (base.text === 'globalThis') {
    const sym = checker.getSymbolAtLocation(base);
    const decls = sym?.getDeclarations();
    return !decls || decls.every(d => path.basename(d.getSourceFile().fileName).startsWith('lib.'));
  }
  if (base.text === 'self' || base.text === 'window') {
    return hasDomLibDeclaration(checker.getSymbolAtLocation(base));
  }
  return false;
}

/** Find references to browser-only DOM globals (both direct and via `globalThis`/`self`) using TypeScript's TypeChecker. */
function findDomGlobals(program: ts.Program, files: readonly string[], allow: ReadonlyMap<string, number> = new Map()): { violations: string[]; matchedAllow: Map<string, number> } {
  const checker = program.getTypeChecker();
  const violations: string[] = [];
  const matchedAllow = new Map<string, number>();

  const recordHit = (key: string): void => {
    const limit = allow.get(key) ?? 0;
    const seen = (matchedAllow.get(key) ?? 0) + 1;
    if (seen <= limit) {
      matchedAllow.set(key, seen);
    } else {
      violations.push(key);
    }
  };

  for (const file of files) {
    const sf = program.getSourceFile(file);
    assert.ok(sf, `missing SourceFile in TS program: ${file}`);
    const rel = path.relative(SRC, file).replace(/\\/g, '/');

    const propertyKeyName = (name: ts.PropertyName): string | null => {
      if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
      if (ts.isComputedPropertyName(name) && (ts.isStringLiteral(name.expression) || ts.isNoSubstitutionTemplateLiteral(name.expression))) {
        return name.expression.text;
      }
      return null;
    };

    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && isGlobalRootSymbol(checker, node.initializer)) {
        for (const el of node.name.elements) {
          const prop = el.propertyName ? propertyKeyName(el.propertyName) : ts.isIdentifier(el.name) ? el.name.text : null;
          if (prop && FORBIDDEN_DOM_GLOBALS.has(prop)) recordHit(`${rel}: globalThis.${prop}`);
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isObjectLiteralExpression(node.left) && isGlobalRootSymbol(checker, node.right)) {
        for (const prop of node.left.properties) {
          const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text
            : ts.isPropertyAssignment(prop) ? propertyKeyName(prop.name) : null;
          if (key && FORBIDDEN_DOM_GLOBALS.has(key)) recordHit(`${rel}: globalThis.${key}`);
        }
      }
      if (ts.isPropertyAccessExpression(node) && FORBIDDEN_DOM_GLOBALS.has(node.name.text) && isGlobalRootSymbol(checker, node.expression)) {
        recordHit(`${rel}: globalThis.${node.name.text}`);
        return;
      }
      if (ts.isElementAccessExpression(node) && node.argumentExpression && (ts.isStringLiteral(node.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(node.argumentExpression))) {
        const key = node.argumentExpression.text;
        if (FORBIDDEN_DOM_GLOBALS.has(key) && isGlobalRootSymbol(checker, node.expression)) {
          recordHit(`${rel}: globalThis.${key}`);
          return;
        }
      }
      if (ts.isIdentifier(node) && FORBIDDEN_DOM_GLOBALS.has(node.text)) {
        const p = node.parent;
        if (!isDeclarationName(node)
          && !(ts.isPropertyAccessExpression(p) && p.name === node)
          && !(ts.isQualifiedName(p) && p.right === node)
          && !(ts.isTypeOfExpression(p) && p.expression === node)
        ) {
          const sym = checker.getSymbolAtLocation(node);
          if (hasDomLibDeclaration(sym)) {
            recordHit(`${rel}: ${node.text}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { violations, matchedAllow };
}

function collectClosure(rootRel: string): { files: string[]; violations: string[] } {
  const rootAbs = path.join(SRC, rootRel);
  const seen = new Set<string>([rootAbs]);
  const stack = [rootAbs];
  const violations: string[] = [];
  while (stack.length) {
    const cur = stack.pop()!;
    const curRel = relFromSrc(cur);
    const { specifiers, dynamicErrors } = extractImports(cur);
    for (const err of dynamicErrors) violations.push(`${rootRel} -> ${curRel}: ${err}`);
    for (const spec of specifiers) {
      if (!spec.startsWith('.')) { violations.push(`${rootRel} -> ${curRel} -> external "${spec}"`); continue; }
      const resolved = resolveModule(cur, spec);
      if (!resolved) { violations.push(`${rootRel} -> ${curRel} -> unresolved "${spec}"`); continue; }
      if (!resolved.startsWith(SRC + path.sep)) { violations.push(`${rootRel} -> ${curRel} -> outside src "${spec}"`); continue; }
      if (!seen.has(resolved)) { seen.add(resolved); stack.push(resolved); }
    }
  }
  return { files: [...seen].sort(), violations };
}

test('boundary scanner resolves .js -> .ts, flags dynamic imports, catches globalThis.document/window.fetch, and ignores locals & typeof', () => {
  // TypeScript NodeNext resolution catches `./lut.js` pointing at `src/app/heatmap/lut.ts`.
  const resolved = resolveModule(path.join(SRC, 'app', 'heatmap', 'canvas.ts'), './lut.js');
  assert.equal(resolved ? relFromSrc(resolved) : null, 'app/heatmap/lut.ts');

  // Dynamic template expressions, two-arg import(), and TypeScript import = require(...) are caught.
  const dyn = extractImports('virtual.ts', [
    'import ws = require("ws");',
    'const a = import(`./${name}.ts`);',
    'const b = import("./lut.js", { with: { type: "json" } });',
    'const c = import(`./plain.ts`);',
  ].join('\n'));
  assert.deepEqual(dyn.specifiers, ['ws', './lut.js', './plain.ts']);
  assert.equal(dyn.dynamicErrors.length, 1);

  // TypeChecker DOM check distinguishes real globals (including globalThis destructuring) from local variables and guarded `typeof`.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-dom-check-'));
  try {
    const probe = path.join(tmpDir, 'probe.ts');
    fs.writeFileSync(probe, [
      'export function safe(window: { size: number }): string { return typeof document === "undefined" ? String(window.size) : "ok"; }',
      'export const leak1 = () => window.fetch("https://example.invalid");',
      'export const leak2 = () => (globalThis as { document?: unknown }).document;',
      'export const leak3 = () => globalThis["localStorage"];',
      'export const leak4 = () => { const { document: d } = globalThis; return d; };',
      'export const leak5 = () => { let sessionStorage: unknown; ({ sessionStorage } = globalThis); return sessionStorage; };',
    ].join('\n'));
    const program = ts.createProgram([probe], RESOLVE_OPTIONS);
    const { violations } = findDomGlobals(program, [probe]);
    assert.equal(violations.length, 5, `unexpected violations: ${violations.join(', ')}`);
    assert.ok(violations.some(v => v.endsWith(': window')));
    assert.equal(violations.filter(v => v.endsWith(': globalThis.document')).length, 2);
    assert.ok(violations.some(v => v.endsWith(': globalThis.localStorage')));
    assert.ok(violations.some(v => v.endsWith(': globalThis.sessionStorage')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('src/shared/ has zero external imports, zero non-literal dynamic imports, and zero imports outside src/shared/', () => {
  const sharedDir = path.join(SRC, 'shared');
  const violations: string[] = [];
  for (const file of listTs(sharedDir)) {
    const rel = relFromSrc(file);
    const { specifiers, dynamicErrors } = extractImports(file);
    for (const err of dynamicErrors) violations.push(`${rel}: ${err}`);
    for (const spec of specifiers) {
      if (!spec.startsWith('.')) { violations.push(`${rel} -> external "${spec}"`); continue; }
      const resolved = resolveModule(file, spec);
      if (!resolved) { violations.push(`${rel} -> unresolved "${spec}"`); continue; }
      const target = relFromSrc(resolved);
      if (!target.startsWith('shared/')) violations.push(`${rel} -> outside "${spec}" (${target})`);
    }
  }
  assert.deepEqual(violations, []);
});

test('src/shared/ and src/app/script/lang/index.ts closure stay free of browser DOM globals', () => {
  const sharedFiles = listTs(path.join(SRC, 'shared'));
  const langClosure = collectClosure('app/script/lang/index.ts');
  assert.deepEqual(langClosure.violations, []);

  const allFiles = [...new Set([...sharedFiles, ...langClosure.files])];
  const program = ts.createProgram(allFiles, RESOLVE_OPTIONS);

  // Only the single guarded visibility check in `shared/far-book.ts` reads `globalThis.document`.
  const sharedAllow = new Map([['shared/far-book.ts: globalThis.document', 1]]);
  const sharedCheck = findDomGlobals(program, sharedFiles, sharedAllow);
  assert.deepEqual(sharedCheck.violations, []);
  assert.equal(sharedCheck.matchedAllow.get('shared/far-book.ts: globalThis.document'), 1, 'update allow-list if far-book.ts no longer reads globalThis.document');

  const langCheck = findDomGlobals(program, langClosure.files);
  assert.deepEqual(langCheck.violations, []);
});

test('standalone src/app/heatmap/ core imports only within src/app/heatmap/ (no i18n, theme, store, view, or lut.ts)', () => {
  const coreFiles = ['gl.ts', 'canvas.ts', 'ramp.ts', 'window.ts', 'coins.ts', 'index.ts'];
  const violations: string[] = [];
  for (const name of coreFiles) {
    const file = path.join(SRC, 'app', 'heatmap', name);
    const { specifiers, dynamicErrors } = extractImports(file);
    for (const err of dynamicErrors) violations.push(`app/heatmap/${name}: ${err}`);
    for (const spec of specifiers) {
      if (!spec.startsWith('.')) { violations.push(`app/heatmap/${name} -> external "${spec}"`); continue; }
      const resolved = resolveModule(file, spec);
      if (!resolved) { violations.push(`app/heatmap/${name} -> unresolved "${spec}"`); continue; }
      const target = relFromSrc(resolved);
      if (!target.startsWith('app/heatmap/')) violations.push(`app/heatmap/${name} -> outside "${spec}" (${target})`);
      if (target === 'app/heatmap/lut.ts') violations.push(`app/heatmap/${name} -> ui lut.ts`);
    }
  }
  assert.deepEqual(violations, []);
});

test('src/app/script/lang/ execution modules stay free of i18n, store, panes, and external imports', () => {
  const langDir = path.join(SRC, 'app', 'script', 'lang');
  const violations: string[] = [];
  for (const file of listTs(langDir)) {
    const rel = relFromSrc(file);
    if (rel === 'app/script/lang/reference.ts') continue; // doc formatter reads inEnglish + messages
    const { specifiers, dynamicErrors } = extractImports(file);
    for (const err of dynamicErrors) violations.push(`${rel}: ${err}`);
    for (const spec of specifiers) {
      if (!spec.startsWith('.')) { violations.push(`${rel} -> external "${spec}"`); continue; }
      const resolved = resolveModule(file, spec);
      if (!resolved) { violations.push(`${rel} -> unresolved "${spec}"`); continue; }
      const target = relFromSrc(resolved);
      if (!target.startsWith('app/script/')) violations.push(`${rel} -> outside script/ "${spec}" (${target})`);
      if (target === 'app/script/messages.ts') violations.push(`${rel} -> messages.ts (i18n)`);
    }
  }
  assert.deepEqual(violations, []);
});

test('src/app/source.ts and decoupled models do not import store.ts or panes/ (and arithmetic models stay free of i18n.ts)', () => {
  const noStoreOrPanes = [
    'app/source.ts',
    'app/cvd/families.ts',
    'app/script/inputs.ts',
    'app/tpo/model.ts',
    'app/vwap/vwap.ts',
    'app/keylevels/levels.ts',
    'app/keylevels/history.ts',
    'app/footprint/runs.ts',
    'app/traded/levels.ts',
    'app/measures/model.ts',
    'app/measures/defs/oi.ts',
    'app/measures/volume-strip.ts',
    'app/range/delta-lines.ts',
    'app/range/oi-lines.ts',
    'app/range/oi-summary.ts',
    'app/range/stats.ts',
  ];
  const noI18n = new Set([
    'app/source.ts',
    'app/cvd/families.ts',
    'app/script/inputs.ts',
    'app/tpo/model.ts',
    'app/vwap/vwap.ts',
    'app/keylevels/levels.ts',
    'app/keylevels/history.ts',
    'app/footprint/runs.ts',
    'app/traded/levels.ts',
    'app/range/oi-summary.ts',
  ]);
  const violations: string[] = [];
  for (const rel of noStoreOrPanes) {
    const file = path.join(SRC, rel);
    const { specifiers, dynamicErrors } = extractImports(file);
    for (const err of dynamicErrors) violations.push(`${rel}: ${err}`);
    for (const spec of specifiers) {
      if (!spec.startsWith('.')) continue;
      const resolved = resolveModule(file, spec);
      if (!resolved) { violations.push(`${rel} -> unresolved "${spec}"`); continue; }
      const target = relFromSrc(resolved);
      if (target === 'app/store.ts' || target.startsWith('app/panes/') || (noI18n.has(rel) && target === 'app/i18n.ts')) {
        violations.push(`${rel} -> ${target}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('library barrel entry points never transitively pull in store.ts, i18n.ts, theme.ts, plus/, or panes/', () => {
  const roots = ['shared/index.ts', 'app/heatmap/index.ts', 'app/script/lang/index.ts'];
  const forbidden = (rel: string): boolean =>
    rel === 'app/store.ts' || rel === 'app/i18n.ts' || rel === 'app/theme.ts' || rel.startsWith('app/plus/') || rel.startsWith('app/panes/');
  const violations: string[] = [];
  for (const root of roots) {
    const { files, violations: closureViolations } = collectClosure(root);
    violations.push(...closureViolations);
    for (const f of files) {
      const rel = relFromSrc(f);
      if (forbidden(rel)) violations.push(`${root} -> ${rel}`);
    }
  }
  assert.deepEqual(violations, []);
});

test('tsconfig.lib.json emits clean declarations with types:[] and Node-importable shared & script barrels', async () => {
  const cfgPath = path.join(ROOT, 'tsconfig.lib.json');
  const raw = ts.readConfigFile(cfgPath, ts.sys.readFile);
  assert.equal(raw.error, undefined);
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'hlm-lib-emit-'));
  try {
    const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, ROOT, { outDir: tmpOut });
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.options.types, [], 'tsconfig.lib.json must not implicitly pull in @types/node');
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const emit = program.emit();
    const diags = ts.getPreEmitDiagnostics(program).concat(emit.diagnostics);
    assert.deepEqual(diags.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
    assert.equal(emit.emitSkipped, false);

    // Emitted ESM barrels must load cleanly in plain Node (no DOM required for shared & script/lang).
    fs.writeFileSync(path.join(tmpOut, 'package.json'), '{"type":"module"}\n');
    const shared = await import(pathToFileURL(path.join(tmpOut, 'shared', 'index.js')).href) as Record<string, unknown>;
    const lang = await import(pathToFileURL(path.join(tmpOut, 'app', 'script', 'lang', 'index.js')).href) as Record<string, unknown>;
    assert.equal(typeof shared.Engine, 'function');
    assert.equal(typeof shared.encodeLevels, 'function');
    assert.equal(typeof lang.analyze, 'function');
    assert.equal(typeof lang.runScript, 'function');
    assert.ok(fs.existsSync(path.join(tmpOut, 'app', 'heatmap', 'index.d.ts')));
    assert.equal(fs.existsSync(path.join(tmpOut, 'app', 'store.d.ts')), false);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
