import fs from 'node:fs';
import path from 'node:path';
import fg from 'fast-glob';
import ts from 'typescript';
import type { ModuleGraph } from './graph-builder.js';
import { extractAstImports, extractRelativeCrossModuleImports } from './import-scanner.js';
import {
  buildClassifierIndexFromGraph,
  classifyImportTarget,
  isCrossDomainImport,
  describeDomainBoundaryViolation,
  findConfigAliasDomainBypass,
} from '../../core/utils/import-classifier.js';
import { buildModuleKey } from '../../core/registry.js';
import { normalizePath } from '../../core/utils/paths.js';
import type { AliasScanResult } from '../../bootstrap/alias-scan.js';
import { ALIAS_CHANNEL_PREFIXES } from '../../aliases/virtual-hooks.js';
import { getCheckSeverity, VIOLATION_TO_SEVERITY_CODE } from '../../core/severity-table.js';
import { createDiagnostic, type Diagnostic } from '../../core/diagnostic.js';
import { readIndexExports } from './index-exports-reader.js';

export const ViolationType = {
  PRIVATE_IMPORT: 'private-import',
  UNDECLARED_IMPORT: 'undeclared-import',
  UNUSED_IMPORT: 'unused-import',
  CIRCULAR_DEPENDENCY: 'circular-dependency',
  RELATIVE_BOUNDARY_VIOLATION: 'relative-boundary-violation',
  DOMAIN_BOUNDARY_VIOLATION: 'domain-boundary-violation',
  SUBMODULE_DIRECT_SIBLING: 'submodule-direct-sibling',
  SUBMODULE_DOMAIN_BYPASS: 'submodule-domain-bypass',
  MODULE_SPACE_CONFLICT: 'module-space-conflict',
  MODULE_IN_SHARED: 'module-in-shared',
  SHARED_IN_IMPORTS: 'shared-in-imports',
  SHARED_CONTAINS_IDENTIFIER: 'shared-contains-identifier',
  UNDECLARED_SHARED: 'undeclared-shared',
  UNUSED_SHARED: 'unused-shared',
  SHARED_SCOPE_VIOLATION: 'shared-scope-violation',
  SHARED_MISSING_INDEX: 'shared-missing-index',
  SHARED_IMPORTS_BUSINESS: 'shared-imports-business',
  SHARED_NON_LITERAL_DYNAMIC_IMPORT: 'shared-non-literal-dynamic-import',
  FAN_OUT_HIGH: 'fan-out-high',
  FAN_IN_HIGH: 'fan-in-high',
  MODULE_DEPTH_EXCEEDED: 'module-depth-exceeded',
  MODULE_TOO_LARGE: 'module-too-large',
  TOO_MANY_SUBMODULES: 'too-many-submodules',
  TOO_MANY_EXPORTS: 'too-many-exports',
  UNUSED_EXPORT: 'unused-export',
  UNDECLARED_EXPORT: 'undeclared-export',
  EXPORT_MISMATCH: 'export-mismatch',
  FACADE_EXPORT_MISMATCH: 'facade-export-mismatch',
  EMPTY_MODULE: 'empty-module',
  MODULE_NON_LITERAL_OPTIONS: 'module-non-literal-options',
  EXPORT_DEFAULT_FORBIDDEN: 'export-default-forbidden',
  INDEX_BUSINESS_LOGIC: 'index-business-logic',
  CROSS_MODULE_REEXPORT: 'cross-module-reexport',
  GLOBAL_SHARED_REEXPORT: 'global-shared-reexport',
  EXPORT_STAR_FORBIDDEN: 'export-star-forbidden',
  DOMAIN_SHARED_REEXPORT: 'domain-shared-reexport',
  // Fase 3 / 7.1
  UNDECLARED_ALIAS: 'undeclared-alias',
  ALIAS_CYCLE: 'alias-cycle',
  ALIAS_SCAN_ERROR: 'alias-scan-error',
  // Fase 7 — Config alias validations
  ALIAS_INTO_MODULE: 'alias-into-module',
  CONFLICTING_ALIAS_NAME: 'conflicting-alias-name',
  ALIAS_NPM_COLLISION: 'alias-npm-collision',
  SUBMODULE_STALE_IDENTITY: 'submodule-stale-identity',
} as const;

export type ViolationType = typeof ViolationType[keyof typeof ViolationType];

/** REGLA-45 / Fase 6 — always forces exit 1 in `kerith check`. */
export interface RelativeBoundaryViolation {
  type: typeof ViolationType.RELATIVE_BOUNDARY_VIOLATION;
  severity: 'error' | 'warn';
  module: string;
  domain?: string;
  file: string;
  line?: number;
  column?: number;
  import: string;
  hint: string;
  diagnostic?: Diagnostic;
}

export interface StandardViolation {
  type: Exclude<
    ViolationType,
    typeof ViolationType.RELATIVE_BOUNDARY_VIOLATION
  >;
  severity: 'error' | 'warn';
  module: string;
  domain?: string;
  message: string;
  suggestion: string;
  location?: { file: string; line: number; column?: number };
  cycle?: string[];
  diagnostic?: Diagnostic;
}

export type Violation = RelativeBoundaryViolation | StandardViolation;

/** Converts any `kerith check` violation into the unified `Diagnostic` shape. */
export function violationToDiagnostic(v: Violation): Diagnostic {
  if (v.diagnostic) return v.diagnostic;
  const code = VIOLATION_TO_SEVERITY_CODE[v.type];
  if (v.type === ViolationType.RELATIVE_BOUNDARY_VIOLATION) {
    return createDiagnostic({
      code,
      severity: v.severity,
      message: `Relative import "${v.import}" escapes the boundary of module "${v.module}".`,
      file: v.file,
      line: v.line,
      column: v.column,
      specifier: v.import,
      hint: v.hint,
    });
  }
  return createDiagnostic({
    code,
    severity: v.severity,
    message: v.message,
    file: v.location?.file,
    line: v.location?.line,
    column: v.location?.column,
    hint: v.suggestion,
  });
}

const BOUNDARY_HINT =
  'Use the alias @modules/<module> to import from another module.';

/** Lists source files under a module directory (excludes tests and declaration files). */
export function getModuleFiles(moduleDirPath: string): string[] {
  if (!fs.existsSync(moduleDirPath)) {
    return [];
  }
  try {
    return fg.sync('**/*.{ts,js,mts,mjs}', {
      cwd: moduleDirPath,
      absolute: true,
      onlyFiles: true,
      ignore: ['**/*.test.*', '**/*.spec.*', '**/*.d.ts', '**/_shared/**', '**/shared/**'],
    });
  } catch {
    return [];
  }
}

/**
 * @deprecated Use isHardViolation(v) instead.
 */
export function isErrorViolation(violation: Violation): boolean {
  return isHardViolation(violation);
}

export function isHardViolation(violation: Violation): boolean {
  return violation.severity === 'error';
}

/**
 * Scans every file in each module for relative imports that escape the module boundary.
 */
export function detectRelativeBoundaryViolations(
  graph: ModuleGraph,
  cwd: string = process.cwd(),
): RelativeBoundaryViolation[] {
  const violations: RelativeBoundaryViolation[] = [];

  for (const moduleNode of graph.modules) {
    const submodulesRoot = normalizePath(path.join(moduleNode.dirPath, 'submodules'));
    const files = getModuleFiles(moduleNode.dirPath).filter((file) => {
      const norm = normalizePath(file);
      return norm !== submodulesRoot && !norm.startsWith(`${submodulesRoot}/`);
    });

    for (const file of files) {
      const crossModuleImports = extractRelativeCrossModuleImports(
        file,
        moduleNode.dirPath,
      );

      for (const { specifier, line } of crossModuleImports) {
        violations.push({
          type: ViolationType.RELATIVE_BOUNDARY_VIOLATION,
          severity: getCheckSeverity(ViolationType.RELATIVE_BOUNDARY_VIOLATION),
          module: moduleNode.name,
          domain: moduleNode.domain,
          file: path.relative(cwd, file).replace(/\\/g, '/'),
          line,
          import: specifier,
          hint: BOUNDARY_HINT,
        });
      }
    }
  }

  for (const subNode of graph.submodules || []) {
    const parentNode = graph.modules.find(
      (m) => m.name === subNode.parentModule && m.domain === subNode.domain,
    );
    const boundaryDir = parentNode?.dirPath ?? subNode.dirPath;
    const files = getModuleFiles(subNode.dirPath);

    for (const file of files) {
      const crossModuleImports = extractRelativeCrossModuleImports(
        file,
        boundaryDir,
        undefined,
        parentNode ? { forbiddenRootIndexDir: parentNode.dirPath } : undefined,
      );

      for (const { specifier, line } of crossModuleImports) {
        violations.push({
          type: ViolationType.RELATIVE_BOUNDARY_VIOLATION,
          severity: getCheckSeverity(ViolationType.RELATIVE_BOUNDARY_VIOLATION),
          module: subNode.name,
          domain: subNode.domain,
          file: path.relative(cwd, file).replace(/\\/g, '/'),
          line,
          import: specifier,
          hint: BOUNDARY_HINT,
        });
      }
    }
  }

  return violations;
}

