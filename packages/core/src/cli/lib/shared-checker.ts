import fs from 'node:fs';
import path from 'node:path';
import fg from 'fast-glob';
import type { ModuleGraph, ModuleNode, SubModuleNode } from './graph-builder.js';
import type { Violation } from './violations.js';
import { ViolationType } from './violations.js';
import { getCheckSeverity } from '../../core/severity-table.js';
import { extractAstImports, extractModuleImports } from './import-scanner.js';
import { extractNonLiteralDynamicImports } from './ast-import-extractor.js';
import { type InternalRegistry, buildModuleKey } from '../../core/registry.js';
import { normalizePath } from '../../core/utils/paths.js';
import { findCircularDependencies } from '../../core/utils/cycle-detector.js';
import {
  buildClassifierIndexFromGraph,
  findSharedBusinessImportTarget,
  type BusinessTargetDir,
} from '../../core/utils/import-classifier.js';

export interface SharedFileNode {
  type: 'shared';
  filePath: string;
  relativePath: string;
  dependencies: string[];
}

export interface SharedFileGraph {
  nodes: SharedFileNode[];
}

function resolveRelativeSharedFile(fromFile: string, specifier: string, sharedFileSet: Set<string>): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.mjs$/, '.mts'),
    base.replace(/\.jsx$/, '.tsx'),
    `${base}.ts`,
    `${base}.js`,
    `${base}.mts`,
    `${base}.mjs`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.js'),
    path.join(base, 'index.mts'),
    path.join(base, 'index.mjs'),
  ];
  for (const candidate of candidates) {
    const norm = normalizePath(path.resolve(candidate));
    if (sharedFileSet.has(norm)) {
      return norm;
    }
  }
  return null;
}

/**
 * SHG-041: Builds a file-level analysis graph for global shared files (`type: 'shared'`),
 * kept separate from `ModuleGraph` so internal shared cycles do not pollute module dependencies.
 */
export function buildSharedFileGraph(sharedDir: string, cwd: string = process.cwd()): SharedFileGraph {
  const files = getModuleFiles(sharedDir).map(f => normalizePath(path.resolve(f)));
  const fileSet = new Set(files);
  const nodes: SharedFileNode[] = [];

  for (const file of files) {
    const astImports = extractAstImports(file);
    const deps = new Set<string>();
    for (const imp of astImports) {
      if (!imp.specifier.startsWith('./') && !imp.specifier.startsWith('../')) continue;
      const target = resolveRelativeSharedFile(file, imp.specifier, fileSet);
      if (target && target !== file) {
        deps.add(target);
      }
    }
    nodes.push({
      type: 'shared',
      filePath: file,
      relativePath: path.relative(cwd, file).replace(/\\/g, '/'),
      dependencies: [...deps],
    });
  }

  return { nodes };
}

/**
 * Checks for shared access violations across the module graph.
 */
