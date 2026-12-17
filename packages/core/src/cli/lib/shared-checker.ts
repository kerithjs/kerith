import fs from 'node:fs';
import path from 'node:path';
import fg from 'fast-glob';
import type { ModuleGraph, ModuleNode, SubModuleNode } from './graph-builder.js';
import type { Violation } from './violations.js';
import { ViolationType } from './violations.js';
import { getCheckSeverity } from '../../core/severity-table.js';
import { extractAstImports, extractModuleImports } from './import-scanner.js';
import { type InternalRegistry, buildModuleKey } from '../../core/registry.js';
import { normalizePath } from '../../core/utils/paths.js';
import {
  buildClassifierIndexFromGraph,
  findSharedBusinessImportTarget,
  type BusinessTargetDir,
} from '../../core/utils/import-classifier.js';

/**
 * Checks for shared access violations across the module graph.
 */
export async function checkSharedAccess(
  graph: ModuleGraph,
  registry: InternalRegistry,
  cwd: string = process.cwd(),
  configAliases?: Record<string, string>,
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

  // ─── Step A: Detect UNDECLARED_SHARED ───────────────────────────────────────
  for (const mod of graph.modules) {
    const rawModule = registry.getRawModule(mod.name, mod.domain);
    const moduleShared = rawModule?.shared || [];

    // R267 / R269 / R270: Validate shared[] declarations (only exact '@shared', once)
    let seenGlobalShared = false;
    for (const sharedDecl of moduleShared) {
      if (sharedDecl !== '@shared') {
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
    const files = getModuleFiles(mod.dirPath);

    for (const file of files) {
      const imports = extractModuleImports(file, ['@shared']);
      for (const imp of imports) {
        if (imp.specifier.startsWith('@shared/')) {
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

  const globalSharedEntry = registry.getShared('@shared');
  const globalSharedDir = globalSharedEntry?.path;
  const normGlobalSharedDir = globalSharedDir ? normalizePath(path.resolve(globalSharedDir)) : null;

  for (const file of allSourceFiles) {
    const imports = extractModuleImports(file);
    for (const imp of imports) {
      // Check if it's a domain-scoped shared import
      const match = imp.specifier.match(/^@([^/]+)\/shared/);
      if (match) {
        const targetDomain = match[1];
        
        // Check if it's a registered domain
        if (domainNames.has(targetDomain)) {
          const sourceNode = fileToModule.get(file);
          if (!sourceNode) continue;

          const sourceDomain = sourceNode.domain;
          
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
    }

    // R284: Files outside registered modules/submodules (e.g. domain facades, _shared, root entrypoints)
    // still cannot import @shared/* subpaths or reach into global shared via relative paths.
    if (!fileToModule.has(file)) {
      const sharedSubpathImports = extractModuleImports(file, ['@shared']);
      for (const imp of sharedSubpathImports) {
        if (imp.specifier.startsWith('@shared/')) {
          violations.push({
            type: ViolationType.UNDECLARED_SHARED,
            severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
            module: '@shared',
            message: `Import subpath "${imp.specifier}" from @shared is not allowed.`,
            suggestion: `Import from "@shared" instead of "${imp.specifier}".`,
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
        }
      }

      if (normGlobalSharedDir) {
        const normFile = normalizePath(path.resolve(file));
        const isInsideGlobalShared =
          normFile === normGlobalSharedDir || normFile.startsWith(`${normGlobalSharedDir}/`);
        if (!isInsideGlobalShared) {
          const astImports = extractAstImports(file);
          for (const imp of astImports) {
            if (!imp.specifier.startsWith('./') && !imp.specifier.startsWith('../')) continue;
            const resolved = normalizePath(path.resolve(path.dirname(file), imp.specifier));
            if (resolved === normGlobalSharedDir || resolved.startsWith(`${normGlobalSharedDir}/`)) {
              violations.push({
                type: ViolationType.UNDECLARED_SHARED,
                severity: getCheckSeverity(ViolationType.UNDECLARED_SHARED),
                module: '@shared',
                message: `Relative import "${imp.specifier}" targets internal global shared path, which is not allowed.`,
                suggestion: 'Import from "@shared" instead of using a relative path into global shared.',
                location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
              });
            }
          }
        }
      }
    }
  }

  // ─── Step C2: Detect SHARED_MISSING_INDEX (DOM-074) ───────────────────────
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
      const imports = extractModuleImports(file, ['@shared']);
      for (const imp of imports) {
        if (imp.specifier.startsWith('@shared/')) {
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

  // ─── Step E: Detect SHARED_IMPORTS_BUSINESS (R285) ──────────────────────────
  if (globalSharedDir) {
    const classifierIndex = buildClassifierIndexFromGraph(graph);
    const resolvedConfigAliases = new Map<string, string>();
    if (configAliases) {
      for (const [aliasKey, targetPath] of Object.entries(configAliases)) {
        resolvedConfigAliases.set(aliasKey, path.resolve(cwd, targetPath));
      }
    }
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

    const sharedFiles = getModuleFiles(globalSharedDir).filter(f => !fileToModule.has(f));
    for (const file of sharedFiles) {
      const astImports = extractAstImports(file);
      for (const imp of astImports) {
        const targetLabel = findSharedBusinessImportTarget({
          filePath: file,
          specifier: imp.specifier,
          sharedDir: globalSharedDir,
          classifierIndex,
          businessDirs,
          configuredAliases: resolvedConfigAliases,
        });
        if (targetLabel) {
          violations.push({
            type: ViolationType.SHARED_IMPORTS_BUSINESS,
            severity: getCheckSeverity(ViolationType.SHARED_IMPORTS_BUSINESS),
            module: '@shared',
            message: `Global shared imports business target ${targetLabel} via "${imp.specifier}".`,
            suggestion: 'Global shared cannot depend on business modules. Move shared contracts into @shared or invert the dependency.',
            location: { file: path.relative(cwd, file).replace(/\\/g, '/'), line: imp.line },
          });
        }
      }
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