/** True for `@config/x`, `@client/x`, etc. (including deeper channel subpaths). */
export function isAliasChannelSpecifier(specifier: string): boolean {
  if (!specifier.startsWith('@')) return false;
  return ALIAS_CHANNEL_PREFIXES.has(specifier.slice(1).split('/')[0]);
}

function isSameOrWithinDir(candidatePath: string, dirPath: string): boolean {
  const normCandidate = normalizePath(path.resolve(candidatePath));
  const normDir = normalizePath(path.resolve(dirPath));
  return normCandidate === normDir || normCandidate.startsWith(`${normDir}/`);
}

function isAllowedUnitIndex(candidatePath: string, indexPath: string): boolean {
  const normCandidate = normalizePath(path.resolve(candidatePath)).replace(/\.(?:ts|tsx|js|jsx|mts|mjs|cjs)$/, '');
  const normIndex = normalizePath(path.resolve(indexPath)).replace(/\.(?:ts|tsx|js|jsx|mts|mjs|cjs)$/, '');
  return normCandidate === normIndex;
}

function resolveSpecifierToPhysicalPath(
  specifier: string,
  graph: ModuleGraph,
  cwd: string,
  resolvedConfigAliases: Map<string, string>,
  importerDomain?: string,
): string | null {
  // 1. Configured aliases (exact or prefix/wildcard)
  let bestAliasMatch: { key: string; target: string } | null = null;
  for (const [aliasKey, absTarget] of resolvedConfigAliases.entries()) {
    const base = aliasKey.endsWith('/*') ? aliasKey.slice(0, -2) : aliasKey;
    const cleanTarget = absTarget.replace(/[/\\]\*$/, '');
    if (specifier === base || specifier.startsWith(`${base}/`)) {
      if (!bestAliasMatch || base.length > bestAliasMatch.key.length) {
        bestAliasMatch = { key: base, target: cleanTarget };
      }
    }
  }
  if (bestAliasMatch) {
    const sub = specifier === bestAliasMatch.key ? '' : specifier.slice(bestAliasMatch.key.length + 1);
    return sub ? path.resolve(bestAliasMatch.target, sub) : path.resolve(bestAliasMatch.target);
  }

  // 2. @modules/<name>/<subpath>
  if (specifier.startsWith('@modules/')) {
    const rest = specifier.slice('@modules/'.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx !== -1) {
      const modName = rest.slice(0, slashIdx);
      const subPath = rest.slice(slashIdx + 1);
      const targetMod =
        graph.modules.find((m) => m.name === modName && m.domain === importerDomain) ??
        graph.modules.find((m) => m.name === modName && m.domain === undefined) ??
        graph.modules.find((m) => m.name === modName);
      if (targetMod) {
        return path.resolve(targetMod.dirPath, subPath);
      }
    }
  }

  // 3. @<domain>/<subpath> (excluding @<domain>/shared handled by shared-checker)
  if (specifier.startsWith('@')) {
    const slashIdx = specifier.indexOf('/');
    if (slashIdx > 1) {
      const domainName = specifier.slice(1, slashIdx);
      const subPath = specifier.slice(slashIdx + 1);
      const targetDomain = (graph.domains ?? []).find((d) => d.name === domainName);
      if (targetDomain && subPath !== 'shared' && !subPath.startsWith('shared/')) {
        return path.resolve(targetDomain.dirPath, subPath);
      }
    }
  }

  // 4. @shared/<subpath>
  if (specifier.startsWith('@shared/')) {
    const subPath = specifier.slice('@shared/'.length);
    const srcShared = path.resolve(cwd, 'src', 'shared');
    const rootShared = path.resolve(cwd, 'shared');
    const baseShared = fs.existsSync(srcShared) ? srcShared : rootShared;
    return path.resolve(baseShared, subPath);
  }

  return null;
}

function checkPhysicalPrivateImport(
  specifier: string,
  importerDirPath: string,
  importerDomain: string | undefined,
  graph: ModuleGraph,
  cwd: string,
  resolvedConfigAliases: Map<string, string>,
): { isPrivate: boolean; suggestion: string } | null {
  const resolved = resolveSpecifierToPhysicalPath(
    specifier,
    graph,
    cwd,
    resolvedConfigAliases,
    importerDomain,
  );
  if (!resolved) return null;

  // Allow imports inside the importer's own directory
  if (isSameOrWithinDir(resolved, importerDirPath)) {
    return { isPrivate: false, suggestion: '' };
  }

  // Check against other modules
  for (const mod of graph.modules) {
    if (isSameOrWithinDir(resolved, mod.dirPath)) {
      if (
        isAllowedUnitIndex(resolved, mod.indexPath) ||
        normalizePath(path.resolve(resolved)) === normalizePath(path.resolve(mod.dirPath))
      ) {
        return { isPrivate: false, suggestion: '' };
      }
      const suggestion =
        mod.domain && mod.domain !== importerDomain
          ? `@${mod.domain}`
          : `@modules/${mod.name}`;
      return { isPrivate: true, suggestion };
    }
  }

  // Check against domains (excluding their modules/submodules already checked above)
  for (const dom of graph.domains ?? []) {
    if (isSameOrWithinDir(resolved, dom.dirPath)) {
      const sharedDir = path.join(dom.dirPath, '_shared');
      if (isSameOrWithinDir(resolved, sharedDir)) {
        const sharedIndex = path.join(sharedDir, 'index.ts');
        if (isAllowedUnitIndex(resolved, sharedIndex)) {
          return { isPrivate: false, suggestion: '' };
        }
        return { isPrivate: true, suggestion: `@${dom.name}/shared` };
      }
      if (isAllowedUnitIndex(resolved, dom.indexPath)) {
        return { isPrivate: false, suggestion: '' };
      }
      return { isPrivate: true, suggestion: `@${dom.name}` };
    }
  }

  // Check against global shared
  const srcShared = path.resolve(cwd, 'src', 'shared');
  const rootShared = path.resolve(cwd, 'shared');
  for (const sharedDir of [srcShared, rootShared]) {
    if (fs.existsSync(sharedDir) && isSameOrWithinDir(resolved, sharedDir)) {
      if (isAllowedUnitIndex(resolved, path.join(sharedDir, 'index.ts'))) {
        return { isPrivate: false, suggestion: '' };
      }
      return { isPrivate: true, suggestion: '@shared' };
    }
  }

  return null;
}

/**
 * Heuristic to detect private imports and extract target module names.
 * Covers: @modules/name, @domain/module, @domain patterns.
 */
function analyzeImport(specifier: string): { isPrivate: boolean; suggestion: string; target: string } {
  const parts = specifier.split('/');
  const isModules = specifier.startsWith('@modules/');
  const isAtAlias = specifier.startsWith('@');

  if (isModules) {
    if (parts.length > 2) {
      return { isPrivate: true, suggestion: `${parts[0]}/${parts[1]}`, target: parts[1] };
    }
    return { isPrivate: false, suggestion: '', target: parts[1] };
  }

  if (isAtAlias) {
    if (parts.length > 2) {
      return { isPrivate: true, suggestion: `${parts[0]}/${parts[1]}`, target: parts[1] };
    }
    const target = (parts[1] || parts[0]).replace(/^@/, '');
    return { isPrivate: false, suggestion: '', target };
  }

  return { isPrivate: false, suggestion: '', target: '' };
}