export async function checkSharedAccess(
  graph: ModuleGraph,
  registry: InternalRegistry,
  cwd: string = process.cwd(),
  configAliases?: Record<string, string>,
  globalSharedDirHint?: string,
): Promise<Violation[]> {
  const violations: Violation[] = [];

  // Build a map of qualified module key -> node for quick lookup
  const moduleMap = new Map<string, ModuleNode>();
  for (const mod of graph.modules) {
    moduleMap.set(buildModuleKey(mod.name, mod.domain), mod);
  }

  // Build a map of file path -> module node for domain resolution
  const fileToModule = new Map<string, ModuleNode | SubModuleNode>();
  for (const mod of graph.modules) {
    const files = getModuleFiles(mod.dirPath);
    for (const file of files) {
      fileToModule.set(file, mod);
    }
  }
  for (const sub of graph.submodules) {
    const files = getModuleFiles(sub.dirPath);
    for (const file of files) {
      fileToModule.set(file, sub);
    }
  }

  // Get all registered domains
  const domainNames = new Set(graph.domains.map(d => d.name));
  const globalSharedEntry = registry.getShared('@shared');
  const globalSharedDir = globalSharedEntry?.path;
  const normGlobalSharedDir = globalSharedDir ? normalizePath(path.resolve(globalSharedDir)) : null;

  const resolvedConfigAliases = new Map<string, string>();
  if (configAliases) {
    for (const [aliasKey, targetPath] of Object.entries(configAliases)) {
      resolvedConfigAliases.set(aliasKey, path.resolve(cwd, targetPath));
    }
  }

  const findConfigAliasGlobalSharedBypass = (specifier: string): string | null => {
    if (!normGlobalSharedDir || resolvedConfigAliases.size === 0 || !specifier.startsWith('@')) {
      return null;
    }
    for (const [aliasKey, absTarget] of resolvedConfigAliases.entries()) {
      if (aliasKey === '@shared') continue;
      if (specifier !== aliasKey && !specifier.startsWith(`${aliasKey}/`)) continue;
      const subpath = specifier === aliasKey ? '' : specifier.slice(aliasKey.length + 1);
      const resolved = normalizePath(subpath ? path.resolve(absTarget, subpath) : absTarget);
      if (resolved === normGlobalSharedDir || resolved.startsWith(`${normGlobalSharedDir}/`)) {
        return resolved;
      }
    }
    return null;
  };

  const moduleSharedAliases = ['@shared', ...resolvedConfigAliases.keys()];

  // ─── Step A: Detect UNDECLARED_SHARED ───────────────────────────────────────
  for (const mod of graph.modules) {
    const rawModule = registry.getRawModule(mod.name, mod.domain);
    const moduleShared = rawModule?.shared || [];

    // R267 / R269 / R270: Validate shared[] declarations (only exact '@shared', once)
    let seenGlobalShared = false;
    for (const sharedDecl of moduleShared) {
      if (registry.hasModule(sharedDecl, mod.domain)) {
        violations.push({
          type: ViolationType.MODULE_IN_SHARED,
          severity: getCheckSeverity(ViolationType.MODULE_IN_SHARED),
          module: mod.name,
          domain: mod.domain,
          message: `Module "${mod.name}" declares "${sharedDecl}" in shared[] but it is a Kerith module alias.`,
          suggestion: `Move "${sharedDecl}" from shared[] to imports[] in Module("${mod.name}").`,
        });
      } else if (sharedDecl !== '@shared') {
        violations.push({
          type: ViolationType.UNDECLARED_SHARED,
          severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
          module: mod.name,
          domain: mod.domain,
          message: `Module "${mod.name}" declares invalid shared entry "${sharedDecl}"; only exact "@shared" is allowed.`,
          suggestion: `Replace "${sharedDecl}" with "@shared" or remove it from shared[] in Module("${mod.name}").`,
        });
      } else if (seenGlobalShared) {
        violations.push({
          type: ViolationType.UNDECLARED_SHARED,
          severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
          module: mod.name,
          domain: mod.domain,
          message: `Module "${mod.name}" declares "@shared" multiple times in shared[].`,
          suggestion: `Keep a single "@shared" entry in shared[] of Module("${mod.name}").`,
        });
      } else {
        seenGlobalShared = true;
      }
    }

    const _declaredShared = mod.declaredImports.filter(imp => imp.startsWith('@shared'));

    for (const importEntry of rawModule?.imports ?? []) {
      if (
        importEntry === '_shared' ||
        importEntry === '@shared' ||
        importEntry.startsWith('@shared/') ||
        /^@[a-z0-9-]+\/shared(?:\/.*)?$/.test(importEntry)
      ) {
        violations.push({
          type: ViolationType.SHARED_IN_IMPORTS,
          severity: getCheckSeverity(ViolationType.SHARED_IN_IMPORTS),
          module: mod.name,
          domain: mod.domain,
          message: `Module "${mod.name}" declares "${importEntry}" in imports[] but it is a shared alias.`,
          suggestion: `Move "${importEntry}" from imports[] to shared[] in Module("${mod.name}").`,
        });
      }
    }

    const files = getModuleFiles(mod.dirPath);

    for (const file of files) {
      const imports = extractModuleImports(file, moduleSharedAliases);
      for (const imp of imports) {
        if (findConfigAliasGlobalSharedBypass(imp.specifier)) {
          violations.push({
            type: ViolationType.UNDECLARED_SHARED,
            severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
            module: mod.name,
            domain: mod.domain,
            message: `Module "${mod.name}" imports "${imp.specifier}" which bypasses @shared via a configured alias.`,
            suggestion: `Import from "@shared" instead of "${imp.specifier}".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
        } else if (imp.specifier.startsWith('@shared/')) {
          violations.push({
            type: ViolationType.UNDECLARED_SHARED,
            severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
            module: mod.name,
            domain: mod.domain,
            message: `Module "${mod.name}" imports subpath "${imp.specifier}" from @shared, which is not allowed.`,
            suggestion: `Import from "@shared" instead of "${imp.specifier}".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
        } else if (imp.specifier === '@shared') {
          if (!moduleShared.includes('@shared')) {
            violations.push({
              type: ViolationType.UNDECLARED_SHARED,
              severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
              module: mod.name,
              domain: mod.domain,
              message: `Module "${mod.name}" imports from "${imp.specifier}" but does not declare it in shared[].`,
              suggestion: `Add "${imp.specifier}" to shared[] in Module("${mod.name}").`,
              location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
            });
          }
        }
      }
    }
  }

  // ─── Step B: Detect UNUSED_SHARED ───────────────────────────────────────────
  for (const mod of graph.modules) {
    const rawModule = registry.getRawModule(mod.name, mod.domain);
    const moduleShared = rawModule?.shared || [];
    
    if (moduleShared.length === 0) continue;

    const files = getModuleFiles(mod.dirPath);
    const submodules = graph.submodules.filter(s => s.parentModule === mod.name && (s.domain === mod.domain || (!s.domain && !mod.domain)));
    for (const sub of submodules) {
      files.push(...getModuleFiles(sub.dirPath));
    }
    const usedShared = new Set<string>();

    for (const file of files) {
      const imports = extractModuleImports(file, ['@shared']);
      for (const imp of imports) {
        if (imp.specifier.startsWith('@shared')) {
          // Mark which shared entries are used
          for (const sharedDecl of moduleShared) {
            if (imp.specifier === sharedDecl || imp.specifier.startsWith(sharedDecl + '/')) {
              usedShared.add(sharedDecl);
            }
          }
        }
      }
    }

    for (const sharedDecl of moduleShared) {
      if (!usedShared.has(sharedDecl)) {
        violations.push({
          type: ViolationType.UNUSED_SHARED,
          severity: getCheckSeverity(ViolationType.UNUSED_SHARED),
          module: mod.name,
          domain: mod.domain,
          message: `Module "${mod.name}" declares "${sharedDecl}" in shared[] but never imports from it.`,
          suggestion: `Remove "${sharedDecl}" from shared[] in Module("${mod.name}").`,
        });
      }
    }
  }

  // ─── Step C: Detect SHARED_SCOPE_VIOLATION ─────────────────────────────────
  // Scan all files for @{domain}/shared imports
  const allSourceFiles = fg.sync('**/*.{ts,js,mts,mjs}', {
    cwd,
    absolute: true,
    onlyFiles: true,
    ignore: ['**/*.test.*', '**/*.spec.*', '**/*.d.ts', '**/node_modules/**'],
  });

  const domainSharedEntries = registry.getAllShared().filter(e => e.type === 'domain-scoped');
  const findDomainSharedTargetByPath = (resolvedPath: string): { domain: string; alias: string } | null => {
    const normTarget = normalizePath(path.resolve(resolvedPath));
    for (const ds of domainSharedEntries) {
      const normDsDir = normalizePath(path.resolve(ds.path));
      if (normTarget === normDsDir || normTarget.startsWith(`${normDsDir}/`)) {
        return { domain: ds.domain!, alias: ds.alias };
      }
    }
    return null;
  };

  const domainSharedAliases = [...domainNames].map(d => `@${d}/shared`);
  for (const file of allSourceFiles) {
    const modImports = extractModuleImports(file, domainSharedAliases);
    const astImports = extractAstImports(file);
    const seenKeys = new Set<string>();
    const combinedImports = [...modImports, ...astImports].filter((imp) => {
      const key = `${imp.line}:${imp.specifier}`;
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });

    const normFile = normalizePath(path.resolve(file));
    const sourceNode = fileToModule.get(file);
    const sourceDomain = sourceNode?.domain;

    for (const imp of combinedImports) {
      let targetDomain: string | undefined;

      // 1. Literal @<domain>/shared or @<domain>/shared/...
      const match = imp.specifier.match(/^@([^/]+)\/shared(?:\/|$)/);
      if (match && domainNames.has(match[1])) {
        targetDomain = match[1];
      } else if (imp.specifier.startsWith('./') || imp.specifier.startsWith('../')) {
        // 2. Relative path resolving into another domain's _shared (SHD-023)
        const resolved = path.resolve(path.dirname(file), imp.specifier);
        const dsMatch = findDomainSharedTargetByPath(resolved);
        if (dsMatch) {
          const targetDomainDir = graph.domains.find(d => d.name === dsMatch.domain)?.dirPath;
          const normTargetDomainDir = targetDomainDir ? normalizePath(path.resolve(targetDomainDir)) : null;
          const isInsideTargetDomain =
            sourceDomain === dsMatch.domain ||
            (!sourceNode &&
              normTargetDomainDir !== null &&
              (normFile === normTargetDomainDir || normFile.startsWith(`${normTargetDomainDir}/`)));
          if (!isInsideTargetDomain) {
            targetDomain = dsMatch.domain;
          }
        }
      } else if (imp.specifier.startsWith('@') && resolvedConfigAliases.size > 0) {
        // 3. Configured alias resolving into _shared (SHD-023 / SHD-049)
        for (const [aliasKey, absTarget] of resolvedConfigAliases.entries()) {
          if (imp.specifier !== aliasKey && !imp.specifier.startsWith(`${aliasKey}/`)) continue;
          const subpath = imp.specifier === aliasKey ? '' : imp.specifier.slice(aliasKey.length + 1);
          const resolved = subpath ? path.resolve(absTarget, subpath) : absTarget;
          const dsMatch = findDomainSharedTargetByPath(resolved);
          if (dsMatch) {
            if (sourceDomain === dsMatch.domain) {
              violations.push({
                type: ViolationType.PRIVATE_IMPORT,
                severity: getCheckSeverity(ViolationType.PRIVATE_IMPORT),
                module: sourceNode ? sourceNode.name : dsMatch.alias,
                domain: dsMatch.domain,
                message: `Private import detected: configured alias "${imp.specifier}" bypasses "${dsMatch.alias}" index.`,
                suggestion: `Import only the public index: "${dsMatch.alias}".`,
                location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
              });
            } else {
              targetDomain = dsMatch.domain;
            }
            break;
          }
        }
      }

      if (targetDomain && domainNames.has(targetDomain)) {
        if (!sourceNode) {
          const isInsideGlobalShared =
            normGlobalSharedDir !== null &&
            (normFile === normGlobalSharedDir || normFile.startsWith(`${normGlobalSharedDir}/`));
          const targetDomainDir = graph.domains.find(d => d.name === targetDomain)?.dirPath;
          const normTargetDomainDir = targetDomainDir ? normalizePath(path.resolve(targetDomainDir)) : null;
          const isInsideTargetDomain =
            normTargetDomainDir !== null &&
            (normFile === normTargetDomainDir || normFile.startsWith(`${normTargetDomainDir}/`));

          if (isInsideGlobalShared || !isInsideTargetDomain) {
            violations.push({
              type: ViolationType.SHARED_SCOPE_VIOLATION,
              severity: getCheckSeverity(ViolationType.SHARED_SCOPE_VIOLATION),
              module: isInsideGlobalShared ? '@shared' : path.relative(cwd, file).replace(/\\/g, '/'),
              message: `'@${targetDomain}/shared' is only available within the '${targetDomain}' domain.`,
              suggestion: `Move this resource to '@shared' global if it needs to be cross-domain.`,
              location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
            });
          }
          continue;
        }

        // Flat space modules (no domain) cannot access domain-scoped shared
        // Modules from other domains cannot access this domain's shared
        if (sourceDomain !== targetDomain) {
          violations.push({
            type: ViolationType.SHARED_SCOPE_VIOLATION,
            severity: getCheckSeverity(ViolationType.SHARED_SCOPE_VIOLATION),
            module: sourceNode.name,
            domain: sourceNode.domain,
            message: `'@${targetDomain}/shared' is only available within the '${targetDomain}' domain.`,
            suggestion: `Move this resource to '@shared' global if it needs to be cross-domain.`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
        }
      }
    }

    // R284 / R302: Files outside registered modules/submodules (e.g. domain facades, _shared, root entrypoints)
    // still cannot import @shared/* or @<domain>/shared/* subpaths, or reach into shared internals via relative paths.
    if (!fileToModule.has(file)) {
      const astImports = extractAstImports(file);
      const normFile = normalizePath(path.resolve(file));
      const domainSharedEntries = registry.getAllShared().filter(e => e.type === 'domain-scoped');

      for (const imp of astImports) {
        if (imp.specifier.startsWith('@shared/')) {
          violations.push({
            type: ViolationType.UNDECLARED_SHARED,
            severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
            module: '@shared',
            message: `Import subpath "${imp.specifier}" from @shared is not allowed.`,
            suggestion: `Import from "@shared" instead of "${imp.specifier}".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
          continue;
        }

        const domSubMatch = imp.specifier.match(/^@([^/]+)\/shared\/.+$/);
        if (domSubMatch && domainNames.has(domSubMatch[1])) {
          violations.push({
            type: ViolationType.PRIVATE_IMPORT,
            severity: getCheckSeverity(ViolationType.PRIVATE_IMPORT),
            module: `@${domSubMatch[1]}/shared`,
            domain: domSubMatch[1],
            message: `Private import detected: subpath "${imp.specifier}" from "@${domSubMatch[1]}/shared" is not allowed.`,
            suggestion: `Import only the public index: "@${domSubMatch[1]}/shared".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
          continue;
        }

        const isInsideGlobalShared =
          normGlobalSharedDir !== null &&
          (normFile === normGlobalSharedDir || normFile.startsWith(`${normGlobalSharedDir}/`));
        if (!isInsideGlobalShared && findConfigAliasGlobalSharedBypass(imp.specifier)) {
          violations.push({
            type: ViolationType.UNDECLARED_SHARED,
            severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
            module: '@shared',
            message: `Configured alias "${imp.specifier}" targets global shared path and bypasses "@shared" index.`,
            suggestion: `Import from "@shared" instead of "${imp.specifier}".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
          continue;
        }

        if (!imp.specifier.startsWith('./') && !imp.specifier.startsWith('../')) continue;
        const resolved = normalizePath(path.resolve(path.dirname(file), imp.specifier));

        if (normGlobalSharedDir) {
          const isInsideGlobalShared =
            normFile === normGlobalSharedDir || normFile.startsWith(`${normGlobalSharedDir}/`);
          if (
            !isInsideGlobalShared &&
            (resolved === normGlobalSharedDir || resolved.startsWith(`${normGlobalSharedDir}/`))
          ) {
            violations.push({
              type: ViolationType.UNDECLARED_SHARED,
              severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
              module: '@shared',
              message: `Relative import "${imp.specifier}" targets internal global shared path, which is not allowed.`,
              suggestion: 'Import from "@shared" instead of using a relative path into global shared.',
              location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
            });
            continue;
          }
        }

        for (const ds of domainSharedEntries) {
          const normDsDir = normalizePath(path.resolve(ds.path));
          const isInsideDs = normFile === normDsDir || normFile.startsWith(`${normDsDir}/`);
          const targetDomainDir = graph.domains.find(d => d.name === ds.domain)?.dirPath;
          const normTargetDomainDir = targetDomainDir ? normalizePath(path.resolve(targetDomainDir)) : null;
          const isInsideTargetDomain =
            normTargetDomainDir !== null &&
            (normFile === normTargetDomainDir || normFile.startsWith(`${normTargetDomainDir}/`));

          if (!isInsideDs && isInsideTargetDomain && (resolved === normDsDir || resolved.startsWith(`${normDsDir}/`))) {
            violations.push({
              type: ViolationType.PRIVATE_IMPORT,
              severity: getCheckSeverity(ViolationType.PRIVATE_IMPORT),
              module: ds.alias,
              domain: ds.domain,
              message: `Private import detected: relative import "${imp.specifier}" targets internal "${ds.alias}" path.`,
              suggestion: `Import only the public index: "${ds.alias}".`,
              location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
            });
            break;
          }
        }
      }
    }
  }

  // ─── Step C2: Detect SHARED_MISSING_INDEX (DOM-074 / SHG-018b) ────────────
  const globalSharedCandidates = Array.from(
    new Set(
      [
        globalSharedEntry?.path,
        globalSharedDirHint,
        path.join(cwd, 'src', 'shared'),
        path.join(cwd, 'shared'),
      ].filter((p): p is string => Boolean(p)),
    ),
  );
  for (const candidateDir of globalSharedCandidates) {
    try {
      if (!fs.existsSync(candidateDir) || !fs.statSync(candidateDir).isDirectory()) continue;
    } catch {
      continue;
    }
    const hasIndex = ['index.ts', 'index.js', 'index.mts', 'index.mjs'].some((f) =>
      fs.existsSync(path.join(candidateDir, f)),
    );
    if (!hasIndex) {
      violations.push({
        type: ViolationType.SHARED_MISSING_INDEX,
        severity: getCheckSeverity(ViolationType.SHARED_MISSING_INDEX),
        module: '@shared',
        message: `Global shared directory is missing an index file (index.ts, index.js, index.mts, or index.mjs).`,
        suggestion: `Create "${path.join(candidateDir, 'index.ts')}" or remove the empty shared folder.`,
      });
    }
    break;
  }

  for (const domain of graph.domains ?? []) {
    if (!domain.dirPath) continue;
    const sharedDir = path.join(domain.dirPath, '_shared');
    if (!fs.existsSync(sharedDir) || !fs.statSync(sharedDir).isDirectory()) continue;
    const hasIndex = ['index.ts', 'index.js', 'index.mts', 'index.mjs'].some((f) =>
      fs.existsSync(path.join(sharedDir, f)),
    );
    if (!hasIndex) {
      violations.push({
        type: ViolationType.SHARED_MISSING_INDEX,
        severity: getCheckSeverity(ViolationType.SHARED_MISSING_INDEX),
        module: domain.name,
        domain: domain.name,
        message: `Domain "${domain.name}" _shared directory is missing an index file (index.ts, index.js, index.mts, or index.mjs).`,
        suggestion: `Create "${path.join(sharedDir, 'index.ts')}" or remove the empty _shared folder.`,
      });
    }
  }

  // ─── Step D: SubModules inherit from parent ─────────────────────────────────
  for (const sub of graph.submodules) {
    const parentNode = moduleMap.get(buildModuleKey(sub.parentModule, sub.domain));
    if (!parentNode) continue;

    const rawParent = registry.getRawModule(parentNode.name, parentNode.domain);
    const parentShared = rawParent?.shared || [];

    const files = getModuleFiles(sub.dirPath);
    for (const file of files) {
      const imports = extractModuleImports(file, moduleSharedAliases);
      for (const imp of imports) {
        if (findConfigAliasGlobalSharedBypass(imp.specifier)) {
          violations.push({
            type: ViolationType.UNDECLARED_SHARED,
            severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
            module: parentNode.name, // Report on parent, not submodule
            domain: parentNode.domain,
            message: `Module "${parentNode.name}" (parent of submodule "${sub.name}") imports "${imp.specifier}" which bypasses @shared via a configured alias.`,
            suggestion: `Import from "@shared" instead of "${imp.specifier}".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
        } else if (imp.specifier.startsWith('@shared/')) {
          violations.push({
            type: ViolationType.UNDECLARED_SHARED,
            severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
            module: parentNode.name, // Report on parent, not submodule
            domain: parentNode.domain,
            message: `Module "${parentNode.name}" (parent of submodule "${sub.name}") imports subpath "${imp.specifier}" from @shared, which is not allowed.`,
            suggestion: `Import from "@shared" instead of "${imp.specifier}".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
        } else if (imp.specifier === '@shared') {
          const isDeclared = parentShared.includes('@shared');

          if (!isDeclared) {
            violations.push({
              type: ViolationType.UNDECLARED_SHARED,
              severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
              module: parentNode.name, // Report on parent, not submodule
              domain: parentNode.domain,
              message: `Module "${parentNode.name}" (parent of submodule "${sub.name}") imports from "${imp.specifier}" but does not declare it in shared[].`,
              suggestion: `Add "${imp.specifier}" to shared[] in Module("${parentNode.name}").`,
              location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
            });
          }
        }
      }
    }
  }

  // ─── Step E: Detect SHARED_IMPORTS_BUSINESS (R285 / R305) ───────────────────
  const allSharedEntries = registry.getAllShared();
  if (allSharedEntries.length > 0) {
    const classifierIndex = buildClassifierIndexFromGraph(graph);
    const businessDirs: BusinessTargetDir[] = [
      ...(graph.submodules ?? [])
        .filter(s => Boolean(s.dirPath))
        .map(s => ({ label: `submodule "${s.name}"`, dirPath: s.dirPath })),
      ...(graph.modules ?? [])
        .filter(m => Boolean(m.dirPath))
        .map(m => ({ label: `module "${m.name}"`, dirPath: m.dirPath })),
      ...(graph.domains ?? [])
        .filter(d => Boolean(d.dirPath))
        .map(d => ({ label: `domain "${d.name}"`, dirPath: d.dirPath })),
    ].sort((a, b) => b.dirPath.length - a.dirPath.length);

    for (const sharedEntry of allSharedEntries) {
      const sharedFiles = getModuleFiles(sharedEntry.path).filter(f => !fileToModule.has(f));
      const scopeLabel =
        sharedEntry.type === 'global'
          ? 'Global shared'
          : `Domain shared "${sharedEntry.alias}"`;

      for (const file of sharedFiles) {
        const astImports = extractAstImports(file);
        for (const imp of astImports) {
          const targetLabel = findSharedBusinessImportTarget({
            filePath: file,
            specifier: imp.specifier,
            sharedDir: sharedEntry.path,
            classifierIndex,
            businessDirs,
            configuredAliases: resolvedConfigAliases,
            currentSharedAlias: sharedEntry.alias,
          });
          if (targetLabel) {
            violations.push({
              type: ViolationType.SHARED_IMPORTS_BUSINESS,
              severity: getCheckSeverity(ViolationType.SHARED_IMPORTS_BUSINESS),
              module: sharedEntry.alias,
              domain: sharedEntry.domain,
              message: `${scopeLabel} imports business target ${targetLabel} via "${imp.specifier}".`,
              suggestion: `Shared cannot depend on business modules. Move shared contracts into "${sharedEntry.alias}" or invert the dependency.`,
              location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
            });
          }
        }

        // SHG-047: Non-literal dynamic imports cannot evade shared boundaries (warn in check).
        const nonLiteralDynamics = extractNonLiteralDynamicImports(file);
        for (const dyn of nonLiteralDynamics) {
          violations.push({
            type: ViolationType.SHARED_NON_LITERAL_DYNAMIC_IMPORT,
            severity: getCheckSeverity(ViolationType.SHARED_NON_LITERAL_DYNAMIC_IMPORT),
            module: sharedEntry.alias,
            domain: sharedEntry.domain,
            message: `${scopeLabel} uses non-literal dynamic import "import(${dyn.expression})" which cannot be statically verified against shared boundaries.`,
            suggestion: `Use a static string literal in import() or avoid dynamic imports inside "${sharedEntry.alias}".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: dyn.line },
          });
        }
      }
    }
  }

  // ─── Step F: Detect internal cycles in global and domain shared (SHG-041 / SHD-034) ──
  for (const sharedEntry of allSharedEntries) {
    if (!sharedEntry.path || !fs.existsSync(sharedEntry.path)) continue;
    const sharedGraph = buildSharedFileGraph(sharedEntry.path, cwd);
    const depMap = new Map<string, string[]>();
    const pathToRel = new Map<string, string>();
    for (const node of sharedGraph.nodes) {
      depMap.set(node.filePath, node.dependencies);
      pathToRel.set(node.filePath, node.relativePath);
    }
    const scopeLabel = sharedEntry.type === 'global' ? 'global shared' : `domain shared "${sharedEntry.alias}"`;
    for (const cycle of findCircularDependencies(depMap)) {
      const relCycle = cycle.map(p => pathToRel.get(p) ?? p);
      violations.push({
        type: ViolationType.CIRCULAR_DEPENDENCY,
        severity: getCheckSeverity(ViolationType.CIRCULAR_DEPENDENCY),
        module: sharedEntry.alias,
        domain: sharedEntry.domain,
        message: `Circular dependency detected in ${scopeLabel}: ${relCycle.join(' -> ')}`,
        suggestion: 'Break the cycle between shared files by extracting common types or helpers.',
        cycle: relCycle,
      });
    }
  }

  return violations;
}

/** Lists source files under a module directory (excludes tests and declaration files). */
function getModuleFiles(moduleDirPath: string): string[] {
  if (!fs.existsSync(moduleDirPath)) {
    return [];
  }
  try {
    return fg.sync('**/*.{ts,js,mts,mjs}', {
      cwd: moduleDirPath,
      absolute: true,
      onlyFiles: true,
      ignore: ['**/*.test.*', '**/*.spec.*', '**/*.d.ts'],
    });
  } catch {
    return [];
  }
}
