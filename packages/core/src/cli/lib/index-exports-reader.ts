import * as fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import { getOrExtractSync } from '../../cache/extraction-cache.js';

export interface IndexExportSymbol {
  /** Exported symbol name (e.g. `'UsersService'`, `'UserDto'`, `'default'`). */
  name: string;
  /** Whether this export is purely a TypeScript type/interface/type-only re-export. */
  isTypeOnly: boolean;
  /** Resolved source file path where this symbol originates (DOM-108). */
  sourceFile?: string;
}

export interface FacadeSymbolProvenance {
  symbol: string;
  isTypeOnly: boolean;
  sourceFile: string;
  owningModule?: string;
}

export interface IndexExportsResult {
  /** Deduplicated exported symbols. */
  symbols: IndexExportSymbol[];
  /** All exported names (including `'default'` if present). */
  names: string[];
  /** Exported names excluding `'default'`. */
  namedExports: string[];
  /** Subset of `names` that are type-only exports. */
  typeOnlyNames: string[];
  /** True if `default` is exported. */
  hasDefault: boolean;
  /** `export * from '...'` specifiers that could not be statically resolved on disk. */
  unresolvedStarReexports: string[];
}

const RESOLVE_EXTENSIONS = ['.ts', '.mts', '.tsx', '.js', '.mjs', '.cjs'] as const;
const JS_TO_TS_MAP: Record<string, readonly string[]> = {
  '.js': ['.ts', '.tsx', '.js'],
  '.mjs': ['.mts', '.mjs'],
  '.cjs': ['.cts', '.cjs'],
  '.jsx': ['.tsx', '.jsx'],
};

function resolveRelativeModuleFile(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;

  const baseDir = path.dirname(fromFile);
  const rawTarget = path.resolve(baseDir, specifier);
  const ext = path.extname(rawTarget);

  if (ext && JS_TO_TS_MAP[ext]) {
    const stem = rawTarget.slice(0, -ext.length);
    for (const candidateExt of JS_TO_TS_MAP[ext]) {
      const candidate = stem + candidateExt;
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
  }

  if (fs.existsSync(rawTarget) && fs.statSync(rawTarget).isFile()) {
    return rawTarget;
  }

  for (const candidateExt of RESOLVE_EXTENSIONS) {
    const candidate = rawTarget + candidateExt;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  for (const candidateExt of RESOLVE_EXTENSIONS) {
    const candidate = path.join(rawTarget, `index${candidateExt}`);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  return null;
}

function getScriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function hasDefaultModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword));
}

function collectBindingNames(binding: ts.BindingName, out: string[]): void {
  if (ts.isIdentifier(binding)) {
    out.push(binding.text);
    return;
  }
  if (ts.isObjectBindingPattern(binding)) {
    for (const el of binding.elements) {
      collectBindingNames(el.name, out);
    }
    return;
  }
  if (ts.isArrayBindingPattern(binding)) {
    for (const el of binding.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingNames(el.name, out);
      }
    }
  }
}

interface SymbolInfo {
  isTypeOnly: boolean;
  sourceFile: string;
}

function addSymbol(
  map: Map<string, SymbolInfo>,
  name: string,
  isTypeOnly: boolean,
  sourceFile: string,
): void {
  const existing = map.get(name);
  if (existing === undefined) {
    map.set(name, { isTypeOnly, sourceFile });
  } else if (!isTypeOnly) {
    // If exported as a runtime value anywhere, it is not purely type-only.
    map.set(name, { isTypeOnly: false, sourceFile: existing.sourceFile });
  }
}

function collectExportsFromSource(
  code: string,
  filePath: string,
  symbolMap: Map<string, SymbolInfo>,
  unresolvedStarReexports: string[],
  visited: Set<string>,
  followStarReexports: boolean,
): void {
  const sourceFile = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    false,
    getScriptKind(filePath),
  );
  const absCurrentFile = path.resolve(filePath);

  for (const stmt of sourceFile.statements) {
    if (ts.isExportAssignment(stmt)) {
      addSymbol(symbolMap, 'default', false, absCurrentFile);
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      const declIsTypeOnly = Boolean(stmt.isTypeOnly);
      const spec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : undefined;
      const resolvedTarget =
        spec && followStarReexports ? resolveRelativeModuleFile(filePath, spec) : null;

      if (!stmt.exportClause) {
        // `export * from '...'`
        if (spec) {
          if (resolvedTarget && !visited.has(resolvedTarget)) {
            visited.add(resolvedTarget);
            try {
              const targetCode = fs.readFileSync(resolvedTarget, 'utf-8');
              const nestedMap = new Map<string, SymbolInfo>();
              collectExportsFromSource(
                targetCode,
                resolvedTarget,
                nestedMap,
                unresolvedStarReexports,
                visited,
                followStarReexports,
              );
              for (const [name, info] of nestedMap) {
                if (name === 'default') continue; // `export *` never re-exports `default`
                addSymbol(symbolMap, name, declIsTypeOnly || info.isTypeOnly, info.sourceFile);
              }
            } catch {
              unresolvedStarReexports.push(spec);
            }
          } else if (!resolvedTarget) {
            unresolvedStarReexports.push(spec);
          }
        }
        continue;
      }

      if (ts.isNamespaceExport(stmt.exportClause)) {
        addSymbol(
          symbolMap,
          stmt.exportClause.name.text,
          declIsTypeOnly,
          resolvedTarget ?? absCurrentFile,
        );
        continue;
      }

      if (ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          addSymbol(
            symbolMap,
            el.name.text,
            declIsTypeOnly || Boolean(el.isTypeOnly),
            resolvedTarget ?? absCurrentFile,
          );
        }
        continue;
      }
    }

    if (!hasExportModifier(stmt)) continue;

    if (hasDefaultModifier(stmt)) {
      addSymbol(symbolMap, 'default', false, absCurrentFile);
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        const names: string[] = [];
        collectBindingNames(decl.name, names);
        for (const n of names) {
          addSymbol(symbolMap, n, false, absCurrentFile);
        }
      }
    } else if (
      ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)
    ) {
      if (stmt.name) {
        addSymbol(symbolMap, stmt.name.text, false, absCurrentFile);
      }
    } else if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      addSymbol(symbolMap, stmt.name.text, true, absCurrentFile);
    } else if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
      addSymbol(symbolMap, stmt.name.text, false, absCurrentFile);
    }
  }
}