export function detectIndexHygieneViolations(
  graph: ModuleGraph,
  cwd: string = process.cwd(),
): StandardViolation[] {
  const violations: StandardViolation[] = [];

  const indexNodes: Array<{
    name: string;
    domain?: string;
    dirPath: string;
    indexPath: string;
    declaredExports?: string[];
    kind: 'module' | 'submodule' | 'domain' | 'shared';
  }> = [
    ...graph.modules.map(node => ({ ...node, kind: 'module' as const })),
    ...graph.submodules.map(node => ({ ...node, kind: 'submodule' as const })),
    ...graph.domains.map(domain => ({
      name: domain.name,
      domain: domain.name,
      dirPath: domain.dirPath,
      indexPath: domain.indexPath,
      declaredExports: domain.declaredExports,
      kind: 'domain' as const,
    })),
  ];

  const sharedIndexPaths = fg.sync([
    '**/shared/index.{ts,tsx,js,mjs,mts,jsx}',
    '**/_shared/index.{ts,tsx,js,mjs,mts,jsx}',
  ], { cwd, absolute: true, onlyFiles: true, ignore: ['**/node_modules/**'] });

  for (const sharedIndexPath of sharedIndexPaths) {
    if (!indexNodes.some(node => path.resolve(node.indexPath) === path.resolve(sharedIndexPath))) {
      indexNodes.push({
        name: 'shared',
        dirPath: path.dirname(sharedIndexPath),
        indexPath: sharedIndexPath,
        kind: 'shared' as const,
      });
    }
  }

  for (const node of indexNodes) {
    if (!node.indexPath || !fs.existsSync(node.indexPath)) continue;

    const code = fs.readFileSync(node.indexPath, 'utf-8');
    const sourceFile = ts.createSourceFile(
      node.indexPath,
      code,
      ts.ScriptTarget.Latest,
      true,
      node.indexPath.endsWith('.js') || node.indexPath.endsWith('.mjs')
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS,
    );
    const relativeFile = path.relative(cwd, node.indexPath).replace(/\\/g, '/');

    if (node.kind === 'module' || node.kind === 'domain') {
      const expectedCallee = node.kind === 'domain' ? 'Domain' : 'Module';
      const contractCall = sourceFile.statements.find(stmt =>
        ts.isExpressionStatement(stmt) &&
        ts.isCallExpression(stmt.expression) &&
        ts.isIdentifier(stmt.expression.expression) &&
        stmt.expression.expression.text === expectedCallee
      );
      let canValidateExports = Boolean(contractCall);
      const contractLine = contractCall
        ? sourceFile.getLineAndCharacterOfPosition(contractCall.getStart(sourceFile)).line + 1
        : 1;
      if (
        contractCall &&
        ts.isExpressionStatement(contractCall) &&
        ts.isCallExpression(contractCall.expression)
      ) {
        const options = contractCall.expression.arguments[1];
        if (options && !ts.isObjectLiteralExpression(options)) {
          canValidateExports = false;
        } else if (options && ts.isObjectLiteralExpression(options)) {
          const exportsOption = options.properties.find(prop =>
            ts.isPropertyAssignment(prop) &&
            ((ts.isIdentifier(prop.name) && prop.name.text === 'exports') ||
              (ts.isStringLiteral(prop.name) && prop.name.text === 'exports'))
          );
          if (exportsOption && ts.isPropertyAssignment(exportsOption)) {
            canValidateExports =
              ts.isArrayLiteralExpression(exportsOption.initializer) &&
              exportsOption.initializer.elements.every(element =>
                ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element)
              );
          }
        }
      }

      if (canValidateExports) {
        const declaredExports = node.declaredExports ?? [];
        const actualExports = readIndexExports(node.indexPath).namedExports;

        for (const symbol of actualExports) {
          if (declaredExports.includes(symbol)) continue;
          violations.push({
            type: ViolationType.UNDECLARED_EXPORT,
            severity: getCheckSeverity(ViolationType.UNDECLARED_EXPORT),
            module: node.name,
            domain: node.domain,
            message: `${expectedCallee} "${node.name}" exports "${symbol}" but it is not declared in exports[].`,
            suggestion: `Add "${symbol}" to exports[] of ${expectedCallee}("${node.name}") or remove the export.`,
            location: { file: relativeFile, line: contractLine },
          });
        }

        if (node.kind === 'module') {
          for (const symbol of declaredExports) {
            if (actualExports.includes(symbol)) continue;
            violations.push({
              type: ViolationType.EXPORT_MISMATCH,
              severity: getCheckSeverity(ViolationType.EXPORT_MISMATCH),
              module: node.name,
              domain: node.domain,
              message: `Module "${node.name}" declares "${symbol}" in exports[] but does not export it from its index.`,
              suggestion: `Re-export "${symbol}" from the module index or remove it from exports[].`,
              location: { file: relativeFile, line: contractLine },
            });
          }
        }

        const parentDir = path.resolve(node.dirPath);
        for (const stmt of sourceFile.statements) {
          if (
            !ts.isExportDeclaration(stmt) ||
            !stmt.moduleSpecifier ||
            !ts.isStringLiteral(stmt.moduleSpecifier) ||
            !stmt.exportClause ||
            !ts.isNamedExports(stmt.exportClause)
          ) {
            continue;
          }

          const targetPath = path.resolve(path.dirname(node.indexPath), stmt.moduleSpecifier.text);
          const parentRelativePath = path.relative(parentDir, targetPath);
          const isInsideParent = parentRelativePath !== '' &&
            !parentRelativePath.startsWith('..') &&
            !path.isAbsolute(parentRelativePath);
          if (!isInsideParent) continue;

          const submodule = graph.submodules.find(candidate => {
            if (candidate.parentModule !== node.name || candidate.domain !== node.domain) return false;
            const relativePath = path.relative(path.resolve(candidate.dirPath), targetPath);
            return relativePath === '' ||
              (!relativePath.startsWith('..') && !path.isAbsolute(relativePath));
          });
          if (!submodule) continue;

          const domain = node.domain
            ? graph.domains.find(candidate => candidate.name === node.domain)
            : undefined;
          if (!domain) continue;

          if (!fs.existsSync(domain.indexPath)) continue;
          const domainSource = ts.createSourceFile(
            domain.indexPath,
            fs.readFileSync(domain.indexPath, 'utf-8'),
            ts.ScriptTarget.Latest,
            true,
            domain.indexPath.endsWith('.js') || domain.indexPath.endsWith('.mjs')
              ? ts.ScriptKind.JS
              : ts.ScriptKind.TS,
          );
          const domainCall = domainSource.statements.find(stmt =>
            ts.isExpressionStatement(stmt) &&
            ts.isCallExpression(stmt.expression) &&
            ts.isIdentifier(stmt.expression.expression) &&
            stmt.expression.expression.text === 'Domain'
          );
          if (!domainCall || !ts.isExpressionStatement(domainCall) || !ts.isCallExpression(domainCall.expression)) {
            continue;
          }
          const domainOptions = domainCall.expression.arguments[1];
          if (domainOptions && !ts.isObjectLiteralExpression(domainOptions)) continue;
          if (domainOptions && ts.isObjectLiteralExpression(domainOptions)) {
            const exportsOption = domainOptions.properties.find(prop =>
              'name' in prop &&
              prop.name !== undefined &&
              ((ts.isIdentifier(prop.name) && prop.name.text === 'exports') ||
                (ts.isStringLiteral(prop.name) && prop.name.text === 'exports'))
            );
            if (
              exportsOption &&
              (!ts.isPropertyAssignment(exportsOption) ||
                !ts.isArrayLiteralExpression(exportsOption.initializer) ||
                !exportsOption.initializer.elements.every(element =>
                  ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element)
                ))
            ) {
              continue;
            }
          }

          const domainExports = readIndexExports(domain.indexPath).namedExports;
          const line = sourceFile.getLineAndCharacterOfPosition(stmt.getStart(sourceFile)).line + 1;
          for (const element of stmt.exportClause.elements) {
            const symbol = element.name.text;
            if (!(domain.declaredExports ?? []).includes(symbol)) {
              violations.push({
                type: ViolationType.UNDECLARED_EXPORT,
                severity: getCheckSeverity(ViolationType.UNDECLARED_EXPORT),
                module: node.name,
                domain: node.domain,
                message: `Module "${node.name}" reexports SubModule symbol "${symbol}" but it is not declared in Domain("${node.domain}") exports[].`,
                suggestion: `Add "${symbol}" to exports[] of Domain("${node.domain}") or remove it from the module index.`,
                location: { file: relativeFile, line },
              });
            } else if (!domainExports.includes(symbol)) {
              violations.push({
                type: ViolationType.EXPORT_MISMATCH,
                severity: getCheckSeverity(ViolationType.EXPORT_MISMATCH),
                module: node.name,
                domain: node.domain,
                message: `Domain "${node.domain}" declares SubModule symbol "${symbol}" in exports[] but does not reexport it from its index.`,
                suggestion: `Reexport "${symbol}" from the domain index or remove it from Domain("${node.domain}") exports[].`,
                location: { file: relativeFile, line },
              });
            }
          }
        }
      }
    }

    const push = (
      type: Exclude<ViolationType, typeof ViolationType.RELATIVE_BOUNDARY_VIOLATION>,
      message: string,
      suggestion: string,
      line?: number,
    ) => {
      violations.push({
        type,
        severity: getCheckSeverity(type),
        module: node.name,
        domain: node.domain,
        message,
        suggestion,
        location: line ? { file: relativeFile, line } : undefined,
      });
    };

    for (const stmt of sourceFile.statements) {
      if (ts.isExportAssignment(stmt)) {
        push(
          'export-default-forbidden',
          `The index of module "${node.name}" has an export default.`,
          'Remove the default export and expose the contract through named exports.',
          sourceFile.getLineAndCharacterOfPosition(stmt.getStart(sourceFile)).line + 1,
        );
      }

      if (ts.isExportDeclaration(stmt)) {
        const line = sourceFile.getLineAndCharacterOfPosition(stmt.getStart(sourceFile)).line + 1;

        if (
          (!stmt.exportClause && stmt.moduleSpecifier) ||
          (stmt.exportClause && ts.isNamespaceExport(stmt.exportClause))
        ) {
          push(
            'export-star-forbidden',
            `The index of "${node.name}" contains an export * or export * as namespace.`,
            'Replace export * and export * as ns with explicit named re-exports.',
            line,
          );
        }

        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          const exportsDefault = stmt.exportClause.elements.some(element => element.name.text === 'default');
          if (exportsDefault) {
            push(
              'export-default-forbidden',
              `The index of "${node.name}" reexports a symbol as default.`,
              'Remove the default export and expose only named exports.',
              line,
            );
          }
        }

        if (!stmt.moduleSpecifier) continue;
        if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;

        const specifier = stmt.moduleSpecifier.text;

        if (
          (node.kind === 'module' || node.kind === 'submodule') &&
          (specifier === '@shared' || specifier.startsWith('@shared/'))
        ) {
          push(
            'global-shared-reexport',
            `The index of module "${node.name}" reexports global shared symbols from "${specifier}".`,
            'Do not expose global shared symbols as part of this module contract.',
            line,
          );
        }

        const domainSharedMatch = specifier.match(/^@([^/]+)\/shared(?:\/.*)?$/);
        if (domainSharedMatch && (node.kind === 'module' || node.kind === 'submodule')) {
          push(
            'domain-shared-reexport',
            `The index of module "${node.name}" reexports shared symbols from its domain facade "${specifier}".`,
            'Remove the domain shared symbols from the module contract.',
            line,
          );
        }

        if (node.kind !== 'module' && node.kind !== 'submodule') {
          continue;
        }

        if (specifier.startsWith('@modules/')) {
          push(
            'cross-module-reexport',
            `The index of module "${node.name}" reexports symbols from another module via "${specifier}".`,
            'Do not reexport implementation from another module.',
            line,
          );
        } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
          const resolved = path.resolve(path.dirname(node.indexPath), specifier);
          const insideModule = resolved === path.resolve(node.dirPath) ||
            resolved.startsWith(path.resolve(node.dirPath) + path.sep);
          if (!insideModule) {
            push(
              'cross-module-reexport',
              `The index of module "${node.name}" reexports symbols from outside the module via "${specifier}".`,
              'Do not reexport implementation from another module.',
              line,
            );
          }
        } else if (specifier.startsWith('@') && /^@[^/]+\/[^/]+/.test(specifier)) {
          if (!domainSharedMatch && !specifier.startsWith('@shared')) {
            push(
              'cross-module-reexport',
              `The index of module "${node.name}" reexports symbols from another module via "${specifier}".`,
              'Do not reexport implementation from another module.',
              line,
            );
          }
        }
      }

      if (
        ts.isExpressionStatement(stmt) &&
        ts.isCallExpression(stmt.expression) &&
        ts.isIdentifier(stmt.expression.expression) &&
        (stmt.expression.expression.text === 'Module' || stmt.expression.expression.text === 'Domain')
      ) {
        const calleeName = stmt.expression.expression.text;
        const allowedKeys = calleeName === 'Domain' ? ['exports'] : ['imports', 'exports', 'shared'];
        const options = stmt.expression.arguments[1];
        if (options && ts.isObjectLiteralExpression(options)) {
          for (const prop of options.properties) {
            if (!ts.isPropertyAssignment(prop)) continue;
            const key = ts.isIdentifier(prop.name)
              ? prop.name.text
              : ts.isStringLiteral(prop.name)
                ? prop.name.text
                : null;
            if (!key || !allowedKeys.includes(key)) continue;
            if (!ts.isArrayLiteralExpression(prop.initializer)) {
              push(
                'module-non-literal-options',
                `${calleeName}() option "${key}" must be a literal array of text values.`,
                `Write "${key}: ['value']" without variables, spreads, or expressions.`,
                sourceFile.getLineAndCharacterOfPosition(prop.getStart(sourceFile)).line + 1,
              );
              continue;
            }
            const hasNonLiteral = prop.initializer.elements.some(element =>
              !ts.isStringLiteral(element) && !ts.isNoSubstitutionTemplateLiteral(element),
            );
            if (hasNonLiteral) {
              push(
                'module-non-literal-options',
                `${calleeName}() option "${key}" contains a non-literal entry.`,
                `Use string literals only in "${key}"; do not use variables, spreads, or expressions.`,
                sourceFile.getLineAndCharacterOfPosition(prop.getStart(sourceFile)).line + 1,
              );
            }
          }
        }
      }

      if (
        node.kind !== 'shared' &&
        (
          ts.isVariableStatement(stmt) ||
          ts.isFunctionDeclaration(stmt) ||
          ts.isClassDeclaration(stmt) ||
          ts.isEnumDeclaration(stmt) ||
          ts.isInterfaceDeclaration(stmt) ||
          ts.isTypeAliasDeclaration(stmt)
        )
      ) {
        const line = sourceFile.getLineAndCharacterOfPosition(stmt.getStart(sourceFile)).line + 1;
        push(
          'index-business-logic',
          `The index of module "${node.name}" contains declarations or logic instead of only declaring and reexporting.`,
          'Move implementation to a source file and keep the index limited to Module() and named re-exports.',
          line,
        );
      }

      if (
        node.kind !== 'shared' &&
        ts.isExpressionStatement(stmt) &&
        !(
          ts.isCallExpression(stmt.expression) &&
          ts.isIdentifier(stmt.expression.expression) &&
          (
            (node.kind === 'module' && stmt.expression.expression.text === 'Module') ||
            (node.kind === 'submodule' && stmt.expression.expression.text === 'SubModule') ||
            (node.kind === 'domain' && stmt.expression.expression.text === 'Domain')
          )
        )
      ) {
        const line = sourceFile.getLineAndCharacterOfPosition(stmt.getStart(sourceFile)).line + 1;
        push(
          'index-business-logic',
          `The index of module "${node.name}" contains executable logic.`,
          'Move implementation to a source file and keep the index limited to Module() and named re-exports.',
          line,
        );
      }
    }
  }

  return violations;
}

