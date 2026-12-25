import * as fs from 'node:fs';
import * as path from 'node:path';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

const domainCache = new Map<string, string | null>();
const sharedAllowedCache = new Map<string, string[] | null>();
const moduleImportsCache = new Map<string, string[]>();
const moduleRootCache = new Map<string, string | null>();
const activeAliasesCache = new Map<string, string[]>();
const moduleSharedCache = new Map<string, string[]>();
const moduleNameCache = new Map<string, string | null>();
const moduleExportsCache = new Map<string, string[] | null>();

const CONFIG_CANDIDATES = ['kerith.config.ts', 'kerith.config.js', 'kerith.config.mjs'] as const;
const INDEX_EXTENSIONS = ['.ts', '.js', '.mts', '.mjs'] as const;

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function hasModuleDeclaration(dir: string): boolean {
  for (const ext of INDEX_EXTENSIONS) {
    const indexPath = path.join(dir, `index${ext}`);
    if (fs.existsSync(indexPath) && extractIdentifierCall(indexPath, 'Module')) {
      return true;
    }
  }
  return false;
}

/**
 * Walks upward from `filePath` until an `index` with `Module()` is found.
 * When `modulesDir` is set, also resolves the first segment under that root.
 */
export function findModuleRoot(
  filePath: string,
  cwd: string = process.cwd(),
  modulesDir?: string,
): string | null {
  const cacheKey = `${filePath}|${cwd}|${modulesDir ?? ''}`;
  if (moduleRootCache.has(cacheKey)) {
    return moduleRootCache.get(cacheKey)!;
  }

  const absoluteFile = path.resolve(cwd, filePath);
  let result: string | null = null;
  const resolvedCwd = path.resolve(cwd);
  const relativeToCwd = path.relative(resolvedCwd, absoluteFile);
  const isWithinCwd =
    relativeToCwd === '' ||
    (!relativeToCwd.startsWith('..') && !path.isAbsolute(relativeToCwd));

  if (modulesDir) {
    const modulesRoot = path.resolve(cwd, modulesDir);
    const fileNorm = normalizePath(absoluteFile);
    const rootNorm = normalizePath(modulesRoot);
    if (fileNorm.startsWith(`${rootNorm}/`)) {
      const rel = path.relative(modulesRoot, absoluteFile);
      const segment = rel.split(path.sep)[0];
      if (segment) {
        const candidate = path.join(modulesRoot, segment);
        if (hasModuleDeclaration(candidate)) {
          result = candidate;
        }
      }
    }
  }

  if (!result) {
    let dir = path.dirname(absoluteFile);
    const stopAt = isWithinCwd ? resolvedCwd : path.parse(absoluteFile).root;

    while (dir.length >= stopAt.length) {
      if (hasModuleDeclaration(dir)) {
        result = dir;
        break;
      }
      if (dir === stopAt) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  moduleRootCache.set(cacheKey, result);
  return result;
}

/** REGLA-22 — inclusion list of active Kerith aliases. */
export function isKerithAlias(specifier: string, activeAliases: readonly string[]): boolean {
  if (!specifier.startsWith('@')) return false;
  return activeAliases.some(
    alias => specifier === alias || specifier.startsWith(`${alias}/`),
  );
}

/**
 * Loads alias keys from `kerith.config.*` in `cwd`.
 * Falls back to `['@modules']` when no config is found.
 */
export function getActiveKerithAliases(cwd: string = process.cwd()): string[] {
  if (activeAliasesCache.has(cwd)) {
    return activeAliasesCache.get(cwd)!;
  }

  const aliases = new Set<string>(['@modules']);

  for (const candidate of CONFIG_CANDIDATES) {
    const configPath = path.join(cwd, candidate);
    if (!fs.existsSync(configPath)) continue;

    try {
      const content = fs.readFileSync(configPath, 'utf8');
      for (const match of content.matchAll(/['"](@[a-zA-Z][a-zA-Z0-9-]*)['"]\s*:/g)) {
        aliases.add(match[1]);
      }
      break;
    } catch {
      // unreadable config — keep defaults
    }
  }

  const result = [...aliases];
  activeAliasesCache.set(cwd, result);
  return result;
}

const configuredAliasTargetsCache = new Map<string, Map<string, string>>();

/**
 * Loads configured alias → resolved target path entries from `kerith.config.*` in `cwd`.
 */
export function getConfiguredAliasTargets(cwd: string = process.cwd()): Map<string, string> {
  if (configuredAliasTargetsCache.has(cwd)) {
    return configuredAliasTargetsCache.get(cwd)!;
  }

  const targets = new Map<string, string>();
  for (const candidate of CONFIG_CANDIDATES) {
    const configPath = path.join(cwd, candidate);
    if (!fs.existsSync(configPath)) continue;

    try {
      const content = fs.readFileSync(configPath, 'utf8');
      for (const match of content.matchAll(/['"](@[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_*-]+)*)['"]\s*:\s*['"]([^'"]+)['"]/g)) {
        const aliasKey = match[1];
        const rawTarget = match[2].replace(/[/\\]\*$/, '');
        const resolved = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(cwd, rawTarget);
        targets.set(aliasKey, resolved);
      }
      break;
    } catch {
      // unreadable config
    }
  }

  configuredAliasTargetsCache.set(cwd, targets);
  return targets;
}

/** Infers the target module folder name when a relative import crosses a boundary. */
export function inferCrossModuleTarget(
  resolvedPath: string,
  moduleRoot: string,
  modulesDir: string | undefined,
  cwd: string,
): string {
  if (modulesDir) {
    const modulesRoot = path.resolve(cwd, modulesDir);
    const rel = path.relative(modulesRoot, resolvedPath);
    const segment = rel.split(path.sep)[0];
    if (segment && !segment.startsWith('.')) return segment;
  }

  const modulesRoot = path.dirname(moduleRoot);
  const sibling = path.relative(modulesRoot, resolvedPath);
  const segment = sibling.split(path.sep)[0];
  return segment && !segment.startsWith('.') ? segment : path.basename(path.dirname(resolvedPath));
}

export function isRelativeBoundaryCrossing(
  specifier: string,
  filePath: string,
  moduleRoot: string,
): boolean {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
    return false;
  }
  const fileDir = path.dirname(path.resolve(filePath));
  const resolved = path.resolve(fileDir, specifier);
  const root = path.resolve(moduleRoot);
  const rel = path.relative(root, resolved);
  return rel.startsWith('..') || path.isAbsolute(rel);
}

export function getDomainFromFilePath(filePath: string): string | null {
  if (domainCache.has(filePath)) {
    return domainCache.get(filePath)!;
  }

  const normalizedPath = filePath.replace(/\\/g, '/');
  let result: string | null = null;
  let dir = path.dirname(path.resolve(filePath));
  while (true) {
    for (const ext of INDEX_EXTENSIONS) {
      const call = extractIdentifierCall(path.join(dir, `index${ext}`), 'Domain');
      if (call) {
        result = call.name;
        break;
      }
    }
    if (result || path.dirname(dir) === dir) break;
    dir = path.dirname(dir);
  }
  
  const match = result ? null : normalizedPath.match(/\/domains\/([^/]+)\//);
  if (!result && match && match[1]) {
    result = match[1];
  }

  domainCache.set(filePath, result);
  return result;
}

export interface IdentifierCall {
  name: string;
  options: Record<string, unknown>;
}

function extractIdentifierCall(
  filePath: string,
  calleeName: string
): IdentifierCall | null {
  let found: IdentifierCall | null = null;
  try {
    const code = fs.readFileSync(filePath, "utf-8");
    const ast = acorn.parse(code, {
      ecmaVersion: "latest",
      sourceType: "module",
    });

    walk.simple(ast, {
      CallExpression(node: any) {
        if (node.callee.type === 'Identifier' && node.callee.name === calleeName) {
          const nameArg = node.arguments[0];
          if (nameArg && nameArg.type === "Literal") {
            const name = nameArg.value as string;
            const options: Record<string, unknown> = {};

            const optionsArg = node.arguments[1];
            if (optionsArg && optionsArg.type === "ObjectExpression") {
              for (const prop of optionsArg.properties) {
                if (prop.type !== 'Property') continue;
                
                let keyName = '';
                if (prop.key.type === "Identifier") {
                  keyName = prop.key.name;
                } else if (prop.key.type === "Literal") {
                  keyName = String(prop.key.value);
                }

                if (keyName && prop.value.type === "ArrayExpression") {
                  const arr: string[] = [];
                  let hasNonLiteral = false;
                  for (const elem of prop.value.elements) {
                    if (elem && elem.type === "Literal") {
                      arr.push(String(elem.value));
                    } else if (elem) {
                      hasNonLiteral = true;
                    }
                  }
                  if (hasNonLiteral) {
                    console.warn(`[System] Warning: Found non-literal element (spread, variable, or expression) in "${keyName}" array at ${filePath}. These won't be statically analyzable.`);
                  }
                  options[keyName] = arr;
                } else if (keyName && prop.value.type === "Literal") {
                  options[keyName] = prop.value.value;
                }
              }
            }
            found = { name, options };
          }
        }
      },
    });
  } catch (_error) {
    return null;
  }
  return found;
}

export function getDomainSharedAllowed(sharedIndexPath: string): string[] | null {
  if (sharedAllowedCache.has(sharedIndexPath)) {
    return sharedAllowedCache.get(sharedIndexPath)!;
  }

  let result: string[] | null = null;
  
  if (fs.existsSync(sharedIndexPath)) {
    const call = extractIdentifierCall(sharedIndexPath, 'DomainShared');
    if (call && Array.isArray(call.options.allowedDomains)) {
      result = call.options.allowedDomains as string[];
    }
  }

  sharedAllowedCache.set(sharedIndexPath, result);
  return result;
}

export function getModuleImports(
  filePath: string,
  options?: { modulesDir?: string; cwd?: string },
): string[] | null {
  const cwd = options?.cwd ?? process.cwd();
  const moduleRoot = findModuleRoot(filePath, cwd, options?.modulesDir);
  if (!moduleRoot) return null;

  let indexPath: string | null = null;
  for (const ext of INDEX_EXTENSIONS) {
    const candidate = path.join(moduleRoot, `index${ext}`);
    if (fs.existsSync(candidate)) {
      indexPath = candidate;
      break;
    }
  }
  if (!indexPath) return null;

  if (moduleImportsCache.has(indexPath)) {
    return moduleImportsCache.get(indexPath)!;
  }

  try {
    const call = extractIdentifierCall(indexPath, 'Module');
    if (!call || !Array.isArray(call.options.imports)) {
      moduleImportsCache.set(indexPath, []);
      return [];
    }

    const result = call.options.imports as string[];
    moduleImportsCache.set(indexPath, result);
    return result;
  } catch (_e) {
    return null;
  }
}

export function getModuleShared(
  filePath: string,
  options?: { modulesDir?: string; cwd?: string },
): string[] | null {
  const cwd = options?.cwd ?? process.cwd();
  const moduleRoot = findModuleRoot(filePath, cwd, options?.modulesDir);
  if (!moduleRoot) return null;

  let indexPath: string | null = null;
  for (const ext of INDEX_EXTENSIONS) {
    const candidate = path.join(moduleRoot, `index${ext}`);
    if (fs.existsSync(candidate)) {
      indexPath = candidate;
      break;
    }
  }
  if (!indexPath) return null;

  if (moduleSharedCache.has(indexPath)) {
    return moduleSharedCache.get(indexPath)!;
  }

  try {
    const call = extractIdentifierCall(indexPath, 'Module');
    if (!call || !Array.isArray(call.options.shared)) {
      moduleSharedCache.set(indexPath, []);
      return [];
    }

    const result = call.options.shared as string[];
    moduleSharedCache.set(indexPath, result);
    return result;
  } catch (_e) {
    return null;
  }
}

function findIndexForModuleName(
  moduleName: string,
  cwd: string,
  modulesDir?: string,
): string | null {
  const roots: string[] = [];
  if (modulesDir) {
    roots.push(path.resolve(cwd, modulesDir.replace(/[*{}]/g, '').replace(/\/$/, '')));
  }
  roots.push(path.resolve(cwd, 'src/modules'), path.resolve(cwd, 'modules'));

  for (const root of roots) {
    const candidateDir = path.join(root, moduleName);
    for (const ext of INDEX_EXTENSIONS) {
      const candidate = path.join(candidateDir, `index${ext}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  function walk(dir: string, depth: number): string | null {
    if (depth > 5) return null;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const child = path.join(dir, entry.name);
      if (entry.name === moduleName) {
        for (const ext of INDEX_EXTENSIONS) {
          const candidate = path.join(child, `index${ext}`);
          if (fs.existsSync(candidate)) return candidate;
        }
      }
      const found = walk(child, depth + 1);
      if (found) return found;
    }
    return null;
  }

  return walk(cwd, 0);
}

export function getDomainExportsByName(
  domainName: string,
  options?: { modulesDir?: string; cwd?: string },
): string[] | null {
  const cwd = options?.cwd ?? process.cwd();
  const domainDir = findDomainDirByName(domainName, cwd, options?.modulesDir);
  if (!domainDir) return null;

  for (const ext of INDEX_EXTENSIONS) {
    const indexPath = path.join(domainDir, `index${ext}`);
    if (fs.existsSync(indexPath)) {
      const call = extractIdentifierCall(indexPath, 'Domain');
      if (call) {
        return Array.isArray(call.options.exports) ? (call.options.exports as string[]) : [];
      }
    }
  }
  return null;
}

export function getModuleExportsByName(
  moduleName: string,
  options?: { modulesDir?: string; cwd?: string },
): string[] | null {
  const cwd = options?.cwd ?? process.cwd();
  const indexPath = findIndexForModuleName(moduleName, cwd, options?.modulesDir);
  if (!indexPath) return null;
  if (moduleExportsCache.has(indexPath)) return moduleExportsCache.get(indexPath)!;

  try {
    const call = extractIdentifierCall(indexPath, 'Module');
    const result = call && Array.isArray(call.options.exports)
      ? call.options.exports as string[]
      : [];
    moduleExportsCache.set(indexPath, result);
    return result;
  } catch (_e) {
    return null;
  }
}

export function getModuleExports(
  filePath: string,
  options?: { modulesDir?: string; cwd?: string },
): string[] | null {
  const cwd = options?.cwd ?? process.cwd();
  const moduleRoot = findModuleRoot(filePath, cwd, options?.modulesDir);
  if (!moduleRoot) return null;

  let indexPath: string | null = null;
  for (const ext of INDEX_EXTENSIONS) {
    const candidate = path.join(moduleRoot, `index${ext}`);
    if (fs.existsSync(candidate)) {
      indexPath = candidate;
      break;
    }
  }
  if (!indexPath) return null;

  if (moduleExportsCache.has(indexPath)) {
    return moduleExportsCache.get(indexPath)!;
  }

  try {
    const call = extractIdentifierCall(indexPath, 'Module');
    if (!call || !Array.isArray(call.options.exports)) {
      moduleExportsCache.set(indexPath, []);
      return [];
    }
    const result = call.options.exports as string[];
    moduleExportsCache.set(indexPath, result);
    return result;
  } catch (_e) {
    return null;
  }
}

export function getModuleName(
  filePath: string,
  options?: { modulesDir?: string; cwd?: string },
): string | null {
  const cwd = options?.cwd ?? process.cwd();
  const moduleRoot = findModuleRoot(filePath, cwd, options?.modulesDir);
  if (!moduleRoot) return null;

  let indexPath: string | null = null;
  for (const ext of INDEX_EXTENSIONS) {
    const candidate = path.join(moduleRoot, `index${ext}`);
    if (fs.existsSync(candidate)) {
      indexPath = candidate;
      break;
    }
  }
  if (!indexPath) return null;

  if (moduleNameCache.has(indexPath)) {
    return moduleNameCache.get(indexPath)!;
  }

  try {
    const call = extractIdentifierCall(indexPath, 'Module');
    if (!call) return null;
    moduleNameCache.set(indexPath, call.name);
    return call.name;
  } catch (_e) {
    return null;
  }
}

function isWithinDir(candidatePath: string, dirPath: string): boolean {
  const normCandidate = normalizePath(path.resolve(candidatePath));
  const normDir = normalizePath(path.resolve(dirPath));
  return normCandidate === normDir || normCandidate.startsWith(`${normDir}/`);
}

function isUnitIndexPath(candidatePath: string, unitDir: string): boolean {
  const normCandidate = normalizePath(path.resolve(candidatePath)).replace(/\.(?:ts|tsx|js|jsx|mts|mjs|cjs)$/, '');
  const normIndex = normalizePath(path.join(path.resolve(unitDir), 'index'));
  return normCandidate === normIndex;
}

function hasDomainDeclaration(dir: string): string | null {
  for (const ext of INDEX_EXTENSIONS) {
    const indexPath = path.join(dir, `index${ext}`);
    if (fs.existsSync(indexPath)) {
      const call = extractIdentifierCall(indexPath, 'Domain');
      if (call) return call.name;
    }
  }
  return null;
}

function findDomainDirByName(domainName: string, cwd: string, modulesDir?: string): string | null {
  const roots = [
    modulesDir ? path.resolve(cwd, modulesDir) : null,
    path.resolve(cwd, 'src'),
    path.resolve(cwd),
  ]
    .filter((r): r is string => Boolean(r))
    .filter((r) => fs.existsSync(r));

  for (const root of roots) {
    const direct = path.join(root, domainName);
    if (fs.existsSync(direct) && hasDomainDeclaration(direct) === domainName) {
      return direct;
    }
  }
  return null;
}

function findOwningUnit(
  targetPath: string,
  cwd: string,
  modulesDir?: string,
): { kind: 'module' | 'domain' | 'shared'; dir: string } | null {
  // 1. Check module root (Module())
  const modRoot = findModuleRoot(targetPath, cwd, modulesDir);
  if (modRoot) {
    return { kind: 'module', dir: modRoot };
  }

  // 2. Walk upward for _shared, shared, or Domain()
  const resolvedCwd = path.resolve(cwd);
  let dir = fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()
    ? path.resolve(targetPath)
    : path.dirname(path.resolve(targetPath));

  while (dir.length >= resolvedCwd.length) {
    const base = path.basename(dir);
    if (base === '_shared' || base === 'shared') {
      return { kind: 'shared', dir };
    }
    if (hasDomainDeclaration(dir)) {
      return { kind: 'domain', dir };
    }
    if (dir === resolvedCwd) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return null;
}

/**
 * Resolves an `@`-prefixed specifier to its physical path (when a project tree
 * is present on disk) and verifies whether it targets an internal file of
 * another unit (module, domain, or shared) outside its public `index`.
 */
export function resolvePrivateImportByPhysicalPath(
  specifier: string,
  importerFilePath: string,
  cwd: string = process.cwd(),
  modulesDir?: string,
): { isPrivate: boolean; resolvedPath?: string } | null {
  if (!specifier.startsWith('@')) return null;

  let resolvedTarget: string | null = null;

  // 1. Configured aliases in kerith.config.* (longest base first)
  const configuredAliases = getConfiguredAliasTargets(cwd);
  let bestAlias: { base: string; target: string } | null = null;
  for (const [aliasKey, absTarget] of configuredAliases.entries()) {
    const base = aliasKey.endsWith('/*') ? aliasKey.slice(0, -2) : aliasKey;
    if (specifier === base || specifier.startsWith(`${base}/`)) {
      if (!bestAlias || base.length > bestAlias.base.length) {
        bestAlias = { base, target: absTarget };
      }
    }
  }
  if (bestAlias) {
    const sub = specifier === bestAlias.base ? '' : specifier.slice(bestAlias.base.length + 1);
    resolvedTarget = sub ? path.resolve(bestAlias.target, sub) : path.resolve(bestAlias.target);
  }

  // 2. @modules/<name>(/<subpath>)?
  if (!resolvedTarget && specifier.startsWith('@modules/')) {
    const rest = specifier.slice('@modules/'.length);
    const slashIdx = rest.indexOf('/');
    const modName = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
    const subPath = slashIdx === -1 ? '' : rest.slice(slashIdx + 1);
    const modIndex = findIndexForModuleName(modName, cwd, modulesDir);
    if (modIndex) {
      const modDir = path.dirname(modIndex);
      resolvedTarget = subPath ? path.resolve(modDir, subPath) : modIndex;
    }
  }

  // 3. @shared(/<subpath>)?
  if (!resolvedTarget && (specifier === '@shared' || specifier.startsWith('@shared/'))) {
    const subPath = specifier === '@shared' ? '' : specifier.slice('@shared/'.length);
    const srcShared = path.resolve(cwd, 'src', 'shared');
    const rootShared = path.resolve(cwd, 'shared');
    const sharedDir = fs.existsSync(srcShared) ? srcShared : fs.existsSync(rootShared) ? rootShared : null;
    if (sharedDir) {
      resolvedTarget = subPath ? path.resolve(sharedDir, subPath) : path.join(sharedDir, 'index');
    }
  }

  // 4. @<domain>(/shared)?(/<subpath>)?
  if (!resolvedTarget) {
    const slashIdx = specifier.indexOf('/');
    if (slashIdx > 1) {
      const domainName = specifier.slice(1, slashIdx);
      const rest = specifier.slice(slashIdx + 1);
      const domainDir = findDomainDirByName(domainName, cwd, modulesDir);
      if (domainDir) {
        if (rest === 'shared') {
          resolvedTarget = path.join(domainDir, '_shared', 'index');
        } else if (rest.startsWith('shared/')) {
          resolvedTarget = path.resolve(domainDir, '_shared', rest.slice('shared/'.length));
        } else {
          resolvedTarget = path.resolve(domainDir, rest);
        }
      }
    }
  }

  if (!resolvedTarget) return null;

  // Same-module imports are allowed
  const importerModuleRoot = findModuleRoot(importerFilePath, cwd, modulesDir);
  if (importerModuleRoot && isWithinDir(resolvedTarget, importerModuleRoot)) {
    return { isPrivate: false, resolvedPath: resolvedTarget };
  }

  // Shared internals check (always private unless it's the shared index)
  if (/\/_?shared(?:\/|$)/.test(normalizePath(resolvedTarget))) {
    const sharedMatch = normalizePath(resolvedTarget).match(/^(.*\/_?shared)(?:\/(.*))?$/);
    if (sharedMatch) {
      const sharedDir = sharedMatch[1];
      if (isUnitIndexPath(resolvedTarget, sharedDir)) {
        return { isPrivate: false, resolvedPath: resolvedTarget };
      }
      return { isPrivate: true, resolvedPath: resolvedTarget };
    }
  }

  const owningUnit = findOwningUnit(resolvedTarget, cwd, modulesDir);
  if (!owningUnit) {
    return { isPrivate: false, resolvedPath: resolvedTarget };
  }

  if (isUnitIndexPath(resolvedTarget, owningUnit.dir)) {
    return { isPrivate: false, resolvedPath: resolvedTarget };
  }

  return { isPrivate: true, resolvedPath: resolvedTarget };
}

export function clearDomainCache() {
  domainCache.clear();
}

export function clearSharedAllowedCache() {
  sharedAllowedCache.clear();
}

export function clearModuleImportsCache() {
  moduleImportsCache.clear();
}

export function clearModuleRootCache() {
  moduleRootCache.clear();
}

export function clearActiveAliasesCache() {
  activeAliasesCache.clear();
}

export function clearAllResolverCaches() {
  clearDomainCache();
  clearSharedAllowedCache();
  clearModuleImportsCache();
  clearModuleRootCache();
  clearActiveAliasesCache();
  moduleSharedCache.clear();
  moduleNameCache.clear();
  moduleExportsCache.clear();
}