function buildResult(
  symbolMap: Map<string, SymbolInfo>,
  unresolvedStarReexports: string[],
): IndexExportsResult {
  const symbols: IndexExportSymbol[] = [];
  const names: string[] = [];
  const namedExports: string[] = [];
  const typeOnlyNames: string[] = [];
  let hasDefault = false;

  for (const [name, info] of symbolMap) {
    symbols.push({ name, isTypeOnly: info.isTypeOnly, sourceFile: info.sourceFile });
    names.push(name);
    if (name === 'default') {
      hasDefault = true;
    } else {
      namedExports.push(name);
    }
    if (info.isTypeOnly) {
      typeOnlyNames.push(name);
    }
  }

  return {
    symbols,
    names,
    namedExports,
    typeOnlyNames,
    hasDefault,
    unresolvedStarReexports,
  };
}

/**
 * Statically reads the exports of a source string without executing the module.
 * Relative `export *` re-exports are not followed unless `filePath` exists on disk.
 */
export function readIndexExportsFromCode(
  code: string,
  filePath = 'index.ts',
  options?: { followStarReexports?: boolean },
): IndexExportsResult {
  const symbolMap = new Map<string, SymbolInfo>();
  const unresolvedStarReexports: string[] = [];
  const visited = new Set<string>([path.resolve(filePath)]);

  collectExportsFromSource(
    code,
    filePath,
    symbolMap,
    unresolvedStarReexports,
    visited,
    options?.followStarReexports ?? false,
  );

  return buildResult(symbolMap, unresolvedStarReexports);
}

/**
 * Statically reads the real exports of an `index` file (including type-only exports)
 * without executing the module. Follows relative `export * from '...'` chains on disk.
 * Uses the shared file extraction cache keyed by `(mtimeMs, size)`.
 * Returns an empty result if the file does not exist or cannot be read.
 */
export function readIndexExports(indexPath: string): IndexExportsResult {
  const absPath = path.resolve(indexPath);
  return getOrExtractSync('index-exports', absPath, () => {
    const symbolMap = new Map<string, SymbolInfo>();
    const unresolvedStarReexports: string[] = [];
    const visited = new Set<string>([absPath]);

    try {
      const code = fs.readFileSync(absPath, 'utf-8');
      collectExportsFromSource(
        code,
        absPath,
        symbolMap,
        unresolvedStarReexports,
        visited,
        true,
      );
    } catch {
      // Missing or unreadable index file yields empty exports without throwing.
    }

    return buildResult(symbolMap, unresolvedStarReexports);
  });
}

/**
 * Resolves the provenance (`sourceFile` and `owningModule`) of each symbol
 * published by a domain facade `index` file (DOM-108).
 */
export function resolveDomainFacadeProvenance(
  domainIndexPath: string,
  domainModules: ReadonlyArray<{ name: string; dirPath: string }>,
): Map<string, FacadeSymbolProvenance> {
  const exportsResult = readIndexExports(domainIndexPath);
  const provenance = new Map<string, FacadeSymbolProvenance>();
  const sortedModules = [...domainModules]
    .map((m) => ({ name: m.name, normDir: path.resolve(m.dirPath).replace(/\\/g, '/') }))
    .sort((a, b) => b.normDir.length - a.normDir.length);

  for (const sym of exportsResult.symbols) {
    if (sym.name === 'default') continue;
    const sourceFile = sym.sourceFile ?? path.resolve(domainIndexPath);
    const normSource = path.resolve(sourceFile).replace(/\\/g, '/');
    const owner = sortedModules.find(
      (m) => normSource === m.normDir || normSource.startsWith(`${m.normDir}/`),
    );

    provenance.set(sym.name, {
      symbol: sym.name,
      isTypeOnly: sym.isTypeOnly,
      sourceFile,
      owningModule: owner?.name,
    });
  }

  return provenance;
}