export function detectConfigAliasViolations(
  graph: ModuleGraph,
  cwd: string = process.cwd(),
  configAliases?: Record<string, string>,
): StandardViolation[] {
  if (!configAliases || Object.keys(configAliases).length === 0) {
    return [];
  }

  const violations: StandardViolation[] = [];
  const domainNames = new Set((graph.domains ?? []).map(d => d.name));

  // Collect installed npm package names from package.json for collision check (AIE-035)
  const npmPackages = new Set<string>();
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        if (pkg?.[section] && typeof pkg[section] === 'object') {
          for (const dep of Object.keys(pkg[section])) {
            npmPackages.add(dep);
          }
        }
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  const isInside = (target: string, dir: string): boolean => {
    const normT = normalizePath(path.resolve(target));
    const normD = normalizePath(path.resolve(dir));
    return normT === normD || normT.startsWith(`${normD}/`);
  };

  for (const [aliasKey, rawTarget] of Object.entries(configAliases)) {
    const cleanKey = aliasKey.replace(/\/\*$/, '');

    // AIE-034: Collides with reserved namespace or existing domain name
    const isReservedNamespace =
      cleanKey === '@modules' ||
      cleanKey === '@shared' ||
      aliasKey.startsWith('@modules/') ||
      aliasKey.startsWith('@shared/') ||
      /^@[a-zA-Z0-9-]+\/shared(?:\/.*)?$/.test(aliasKey);
    const matchingDomain = (graph.domains ?? []).find(
      d => `@${d.name}` === cleanKey || d.name === cleanKey,
    );

    if (isReservedNamespace || matchingDomain) {
      violations.push({
        type: ViolationType.CONFLICTING_ALIAS_NAME,
        severity: getCheckSeverity(ViolationType.CONFLICTING_ALIAS_NAME),
        module: matchingDomain ? matchingDomain.name : cleanKey,
        domain: matchingDomain?.name,
        message: matchingDomain
          ? `Configured alias "${aliasKey}" conflicts with existing domain "${matchingDomain.name}".`
          : `Configured alias "${aliasKey}" collides with a reserved Kerith namespace.`,
        suggestion: `Rename "${aliasKey}" in kerith.config so it does not collide with reserved namespaces or domains.`,
      });
    }

    // AIE-035: Collides with a package installed in node_modules / package.json
    const hasNodeModulesMatch =
      npmPackages.has(cleanKey) ||
      fs.existsSync(path.join(cwd, 'node_modules', cleanKey));
    if (hasNodeModulesMatch) {
      violations.push({
        type: ViolationType.ALIAS_NPM_COLLISION,
        severity: getCheckSeverity(ViolationType.ALIAS_NPM_COLLISION),
        module: cleanKey,
        message: `Configured alias "${aliasKey}" collides with installed npm package "${cleanKey}", risking ambiguous module resolution.`,
        suggestion: `Rename "${aliasKey}" in kerith.config to avoid shadowing "${cleanKey}" in node_modules.`,
      });
    }

    // AIE-033: Points into private files of modules, domains, or shared
    const cleanTarget = rawTarget.replace(/\/\*$/, '');
    const absTarget = normalizePath(path.resolve(cwd, cleanTarget));

    let targetedBoundary: string | null = null;
    for (const sub of graph.submodules ?? []) {
      if (sub.dirPath && isInside(absTarget, sub.dirPath)) {
        targetedBoundary = `submodule "${sub.name}"`;
        break;
      }
    }
    if (!targetedBoundary) {
      for (const mod of graph.modules ?? []) {
        if (mod.dirPath && isInside(absTarget, mod.dirPath)) {
          targetedBoundary = `module "${mod.name}"`;
          break;
        }
      }
    }
    if (!targetedBoundary) {
      for (const dom of graph.domains ?? []) {
        if (!dom.dirPath || !isInside(absTarget, dom.dirPath)) continue;
        const domSharedDir = path.join(dom.dirPath, '_shared');
        if (isInside(absTarget, domSharedDir)) {
          targetedBoundary = `domain shared "@${dom.name}/shared"`;
        } else if (normalizePath(path.resolve(dom.indexPath)) !== absTarget) {
          targetedBoundary = `domain "${dom.name}"`;
        }
        break;
      }
    }
    if (!targetedBoundary) {
      const globalSharedCandidates = [
        path.join(cwd, 'src', 'shared'),
        path.join(cwd, 'shared'),
      ];
      for (const candidate of globalSharedCandidates) {
        if (fs.existsSync(candidate) && isInside(absTarget, candidate)) {
          targetedBoundary = 'global "@shared"';
          break;
        }
      }
    }
    if (!targetedBoundary && domainNames.size > 0) {
      // Check if rawTarget points to a non-existent _shared inside a domain
      for (const dom of graph.domains ?? []) {
        if (dom.dirPath && isInside(absTarget, path.join(dom.dirPath, '_shared'))) {
          targetedBoundary = `domain shared "@${dom.name}/shared"`;
          break;
        }
      }
    }

    if (targetedBoundary) {
      violations.push({
        type: ViolationType.ALIAS_INTO_MODULE,
        severity: getCheckSeverity(ViolationType.ALIAS_INTO_MODULE),
        module: cleanKey,
        message: `Configured alias "${aliasKey}" targets private files inside ${targetedBoundary} ("${rawTarget}").`,
        suggestion: `Remove "${aliasKey}" from kerith.config and import via the public Kerith alias instead.`,
      });
    }
  }

  return violations;
}

