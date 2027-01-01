import * as fs from 'node:fs';
import * as acorn from 'acorn';
import * as ts from 'typescript';
import type { LogHandler } from '../../types/index.js';
import { getOrExtractSync, getOrExtractAsync } from '../../cache/extraction-cache.js';

export interface ImportedSymbol {
  /** Exported name in the target module (e.g. `'Foo'`, `'default'`, `'*'`). */
  name: string;
  /** Local binding name in this file (same as `name` if not aliased). */
  local: string;
  /** Whether this individual symbol is type-only (`import { type Foo }`). */
  isTypeOnly: boolean;
}

export type ImportKind =
  | 'import'
  | 'reexport'
  | 'export-star'
  | 'dynamic'
  | 'require';

export interface AstImportRecord {
  specifier: string;
  line: number;
  column?: number;
  file: string;
  symbols: ImportedSymbol[];
  isTypeOnly: boolean;
  isDynamic: boolean;
  isRequire: boolean;
  isExportStar: boolean;
  isDefault: boolean;
  kind: ImportKind;
}

function emitLog(log: LogHandler | undefined, level: 'warn' | 'debug', message: string): void {
  if (log) {
    log(level, message, { _module: 'import-scanner' });
    return;
  }
  if (level === 'warn') {
    console.warn(message);
  } else {
    console.debug(message);
  }
}

function isJsExtension(filePath: string): boolean {
  return (
    filePath.endsWith('.js') ||
    filePath.endsWith('.mjs') ||
    filePath.endsWith('.cjs')
  );
}

function getScriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (isJsExtension(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function getLineAndColumn(sourceFile: ts.SourceFile, node: ts.Node): { line: number; column: number } {
  const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { line: pos.line + 1, column: pos.character + 1 };
}

function getLine(sourceFile: ts.SourceFile, node: ts.Node): number {
  return getLineAndColumn(sourceFile, node).line;
}

function extractImportDeclaration(
  node: ts.ImportDeclaration,
  sourceFile: ts.SourceFile,
  filePath: string,
): AstImportRecord | null {
  if (!ts.isStringLiteral(node.moduleSpecifier)) return null;

  const specifier = node.moduleSpecifier.text;
  const { line, column } = getLineAndColumn(sourceFile, node);
  const clause = node.importClause;

  if (!clause) {
    return {
      specifier,
      line,
      column,
      file: filePath,
      symbols: [],
      isTypeOnly: false,
      isDynamic: false,
      isRequire: false,
      isExportStar: false,
      isDefault: false,
      kind: 'import',
    };
  }

  const clauseIsTypeOnly = Boolean(clause.isTypeOnly);
  const symbols: ImportedSymbol[] = [];
  let isDefault = false;

  if (clause.name) {
    isDefault = true;
    symbols.push({
      name: 'default',
      local: clause.name.text,
      isTypeOnly: clauseIsTypeOnly,
    });
  }

  if (clause.namedBindings) {
    if (ts.isNamespaceImport(clause.namedBindings)) {
      symbols.push({
        name: '*',
        local: clause.namedBindings.name.text,
        isTypeOnly: clauseIsTypeOnly,
      });
    } else if (ts.isNamedImports(clause.namedBindings)) {
      for (const el of clause.namedBindings.elements) {
        const origName = el.propertyName ? el.propertyName.text : el.name.text;
        const localName = el.name.text;
        const elIsTypeOnly = clauseIsTypeOnly || Boolean(el.isTypeOnly);
        if (origName === 'default') {
          isDefault = true;
        }
        symbols.push({
          name: origName,
          local: localName,
          isTypeOnly: elIsTypeOnly,
        });
      }
    }
  }

  const isTypeOnly =
    clauseIsTypeOnly || (symbols.length > 0 && symbols.every((s) => s.isTypeOnly));

  return {
    specifier,
    line,
    column,
    file: filePath,
    symbols,
    isTypeOnly,
    isDynamic: false,
    isRequire: false,
    isExportStar: false,
    isDefault,
    kind: 'import',
  };
}

function extractExportDeclaration(
  node: ts.ExportDeclaration,
  sourceFile: ts.SourceFile,
  filePath: string,
): AstImportRecord | null {
  if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) {
    return null;
  }

  const specifier = node.moduleSpecifier.text;
  const { line, column } = getLineAndColumn(sourceFile, node);
  const declIsTypeOnly = Boolean(node.isTypeOnly);

  if (!node.exportClause) {
    return {
      specifier,
      line,
      column,
      file: filePath,
      symbols: [{ name: '*', local: '*', isTypeOnly: declIsTypeOnly }],
      isTypeOnly: declIsTypeOnly,
      isDynamic: false,
      isRequire: false,
      isExportStar: true,
      isDefault: false,
      kind: 'export-star',
    };
  }

  if (ts.isNamespaceExport(node.exportClause)) {
    return {
      specifier,
      line,
      column,
      file: filePath,
      symbols: [
        {
          name: '*',
          local: node.exportClause.name.text,
          isTypeOnly: declIsTypeOnly,
        },
      ],
      isTypeOnly: declIsTypeOnly,
      isDynamic: false,
      isRequire: false,
      isExportStar: true,
      isDefault: false,
      kind: 'export-star',
    };
  }

  if (ts.isNamedExports(node.exportClause)) {
    const symbols: ImportedSymbol[] = [];
    let isDefault = false;

    for (const el of node.exportClause.elements) {
      const origName = el.propertyName ? el.propertyName.text : el.name.text;
      const localName = el.name.text;
      if (origName === 'default') {
        isDefault = true;
      }
      symbols.push({
        name: origName,
        local: localName,
        isTypeOnly: declIsTypeOnly || Boolean(el.isTypeOnly),
      });
    }

    const isTypeOnly =
      declIsTypeOnly || (symbols.length > 0 && symbols.every((s) => s.isTypeOnly));

    return {
      specifier,
      line,
      column,
      file: filePath,
      symbols,
      isTypeOnly,
      isDynamic: false,
      isRequire: false,
      isExportStar: false,
      isDefault,
      kind: 'reexport',
    };
  }

  return null;
}

function getRootEntityName(name: ts.EntityName): string {
  let current: ts.EntityName = name;
  while (ts.isQualifiedName(current)) {
    current = current.left;
  }
  return current.text;
}

/**
 * Extracts all imports and re-exports from source code using the TypeScript AST.
 * Captures static imports, type-only imports/re-exports, `export *`, dynamic `import()`,
 * `require()`, `import = require()`, and `import('...')` type nodes.
 */
export function extractAstImportsFromCode(
  code: string,
  filePath: string,
  log?: LogHandler,
): AstImportRecord[] | null {
  if (isJsExtension(filePath)) {
    try {
      acorn.parse(code, {
        ecmaVersion: 'latest',
        sourceType: 'module',
      });
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      emitLog(log, 'warn', `[System] [NITS Parser] Warning: Failed to parse imports in "${filePath}".`);
      emitLog(log, 'debug', `  Detail: ${message}`);
      return null;
    }
  }

  const sourceFile = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    false,
    getScriptKind(filePath),
  );

  const results: AstImportRecord[] = [];

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node)) {
      const rec = extractImportDeclaration(node, sourceFile, filePath);
      if (rec) results.push(rec);
      return;
    }

    if (ts.isExportDeclaration(node)) {
      const rec = extractExportDeclaration(node, sourceFile, filePath);
      if (rec) results.push(rec);
      return;
    }

    if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      const isTypeOnly = Boolean(node.isTypeOnly);
      const pos = getLineAndColumn(sourceFile, node);
      results.push({
        specifier: node.moduleReference.expression.text,
        line: pos.line,
        column: pos.column,
        file: filePath,
        symbols: [{ name: '*', local: node.name.text, isTypeOnly }],
        isTypeOnly,
        isDynamic: false,
        isRequire: true,
        isExportStar: false,
        isDefault: false,
        kind: 'require',
      });
      return;
    }

    if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const arg = node.arguments[0];
      if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const pos = getLineAndColumn(sourceFile, node);
          results.push({
            specifier: arg.text,
            line: pos.line,
            column: pos.column,
            file: filePath,
            symbols: [],
            isTypeOnly: false,
            isDynamic: true,
            isRequire: false,
            isExportStar: false,
            isDefault: false,
            kind: 'dynamic',
          });
        } else if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'require' &&
          node.arguments.length === 1
        ) {
          const pos = getLineAndColumn(sourceFile, node);
          results.push({
            specifier: arg.text,
            line: pos.line,
            column: pos.column,
            file: filePath,
            symbols: [],
            isTypeOnly: false,
            isDynamic: false,
            isRequire: true,
            isExportStar: false,
            isDefault: false,
            kind: 'require',
          });
        }
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      const pos = getLineAndColumn(sourceFile, node);
      const symbols: ImportedSymbol[] = node.qualifier
        ? [
            {
              name: getRootEntityName(node.qualifier),
              local: getRootEntityName(node.qualifier),
              isTypeOnly: true,
            },
          ]
        : [];
      results.push({
        specifier: node.argument.literal.text,
        line: pos.line,
        column: pos.column,
        file: filePath,
        symbols,
        isTypeOnly: true,
        isDynamic: false,
        isRequire: false,
        isExportStar: false,
        isDefault: false,
        kind: 'import',
      });
    }

    ts.forEachChild(node, visit);
  }

  ts.forEachChild(sourceFile, visit);
  return results;
}