export function detectViolations(
  graph: ModuleGraph,
  cwd: string = process.cwd(),
  configAliases?: Record<string, string>,
): Violation[] {
  const violations: Violation[] = [
    ...detectRelativeBoundaryViolations(graph, cwd),
    ...detectIndexHygieneViolations(graph, cwd),
    ...detectConfigAliasViolations(graph, cwd, configAliases),
  ];

  // R445 / R446 / R449: Validate domain facade exports[] against own-domain modules and facade index
  for (const domain of graph.domains ?? []) {
    const facadeExports = domain.declaredExports ?? [];
    if (facadeExports.length === 0) continue;

    const ownDomainModuleExports = new Set<string>();
    for (const mod of graph.modules) {
      if (mod.domain !== domain.name) continue;
      for (const exp of mod.declaredExports ?? []) {
        ownDomainModuleExports.add(exp);
      }
    }

    const actualDomainExports = fs.existsSync(domain.indexPath)
      ? readIndexExports(domain.indexPath).namedExports
      : undefined;

    for (const symbol of facadeExports) {
      if (!ownDomainModuleExports.has(symbol)) {
        violations.push({
          type: ViolationType.FACADE_EXPORT_MISMATCH,
          severity: getCheckSeverity(ViolationType.FACADE_EXPORT_MISMATCH),
          module: domain.name,
          domain: domain.name,
          message: `Domain "${domain.name}" facade declares "${symbol}" in exports[] but no module in "${domain.name}" exports it.`,
          suggestion: `Ensure a module inside "${domain.name}" declares "${symbol}" in exports[] or remove "${symbol}" from Domain("${domain.name}") exports[].`,
        });
      } else if (actualDomainExports && !actualDomainExports.includes(symbol)) {
        violations.push({
          type: ViolationType.FACADE_EXPORT_MISMATCH,
          severity: getCheckSeverity(ViolationType.FACADE_EXPORT_MISMATCH),
          module: domain.name,
          domain: domain.name,
          message: `Domain "${domain.name}" declares "${symbol}" in exports[] but does not export it from its facade index.`,
          suggestion: `Re-export "${symbol}" from Domain("${domain.name}") index.ts or remove it from exports[].`,
        });
      }
    }
  }
  const nodes = graph.modules;
  const subNodes = graph.submodules || [];
  const allNodes = [...nodes, ...subNodes];
  const moduleKeys = new Set(nodes.map(n => buildModuleKey(n.name, n.domain)));

  const classifierIndex = buildClassifierIndexFromGraph(graph);
  const resolvedConfigAliases = new Map<string, string>();
  if (configAliases) {
    for (const [aliasKey, targetPath] of Object.entries(configAliases)) {
      resolvedConfigAliases.set(aliasKey, path.resolve(cwd, targetPath));
    }
  }

  // Track used declared imports per module (including SubModule children — AIE-179)
  const usedImportsByModule = new Map<string, Set<string>>();
  for (const mod of nodes) {
    usedImportsByModule.set(buildModuleKey(mod.name, mod.domain), new Set());
  }

  for (const node of allNodes) {
    const ownerMod = 'parentModule' in node
      ? nodes.find(m => m.name === node.parentModule && m.domain === node.domain)
      : node;
    const ownerUsedSet = ownerMod
      ? usedImportsByModule.get(buildModuleKey(ownerMod.name, ownerMod.domain))
      : undefined;
    const parentNode = 'parentModule' in node
      ? nodes.find(m => m.name === node.parentModule && m.domain === node.domain)
      : undefined;
    const effectiveDeclaredImports = parentNode
      ? Array.from(new Set([...(node.declaredImports ?? []), ...(parentNode.declaredImports ?? [])]))
      : (node.declaredImports ?? []);

    if (
      node.domain &&
      effectiveDeclaredImports.includes(`@${node.domain}`) &&
      !node.actualImports.some(imp => imp.specifier === `@${node.domain}`)
    ) {
      violations.push({
        type: ViolationType.SUBMODULE_DOMAIN_BYPASS,
        severity: getCheckSeverity(ViolationType.SUBMODULE_DOMAIN_BYPASS),
        module: node.name,
        domain: node.domain,
        message: `Module "${node.name}" declares its own domain facade "@${node.domain}" in imports[].`,
        suggestion: 'Remove the own-domain facade and declare the specific module dependency instead.',
      });
    }

    for (const imp of node.actualImports) {
      if (imp.specifier.startsWith('./') || imp.specifier.startsWith('../')) {
        continue;
      }

      // Alias channel imports (@config, @client, @store, @provider, @adapter)
      // are verified separately by detectAliasViolations and must not be treated
      // as cross-domain or cross-module boundaries.
      if (isAliasChannelSpecifier(imp.specifier)) {
        continue;
      }

      const classified = classifyImportTarget(imp.specifier, classifierIndex);
      const isDeclaredFacade =
        classified.kind === 'domain-root' &&
        effectiveDeclaredImports.includes(`@${classified.domain}`);
      const isCrossDomain = !isDeclaredFacade && isCrossDomainImport(node.domain, classified);

      if (isDeclaredFacade && classified.kind === 'domain-root') {
        ownerUsedSet?.add(`@${classified.domain}`);
        const targetDomainNode = (graph.domains ?? []).find((d) => d.name === classified.domain);
        const facadeExports = targetDomainNode?.declaredExports ?? [];
        if (targetDomainNode) {
          for (const importedSymbol of imp.symbols ?? []) {
            if (importedSymbol.name === '*' || importedSymbol.name === 'default') continue;
            if (!facadeExports.includes(importedSymbol.name)) {
              violations.push({
                type: ViolationType.UNDECLARED_IMPORT,
                severity: getCheckSeverity(ViolationType.UNDECLARED_IMPORT),
                module: node.name,
                domain: node.domain,
                message: `Undeclared symbol: module "${node.name}" imports "${importedSymbol.name}" from domain facade "@${classified.domain}", but it is not declared in Domain("${classified.domain}") exports[].`,
                suggestion: `Declare "${importedSymbol.name}" in exports[] of Domain("${classified.domain}") or remove the import.`,
                location: { file: imp.file, line: imp.line },
              });
            }
          }
        }
      }

      if (isCrossDomain) {
        const targetDomain =
          classified.kind === 'domain-module' || classified.kind === 'domain-root'
            ? classified.domain
            : (classified.kind === 'modules-alias' && classified.candidates.length > 0
                ? classified.candidates[0].domain ?? 'none'
                : 'none');

        const { message, details } = describeDomainBoundaryViolation(
          node.name,
          node.domain,
          imp.specifier,
          targetDomain,
        );

        violations.push({
          type: ViolationType.DOMAIN_BOUNDARY_VIOLATION,
          severity: getCheckSeverity(ViolationType.DOMAIN_BOUNDARY_VIOLATION),
          module: node.name,
          domain: node.domain,
          message,
          suggestion: details,
          location: { file: imp.file, line: imp.line },
        });
      } else {
        const configAliasDomain = findConfigAliasDomainBypass(
          imp.specifier,
          node.domain,
          resolvedConfigAliases,
          graph.domains ?? [],
        );
        if (configAliasDomain) {
          const { message, details } = describeDomainBoundaryViolation(
            node.name,
            node.domain,
            imp.specifier,
            configAliasDomain,
          );
          violations.push({
            type: ViolationType.DOMAIN_BOUNDARY_VIOLATION,
            severity: getCheckSeverity(ViolationType.DOMAIN_BOUNDARY_VIOLATION),
            module: node.name,
            domain: node.domain,
            message,
            suggestion: details,
            location: { file: imp.file, line: imp.line },
          });
        }
      }

      // 1b. SUB-055b: SubModule cannot import its parent module's index via @modules/<parent>
      if ('parentModule' in node && imp.specifier === `@modules/${node.parentModule}`) {
        violations.push({
          type: ViolationType.RELATIVE_BOUNDARY_VIOLATION,
          severity: getCheckSeverity(ViolationType.RELATIVE_BOUNDARY_VIOLATION),
          module: node.name,
          domain: node.domain,
          file: path.relative(cwd, imp.file).replace(/\\/g, '/'),
          line: imp.line,
          import: imp.specifier,
          hint: `PARENT_INDEX: submodule "${node.name}" cannot import parent module "${node.parentModule}" via "${imp.specifier}". Import internal files via relative paths instead.`,
        });
        continue;
      }

      // 2. SUBMODULE_DIRECT_SIBLING (AIE-106: specifier or physical path inside another submodules/ folder)
      if ('parentModule' in node) {
        let siblingLabel: string | null = null;
        let parentLabel = `@modules/${node.parentModule}`;
        if (imp.specifier.includes('/submodules/')) {
          const parts = imp.specifier.split('/submodules/');
          if (parts[1]) {
            parentLabel = parts[0];
            siblingLabel = parts[1];
          }
        } else {
          const resolvedForSub = resolveSpecifierToPhysicalPath(
            imp.specifier,
            graph,
            cwd,
            resolvedConfigAliases,
            node.domain,
          );
          if (
            resolvedForSub &&
            !isSameOrWithinDir(resolvedForSub, node.dirPath) &&
            /\/submodules\/([^/]+)/.test(normalizePath(resolvedForSub))
          ) {
            const match = normalizePath(resolvedForSub).match(/\/submodules\/([^/]+)/);
            if (match?.[1]) {
              siblingLabel = match[1];
            }
          }
        }
        if (siblingLabel) {
          violations.push({
            type: ViolationType.SUBMODULE_DIRECT_SIBLING,
            severity: getCheckSeverity(ViolationType.SUBMODULE_DIRECT_SIBLING),
            module: node.name,
            domain: node.domain,
            message: `Direct sibling access: submodule "${node.name}" directly imports sibling submodule "${siblingLabel}".`,
            suggestion: `Access '${siblingLabel}' through the parent module '${parentLabel}'`,
            location: { file: imp.file, line: imp.line },
          });
        }
      }

      // 3. SUBMODULE_DOMAIN_BYPASS
      // Intentional scope: only fires for the bare domain root alias `@{domain}`.
      //
      // Why NOT `@{domain}/X` (e.g. `@billing/payments`)?
      //   A submodule importing `@billing/payments` is already caught by
      //   DOMAIN_BOUNDARY_VIOLATION (check 1 above) when `node.domain !== targetDomain`,
      //   or by PRIVATE_IMPORT / UNDECLARED_IMPORT for deeper sub-paths.
      //   Duplicating the logic here would create redundant violations for the same
      //   import and confuse the developer with two different error codes.
      //
      // The specific case this rule catches: a submodule importing the root domain
      // barrel (`@billing`) from *within* that domain, which bypasses the parent
      // module abstraction entirely.
      if (node.domain && imp.specifier === `@${node.domain}`) {
        const nodeDescription = 'parentModule' in node
          ? `submodule "${node.name}"`
          : `module "${node.name}"`;
        const suggestion = 'parentModule' in node
          ? `Access domain resources through the parent module "@modules/${node.parentModule}" instead of the domain root.`
          : 'Import the required sibling module directly and declare it in imports[].';
        violations.push({
          type: ViolationType.SUBMODULE_DOMAIN_BYPASS,
          severity: getCheckSeverity(ViolationType.SUBMODULE_DOMAIN_BYPASS),
          module: node.name,
          domain: node.domain,
          message: `Domain bypass: ${nodeDescription} imports its own domain root "@${node.domain}".`,
          suggestion,
          location: { file: imp.file, line: imp.line },
        });
      }

      const physicalCheck = checkPhysicalPrivateImport(
        imp.specifier,
        node.dirPath,
        node.domain,
        graph,
        cwd,
        resolvedConfigAliases,
      );
      const heuristic = analyzeImport(imp.specifier);
      const isPrivate = physicalCheck ? physicalCheck.isPrivate : heuristic.isPrivate;
      const suggestion = physicalCheck?.isPrivate ? physicalCheck.suggestion : heuristic.suggestion;
      const fallbackTarget = heuristic.target;

      if (isPrivate) {
        violations.push({
          type: ViolationType.PRIVATE_IMPORT,
          severity: getCheckSeverity(ViolationType.PRIVATE_IMPORT),
          module: node.name,
          domain: node.domain,
          message: `Private import detected: module "${node.name}" directly imports internal path from "${imp.specifier}".`,
          suggestion: `Import only the public index: "${suggestion}".`,
          location: { file: imp.file, line: imp.line },
        });
      } else if (!isCrossDomain) {
        let target: string | undefined;
        let targetDomain: string | undefined = node.domain;
        if (classified.kind === 'domain-module' && classified.domain === node.domain) {
          target = classified.name;
        } else if (classified.kind === 'modules-alias') {
          const sameDomainCand = classified.candidates.find(c => c.domain === node.domain);
          const flatCand = classified.candidates.find(c => c.domain === undefined);
          const resolvedCand = sameDomainCand ?? flatCand;
          if (resolvedCand) {
            target = resolvedCand.name;
            targetDomain = resolvedCand.domain;
          }
        } else if (classified.kind === 'other') {
          const resolvedCfg = resolveSpecifierToPhysicalPath(
            imp.specifier,
            graph,
            cwd,
            resolvedConfigAliases,
            node.domain,
          );
          const matchedMod = resolvedCfg
            ? graph.modules.find((m) => isSameOrWithinDir(resolvedCfg, m.dirPath))
            : undefined;
          if (matchedMod) {
            target = matchedMod.name;
            targetDomain = matchedMod.domain;
          } else {
            target = fallbackTarget;
          }
        }

        if (target && target !== node.name && target !== parentNode?.name) {
          const targetKey = buildModuleKey(target, targetDomain);
          ownerUsedSet?.add(target);
          ownerUsedSet?.add(targetKey);
          if (moduleKeys.has(targetKey)) {
            if (!effectiveDeclaredImports.includes(target) && !effectiveDeclaredImports.includes(targetKey)) {
              violations.push({
                type: ViolationType.UNDECLARED_IMPORT,
                severity: getCheckSeverity(ViolationType.UNDECLARED_IMPORT),
                module: node.name,
                domain: node.domain,
                message: `Undeclared import: module "${node.name}" imports from "${target}" but it is not declared.`,
                suggestion: `Add "${target}" to the imports array in the Module() declaration of "${node.name}".`,
                location: { file: imp.file, line: imp.line },
              });
            }

            if (!effectiveDeclaredImports.includes(target) && !effectiveDeclaredImports.includes(targetKey)) {
              continue;
            }

            const targetNode = graph.modules.find(candidate =>
              candidate.name === target &&
              (candidate.domain === node.domain || candidate.domain === undefined)
            );
            if (targetNode) {
              for (const importedSymbol of imp.symbols ?? []) {
                if (importedSymbol.name === '*') continue;
                if (!targetNode.declaredExports.includes(importedSymbol.name)) {
                  violations.push({
                    type: ViolationType.UNDECLARED_IMPORT,
                    severity: getCheckSeverity(ViolationType.UNDECLARED_IMPORT),
                    module: node.name,
                    domain: node.domain,
                    message: `Undeclared symbol: module "${node.name}" imports "${importedSymbol.name}" from module "${target}", but it is not declared in exports[].`,
                    suggestion: `Declare "${importedSymbol.name}" in exports[] of Module("${target}") or remove the import.`,
                    location: { file: imp.file, line: imp.line },
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  // 3b. UNUSED_IMPORT (AIE-179)
  for (const mod of nodes) {
    const usedSet = usedImportsByModule.get(buildModuleKey(mod.name, mod.domain)) ?? new Set<string>();
    for (const declared of mod.declaredImports ?? []) {
      if (mod.domain && declared === `@${mod.domain}`) continue;
      if (!usedSet.has(declared)) {
        violations.push({
          type: ViolationType.UNUSED_IMPORT,
          severity: getCheckSeverity(ViolationType.UNUSED_IMPORT),
          module: mod.name,
          domain: mod.domain,
          message: `Module "${mod.name}" declares "${declared}" in imports[] but never imports from it.`,
          suggestion: `Remove "${declared}" from imports[] in Module("${mod.name}") or import from it in a non-test file.`,
        });
      }
    }
  }

  // 3c. SUBMODULE_STALE_IDENTITY (SUB-072): warn on pre-existing .kerith identity file in SubModule
  for (const subNode of subNodes) {
    const staleShadowPath = path.join(subNode.dirPath, '.kerith');
    if (fs.existsSync(staleShadowPath)) {
      violations.push({
        type: ViolationType.SUBMODULE_STALE_IDENTITY,
        severity: getCheckSeverity(ViolationType.SUBMODULE_STALE_IDENTITY),
        module: subNode.name,
        domain: subNode.domain,
        message: `SubModule "${subNode.name}" contains an obsolete ".kerith" identity file; SubModules share their parent module's identity.`,
        suggestion: `Remove "${path.relative(cwd, staleShadowPath).replace(/\\/g, '/')}" to clean up stale SubModule identity.`,
        location: { file: path.relative(cwd, staleShadowPath).replace(/\\/g, '/'), line: 1 },
      });
    }
  }

  // 4. MODULE_SPACE_CONFLICT
  const nameToDomains = new Map<string, Set<string | undefined>>();
  for (const node of nodes) {
    if (!nameToDomains.has(node.name)) {
      nameToDomains.set(node.name, new Set());
    }
    nameToDomains.get(node.name)!.add(node.domain);
  }

  for (const [name, domainSet] of nameToDomains.entries()) {
    if (domainSet.has(undefined) && domainSet.size > 1) {
      violations.push({
        type: ViolationType.MODULE_SPACE_CONFLICT,
        severity: getCheckSeverity(ViolationType.MODULE_SPACE_CONFLICT),
        module: name,
        message: `Module space conflict: "${name}" exists in both flat space and domain space.`,
        suggestion: `Rename one of the modules. Cannot exist in both flat space and domain space.`,
      });
    }
  }

  // 4b. R421: Code outside modules (e.g. src/server.ts) can only import modules via
  //     @modules/<name> (if flat) or @<domain> (if inside a domain) — never private internals
  //     or @modules/<domainModule>.
  const hasRealModulesUnderCwd = nodes.some((m) => isSameOrWithinDir(m.dirPath, cwd));
  if (fs.existsSync(cwd) && hasRealModulesUnderCwd) {
    const outsideFiles = fg.sync(['**/*.{ts,tsx,js,jsx,mts,mjs}'], {
      cwd,
      absolute: true,
      onlyFiles: true,
      ignore: [
        '**/node_modules/**',
        '**/dist/**',
        '**/.kerith/**',
        '**/tests/**',
        '**/test/**',
        '**/fixtures/**',
        '**/*.d.ts',
        '**/*.test.*',
        '**/*.spec.*',
      ],
    });
    const domainIndexSet = new Set((graph.domains ?? []).map((d) => normalizePath(path.resolve(d.indexPath))));
    for (const filePath of outsideFiles) {
      const normFile = normalizePath(path.resolve(filePath));
      if (domainIndexSet.has(normFile)) continue;
      if (/\/_?shared(?:\/|$)/.test(normFile)) continue;
      const insideUnit =
        nodes.some((m) => isSameOrWithinDir(normFile, m.dirPath)) ||
        subNodes.some((s) => isSameOrWithinDir(normFile, s.dirPath));
      if (insideUnit) continue;

      const fileImports = extractAstImports(filePath);
      const relFile = path.relative(cwd, filePath).replace(/\\/g, '/');
      for (const imp of fileImports) {
        if (imp.specifier.startsWith('./') || imp.specifier.startsWith('../')) {
          const resolvedRel = path.resolve(path.dirname(filePath), imp.specifier);
          const targetMod = nodes.find((m) => isSameOrWithinDir(resolvedRel, m.dirPath));
          if (targetMod) {
            const suggestedAlias = targetMod.domain ? `@${targetMod.domain}` : `@modules/${targetMod.name}`;
            violations.push({
              type: ViolationType.PRIVATE_IMPORT,
              severity: getCheckSeverity(ViolationType.PRIVATE_IMPORT),
              module: targetMod.name,
              domain: targetMod.domain,
              message: `Outside-module import "${imp.specifier}" targets module "${targetMod.name}" via relative path instead of public alias.`,
              suggestion: `Import from "${suggestedAlias}" instead.`,
              location: { file: relFile, line: imp.line },
            });
          }
          continue;
        }

        const physCheck = checkPhysicalPrivateImport(
          imp.specifier,
          path.dirname(filePath),
          undefined,
          graph,
          cwd,
          resolvedConfigAliases,
        );
        if (physCheck?.isPrivate) {
          violations.push({
            type: ViolationType.PRIVATE_IMPORT,
            severity: getCheckSeverity(ViolationType.PRIVATE_IMPORT),
            module: relFile,
            message: `Outside-module import "${imp.specifier}" accesses internal files instead of public index.`,
            suggestion: `Import only the public index: "${physCheck.suggestion}".`,
            location: { file: relFile, line: imp.line },
          });
          continue;
        }

        if (imp.specifier.startsWith('@modules/')) {
          const modName = imp.specifier.slice('@modules/'.length).split('/')[0];
          const targetMod = nodes.find((m) => m.name === modName);
          if (targetMod?.domain) {
            violations.push({
              type: ViolationType.DOMAIN_BOUNDARY_VIOLATION,
              severity: getCheckSeverity(ViolationType.DOMAIN_BOUNDARY_VIOLATION),
              module: relFile,
              domain: targetMod.domain,
              message: `Outside-module code cannot import domain module "${modName}" directly via "${imp.specifier}".`,
              suggestion: `Import from domain facade "@${targetMod.domain}" instead.`,
              location: { file: relFile, line: imp.line },
            });
          }
        }
      }
    }
  }

  return violations;
}

export interface CouplingAnalysis {
  warnings: Violation[];
  /** Map of module -> list of modules that consume it. Used by the formatter. */
  fanInMap: Map<string, string[]>;
  /** Map of module -> count of declared imports. Used by the formatter. */
  fanOutMap: Map<string, number>;
}

export function detectCouplingWarnings(
  graph: ModuleGraph,
  config: { coupling: { fanOut: { threshold: number }; fanIn: { threshold: number } } }
): CouplingAnalysis {
  const warnings: Violation[] = [];
  const nodes = graph.modules;

  // --- Fan-in: build map of how many modules consume each module ---
  // O(n×m) but the module graph is small in practice.
  const fanInMap = new Map<string, string[]>();
  const fanOutMap = new Map<string, number>();
  for (const domain of graph.domains ?? []) {
    const facadeKey = `@${domain.name}`;
    if (!fanInMap.has(facadeKey)) fanInMap.set(facadeKey, []);
  }
  for (const node of nodes) {
    const nodeKey = buildModuleKey(node.name, node.domain);
    if (!fanInMap.has(nodeKey)) fanInMap.set(nodeKey, []);
    fanOutMap.set(nodeKey, node.declaredImports.length);
    for (const imp of node.declaredImports) {
      // R345: Domain facade imports (@<domain>) count as fan-in on the domain facade, not internal modules
      const impKey = imp.startsWith('@') ? imp : buildModuleKey(imp, node.domain);
      if (!fanInMap.has(impKey)) fanInMap.set(impKey, []);
      fanInMap.get(impKey)!.push(nodeKey);
    }
  }

  const fanOutThreshold = config?.coupling?.fanOut?.threshold ?? Number.MAX_SAFE_INTEGER;
  const fanInThreshold  = config?.coupling?.fanIn?.threshold ?? Number.MAX_SAFE_INTEGER;

  for (const domain of graph.domains ?? []) {
    const facadeKey = `@${domain.name}`;
    const consumers = fanInMap.get(facadeKey) ?? [];
    if (consumers.length > fanInThreshold) {
      warnings.push({
        type: ViolationType.FAN_IN_HIGH,
        severity: getCheckSeverity(ViolationType.FAN_IN_HIGH),
        module: facadeKey,
        domain: domain.name,
        message: `High fan-in coupling: domain facade "${facadeKey}" is consumed by ${consumers.length} modules (threshold: ${fanInThreshold}).`,
        suggestion: `Review consumers of "${facadeKey}" or split domain responsibilities.`,
      } satisfies StandardViolation);
    }
  }

  for (const node of nodes) {
    const nodeKey = buildModuleKey(node.name, node.domain);
    // --- Fan-out ---
    const fanOutCount = node.declaredImports.length;
    if (fanOutCount > fanOutThreshold) {
      warnings.push({
        type: ViolationType.FAN_OUT_HIGH,
        severity: getCheckSeverity(ViolationType.FAN_OUT_HIGH),
        module: node.name,
        domain: node.domain,
        message: `High fan-out coupling: "${nodeKey}" imports from ${fanOutCount} modules (threshold: ${fanOutThreshold}).`,
        suggestion: `Consider if "${nodeKey}" has too many responsibilities. It could be split into more cohesive modules.`,
      } satisfies StandardViolation);
    }

    // --- Fan-in ---
    // Exclude _shared: has high fan-in by design, it's not a problem.
    const isSharedModule = node.name === '_shared' || node.name.endsWith('/_shared');
    if (!isSharedModule) {
      const consumers = fanInMap.get(nodeKey) ?? [];
      const fanInCount = consumers.length;
      if (fanInCount > fanInThreshold) {
        warnings.push({
          type: ViolationType.FAN_IN_HIGH,
          severity: getCheckSeverity(ViolationType.FAN_IN_HIGH),
          module: node.name,
          domain: node.domain,
          message: `High fan-in coupling: "${nodeKey}" is consumed by ${fanInCount} modules (threshold: ${fanInThreshold}).`,
          suggestion: `"${nodeKey}" is a central dependency. Consider moving it to \`_shared\` or revisiting its responsibilities.`,
        } satisfies StandardViolation);
      }
    }
  }

  return { warnings, fanInMap, fanOutMap };
}


// ─── Alias-channel violations (Fase 3 / 7.1) ─────────────────────────────────

/**
 * Options for `detectAliasViolations`.
 */
export interface AliasViolationOptions {
  /**
   * Result from `scanAliasDeclarations()`.
   * When `undefined`, the alias checks are skipped (config.resolveAliases = false).
   */
  aliasScan: AliasScanResult | undefined;
  /**
   * The module graph, used to extract `@prefix/name` imports from every file
   * in the module tree.
   */
  graph: ModuleGraph;
  /**
   * Absolute path to the project root (for relative-path display).
   */
  cwd?: string;
}

/**
 * Checks imports of the form `@prefix/name` where `prefix` is a known alias
 * channel prefix (`config`, `client`, `store`, `provider`, `adapter`).
 *
 * Returns:
 *  - `UNDECLARED_ALIAS` for every import of `@prefix/name` that is not in
 *    the static alias table (likely a typo or a missing declaration).
 *  - `ALIAS_CYCLE` for every cycle detected in the alias dep-graph (DFS).
 */
export function detectAliasViolations(opts: AliasViolationOptions): StandardViolation[] {
  const { aliasScan, graph } = opts;
  if (!aliasScan) return [];

  const { table } = aliasScan;
  const violations: StandardViolation[] = [];

  // ── 1. UNDECLARED_ALIAS ────────────────────────────────────────────────────
  // Walk every module file's actual imports, find @prefix/name specifiers whose
  // key is NOT in the static table.
  const allNodes = [...graph.modules, ...(graph.submodules ?? [])];
  for (const node of allNodes) {
    for (const imp of node.actualImports) {
      const spec = imp.specifier;
      if (!spec.startsWith('@')) continue;
      const parts = spec.split('/');
      if (parts.length !== 2) continue;
      const prefix = parts[0].slice(1); // strip '@'
      if (!ALIAS_CHANNEL_PREFIXES.has(prefix)) continue;
      const key = `${prefix}/${parts[1]}`;
      if (!table.has(key)) {
        // Build "did you mean" suggestions
        const similar = [...table.keys()]
          .filter((k) => {
            const [kp, kn] = k.split('/');
            if (kp !== prefix) return false;
            if (kn.includes(parts[1]) || parts[1].includes(kn)) return true;
            if (kn.length >= 3 && parts[1].length >= 3 && kn.slice(0, 3) === parts[1].slice(0, 3)) return true;
            return false;
          })
          .slice(0, 3)
          .map((k) => `@${k}`)
          .join(', ');
        const suggestion = similar
          ? `No declaration found for "@${key}". Did you mean: ${similar}?`
          : `No declaration found for "@${key}". Declare it with ${prefix.charAt(0).toUpperCase() + prefix.slice(1)}('${parts[1]}', factory) in a *.${prefix}.ts file.`;

        violations.push({
          type: ViolationType.UNDECLARED_ALIAS,
          severity: getCheckSeverity(ViolationType.UNDECLARED_ALIAS),
          module: node.name,
          domain: node.domain,
          message: `Undeclared alias import "@${key}" in module "${node.name}".`,
          suggestion,
          location: { file: imp.file, line: imp.line },
        });
      }
    }
  }

  // ── 2. ALIAS_CYCLE (DFS on dep-graph) ─────────────────────────────────────
  // Build dep-graph from entries
  const depGraph = new Map<string, string[]>();
  for (const entry of aliasScan.entries) {
    depGraph.set(entry.key, entry.deps);
  }

  const globalVisited = new Set<string>();

  function dfs(key: string, stack: string[]): string[] | null {
    if (stack.includes(key)) {
      const start = stack.indexOf(key);
      return [...stack.slice(start), key];
    }
    if (globalVisited.has(key)) return null;
    globalVisited.add(key);
    stack.push(key);
    for (const dep of depGraph.get(key) ?? []) {
      const result = dfs(dep, stack);
      if (result) return result;
    }
    stack.pop();
    return null;
  }

  for (const key of table.keys()) {
    if (globalVisited.has(key)) continue;
    const cycle = dfs(key, []);
    if (cycle) {
      const chain = cycle.map((k) => `@${k}`).join(' → ');
      violations.push({
        type: ViolationType.ALIAS_CYCLE,
        severity: getCheckSeverity(ViolationType.ALIAS_CYCLE),
        module: '', // cycle spans multiple files, no single module
        message: `Circular alias dependency: ${chain}.`,
        suggestion: `Break the cycle by restructuring the alias factories. Circular aliases cannot be resolved at bootstrap.`,
        cycle: cycle.map((k) => `@${k}`),
      });
    }
  }

  return violations;
}