/**
 * Synchronous AST import extractor for a file on disk.
 * Returns `[]` on ENOENT or parse errors (logging a warning for parse errors).
 */
export function extractAstImports(
  filePath: string,
  log?: LogHandler,
): AstImportRecord[] {
  return getOrExtractSync('ast-imports', filePath, () => {
    try {
      const code = fs.readFileSync(filePath, 'utf-8');
      return extractAstImportsFromCode(code, filePath, log) ?? [];
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        return [];
      }
      const message = err instanceof Error ? err.message : String(err);
      emitLog(log, 'warn', `[System] [NITS Parser] Warning: Failed to parse imports in "${filePath}".`);
      emitLog(log, 'debug', `  Detail: ${message}`);
      return [];
    }
  });
}

export interface NonLiteralDynamicImport {
  line: number;
  expression: string;
}

/**
 * Extracts dynamic `import(...)` calls whose argument is not a static string literal
 * (e.g. `import(varName)` or ``import(`@modules/${name}`)``).
 */
export function extractNonLiteralDynamicImports(filePath: string): NonLiteralDynamicImport[] {
  let code: string;
  try {
    code = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return [];
  }

  const sourceFile = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    false,
    getScriptKind(filePath),
  );
  const results: NonLiteralDynamicImport[] = [];

  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      const arg = node.arguments[0];
      if (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) {
        results.push({
          line: getLine(sourceFile, node),
          expression: arg.getText(sourceFile),
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return results;
}

/**
 * Asynchronous AST import extractor for a file on disk.
 * Returns `[]` on ENOENT or parse errors (logging a warning for parse errors).
 */
export async function extractAstImportsAsync(
  filePath: string,
  log?: LogHandler,
): Promise<AstImportRecord[]> {
  return getOrExtractAsync('ast-imports', filePath, async () => {
    try {
      const code = await fs.promises.readFile(filePath, 'utf-8');
      return extractAstImportsFromCode(code, filePath, log) ?? [];
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        return [];
      }
      const message = err instanceof Error ? err.message : String(err);
      emitLog(log, 'warn', `[System] [NITS Parser] Warning: Failed to parse imports in "${filePath}".`);
      emitLog(log, 'debug', `  Detail: ${message}`);
      return [];
    }
  });
}
