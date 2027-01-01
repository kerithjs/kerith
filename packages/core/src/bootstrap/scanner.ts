import fs from 'node:fs';
import path from 'node:path';
import fg from 'fast-glob';
import type { KerithConfig } from '../config/kerith-config.types.js';
import type { LogHandler, SharedEntry } from '../types/index.js';
import { extractMultipleIdentifierCalls, extractTopLevelIdentifier } from '../cli/lib/ast-parser.js';
import { normalizePath } from '../core/utils/paths.js';
import { KerithError } from '../core/errors.js';
import { assertValidModuleName, assertNotReservedName } from '../core/identifiers/validation.js';
import { getRuntimeSeverity } from '../core/severity-table.js';
import type { SeverityOverrides } from '../core/severity-table.js';
import {
  inferDomain as _inferDomain,
  inferParentModule as _inferParentModule,
  type DomainEntry,
  type ModuleEntry,
} from '../core/utils/domain-inference.js';

// ─── Scan result types ─────────────────────────────────────────────────────────

export interface DomainScanEntry {
  name: string;
  dirPath: string;
  indexPath: string;
  options: Record<string, unknown>;
}

export interface ModuleScanEntry {
  name: string;
  dirPath: string;
  indexPath: string;
  domain?: string;
  imports: string[];
  exports: string[];
  shared: string[];
  options: Record<string, unknown>;
  synthetic?: boolean;
}

export interface SubModuleScanEntry {
  name: string;
  dirPath: string;
  indexPath: string;
  parentModule: string;
  domain?: string;
  options: Record<string, unknown>;
}

export interface ScanResult {
  domains: DomainScanEntry[];
  modules: ModuleScanEntry[];
  submodules: SubModuleScanEntry[];
  shared: SharedEntry[];
  sharedIdentifierFindings?: SharedIdentifierFinding[];
}

export interface ScanOptions {
  cwd?: string;
  ignore?: string[];
  log?: LogHandler;
  domainsToScan?: string[];
  strict?: boolean;
  severityOverrides?: SeverityOverrides;
  collectSharedIdentifierFindings?: boolean;
}

export interface SharedIdentifierFinding {
  scope: string;
  type: 'Domain' | 'Module' | 'SubModule';
  name: string;
  file: string;
  line?: number;
  column?: number;
}

// ─── Defaults ────────────────────────────────────────────────────────────────

const DEFAULT_SCAN_IGNORE = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/.git/**',
  '**/*.d.ts',
  '**/*.map',
  '**/.kerith/**',
  '**/coverage/**',
  '**/.next/**',
  '**/.cache/**',
  '**/.nyc_output/**',
  '**/__pycache__/**',
  '**/_shared/**',
] as const;

const INDEX_EXTENSIONS = ['.ts', '.js', '.mts', '.mjs'] as const;

// ─── Path helpers ────────────────────────────────────────────────────────────

function resolveIndexFile(dirPath: string): string | null {
  for (const ext of INDEX_EXTENSIONS) {
    const candidate = path.join(dirPath, `index${ext}`);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function stringArrayOption(value: unknown): string[] {
  return Array.isArray(value) ? (value as string[]) : [];
}

// ─── Hierarchy inference (re-exported from core/utils/domain-inference) ───────

/**
 * Infers which registered domain a file belongs to.
 * Re-exported from `core/utils/domain-inference` to preserve the public
 * contract of this module without introducing a circular dependency.
 */
export function inferDomain(
  filePath: string,
  domains: DomainEntry[],
): string | undefined {
  return _inferDomain(filePath, domains);
}

/**
 * Infers the parent module of a sub-module by walking up its directory tree.
 * Re-exported from `core/utils/domain-inference` to preserve the public
 * contract of this module without introducing a circular dependency.
 */
export function inferParentModule(
  filePath: string,
  modules: ModuleEntry[],
): string | undefined {
  return _inferParentModule(filePath, modules);
}

// ─── Shared detection ────────────────────────────────────────────────────────

/**
 * Detects shared roots by filesystem convention only — no Kerith identifier required.
 * Global `shared/` is checked first; each domain's `_shared/` is checked after domains are known.
 * Missing folders are not an error — the alias simply won't be registered.
 */
async function assertNoKerithIdentifiersInShared(
  sharedPath: string,
  scopeDescription: string,
  findings?: SharedIdentifierFinding[],
): Promise<void> {
  const sharedFiles = await fg('**/*.{ts,js,mts,mjs}', {
    cwd: sharedPath,
    absolute: true,
    onlyFiles: true,
    ignore: ['**/*.d.ts', '**/node_modules/**'],
  });
  const discovered: SharedIdentifierFinding[] = [];
  for (const sharedFile of sharedFiles) {
    const ident = await extractTopLevelIdentifier(sharedFile);
    if (ident && ['Domain', 'Module', 'SubModule'].includes(ident.type)) {
      discovered.push({
        scope: scopeDescription,
        type: ident.type,
        name: ident.name,
        file: sharedFile,
        line: ident.line,
        column: ident.column,
      });
    }
  }
  if (findings) {
    findings.push(...discovered);
    return;
  }
  const [first] = discovered;
  if (first) {
    throw new KerithError(
      'SHARED_CONTAINS_IDENTIFIER',
      `${first.scope} cannot contain Kerith identifier ${first.type}("${first.name}").`,
      `File: ${first.file} — Remove ${first.type}() from shared or move the file outside shared.`,
    );
  }
}

export async function detectGlobalSharedEntry(
  scanRoot: string,
  log?: LogHandler,
  isStrict = false,
  severityOverrides?: SeverityOverrides,
  sharedIdentifierFindings?: SharedIdentifierFinding[],
): Promise<SharedEntry | null> {
  const globalSharedPath = path.join(scanRoot, 'shared');
  try {
    if (fs.existsSync(globalSharedPath) && fs.statSync(globalSharedPath).isDirectory()) {
      // SHG-039: Module(), Domain(), or SubModule() inside global shared is an error (SHARED_CONTAINS_IDENTIFIER).
      await assertNoKerithIdentifiersInShared(
        globalSharedPath,
        'Global shared directory',
        sharedIdentifierFindings,
      );

      // SHG-018b: Global shared must have an index file (index.ts, index.js, index.mts, or index.mjs).
      const globalSharedIndex = resolveIndexFile(globalSharedPath);
      if (!globalSharedIndex) {
        const sev = getRuntimeSeverity('SHARED_MISSING_INDEX', isStrict, severityOverrides);
        if (sev === 'error') {
          throw new KerithError(
            'SHARED_MISSING_INDEX',
            `Global shared directory is missing an index file (index.ts, index.js, index.mts, or index.mjs).`,
            `Create "${path.join(globalSharedPath, 'index.ts')}" or remove the empty shared folder.`,
          );
        }
        if (sev === 'warn') {
          log?.(
            'warn',
            `[SHARED_MISSING_INDEX] Global shared directory is missing an index file. Alias "@shared" will not be registered.`,
            { _module: 'scanner', code: 'SHARED_MISSING_INDEX', path: globalSharedPath },
          );
        }
        return null;
      }

      return {
        type: 'global',
        alias: '@shared',
        path: globalSharedPath,
        indexPath: globalSharedIndex,
      };
    }
  } catch (err) {
    if (err instanceof KerithError) {
      throw err;
    }
    // Ignore — path disappeared between existsSync and statSync (race condition)
  }
  return null;
}

async function detectSharedEntries(
  scanRoot: string,
  domains: DomainScanEntry[],
  log?: LogHandler,
  isStrict = false,
  severityOverrides?: SeverityOverrides,
  sharedIdentifierFindings?: SharedIdentifierFinding[],
): Promise<SharedEntry[]> {
  const shared: SharedEntry[] = [];

  const globalEntry = await detectGlobalSharedEntry(
    scanRoot,
    log,
    isStrict,
    severityOverrides,
    sharedIdentifierFindings,
  );
  if (globalEntry) {
    shared.push(globalEntry);
  }

  for (const domain of domains) {
    const sharedPath = path.join(domain.dirPath, '_shared');
    if (fs.existsSync(sharedPath) && fs.statSync(sharedPath).isDirectory()) {
      // DOM-066: Module(), Domain(), or SubModule() inside _shared is an error (SHARED_CONTAINS_IDENTIFIER).
      await assertNoKerithIdentifiersInShared(
        sharedPath,
        `_shared directory for domain "${domain.name}"`,
        sharedIdentifierFindings,
      );

      // DOM-074: Domain _shared must have an index file (index.ts, index.js, index.mts, index.mjs).
      const sharedIndex = resolveIndexFile(sharedPath);
      if (!sharedIndex) {
        const sev = getRuntimeSeverity('SHARED_MISSING_INDEX', isStrict, severityOverrides);
        if (sev === 'error') {
          throw new KerithError(
            'SHARED_MISSING_INDEX',
            `Domain "${domain.name}" _shared directory is missing an index file (index.ts, index.js, index.mts, or index.mjs).`,
            `Create "${path.join(sharedPath, 'index.ts')}" or remove the empty _shared folder.`,
          );
        }
        if (sev === 'warn') {
          log?.(
            'warn',
            `[SHARED_MISSING_INDEX] Domain "${domain.name}" _shared directory has no index file. Alias "@${domain.name}/shared" will not be registered.`,
            { _module: 'scanner', code: 'SHARED_MISSING_INDEX', domain: domain.name, path: sharedPath },
          );
        }
        continue;
      }

      shared.push({
        type: 'domain-scoped',
        alias: `@${domain.name}/shared`,
        path: sharedPath,
        indexPath: sharedIndex,
        domain: domain.name,
      });
    }
  }

  return shared;
}

// ─── Origin scanner (v2) ─────────────────────────────────────────────────────

export async function scanOrigin(
  originPath: string,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const absoluteOrigin = path.resolve(originPath);
  if (!fs.existsSync(absoluteOrigin)) {
    return {
      modules: [],
      domains: [],
      submodules: [],
      shared: [],
    };
  }

  const ignore = options.ignore ?? [...DEFAULT_SCAN_IGNORE];
  
  let globPatterns: string[];
  if (options.domainsToScan && options.domainsToScan.length > 0) {
    globPatterns = options.domainsToScan.map(domain => {
      if (domain === '__flat__') {
        return path.join(absoluteOrigin, '*', '**', 'index.{ts,js,mts,mjs}').replace(/\\/g, '/');
      }
      return path.join(absoluteOrigin, domain, '**', 'index.{ts,js,mts,mjs}').replace(/\\/g, '/');
    });
  } else {
    globPatterns = [path.join(absoluteOrigin, '**', 'index.{ts,js,mts,mjs}').replace(/\\/g, '/')];
  }

  const indexFiles = await fg(globPatterns, {
    absolute: true,
    cwd: options.cwd ?? process.cwd(),
    ignore,
  });

  const domains: DomainScanEntry[] = [];
  const modules: ModuleScanEntry[] = [];
  const submodules: SubModuleScanEntry[] = [];
  const log = options.log;

  // 1. Parallel I/O
  const parsedFiles = await Promise.all(
    indexFiles.map(async (indexPath) => {
      const calls = await extractMultipleIdentifierCalls(indexPath, ['Domain', 'Module', 'SubModule']);
      return { indexPath, calls };
    })
  );

  // 2. Sequential mutation
  for (const { indexPath, calls } of parsedFiles) {
    if (calls.length === 0) {
      continue;
    }

    // R009: An index file cannot declare both Domain() and Module() simultaneously
    const hasDomainCall = calls.some((c) => c.type === 'Domain');
    const hasModuleCall = calls.some((c) => c.type === 'Module');
    if (hasDomainCall && hasModuleCall) {
      throw new KerithError(
        'INVALID_DECLARATION',
        `Index file "${indexPath}" cannot declare both Domain() and Module() simultaneously.`,
        `Each folder must have a single boundary entity (either Domain() or Module()).`,
      );
    }

    const identifier = calls[0]; // First one in source order is the primary identity
    const dirPath = path.dirname(indexPath);

    switch (identifier.type) {
      case 'Domain':
        assertNotReservedName(identifier.name, 'Domain');
        domains.push({
          name: identifier.name,
          dirPath,
          indexPath,
          options: identifier.options,
        });
        break;
      case 'Module': {
        modules.push({
          name: identifier.name,
          dirPath,
          indexPath,
          imports: stringArrayOption(identifier.options.imports),
          exports: stringArrayOption(identifier.options.exports),
          shared: stringArrayOption(identifier.options.shared),
          options: identifier.options,
        });
        break;
      }
      case 'SubModule':
        submodules.push({
          name: identifier.name,
          dirPath,
          indexPath,
          parentModule: '',
          options: identifier.options,
        });
        break;
    }
  }

  // DOM-034: A domain cannot be nested inside another domain's folder.
  for (let i = 0; i < domains.length; i++) {
    const normA = normalizePath(domains[i].dirPath);
    for (let j = i + 1; j < domains.length; j++) {
      const normB = normalizePath(domains[j].dirPath);
      if (normA === normB) continue;
      if (normA.startsWith(`${normB}/`) || normB.startsWith(`${normA}/`)) {
        throw new KerithError(
          'DOMAIN_NESTED',
          `Domain "${domains[i].name}" cannot be nested inside another domain ("${domains[j].name}").`,
          `Path "${domains[i].dirPath}" overlaps with "${domains[j].dirPath}". Move the domain outside.`,
        );
      }
    }
  }

  for (const mod of modules) {
    assertValidModuleName(mod.name);
    if (domains.some((d) => d.name === mod.name)) {
      throw new KerithError(
        'RESERVED_NAME',
        `Module name "${mod.name}" conflicts with an existing domain of the same name.`,
        `Rename module "${mod.name}" or the domain "${mod.name}".`,
      );
    }
    mod.domain = inferDomain(mod.indexPath, domains);
  }

  // R010: A module cannot be placed inside another module's folder, except under `submodules/`.
  // DOM-034: A domain cannot be nested inside another domain's folder.
  for (let i = 0; i < domains.length; i++) {
    const normA = normalizePath(domains[i].dirPath);
    for (let j = i + 1; j < domains.length; j++) {
      const normB = normalizePath(domains[j].dirPath);
      if (normA === normB) continue;
      if (normA.startsWith(`${normB}/`) || normB.startsWith(`${normA}/`)) {
        throw new KerithError(
          'DOMAIN_NESTED',
          `Domain "${domains[i].name}" cannot be nested inside another domain ("${domains[j].name}").`,
          `Path "${domains[i].dirPath}" overlaps with "${domains[j].dirPath}". Move the domain outside.`,
        );
      }
    }
  }

  for (const mod of modules) {
    const modDir = normalizePath(mod.dirPath);
    for (const other of modules) {
      if (mod === other) continue;
      const otherDir = normalizePath(other.dirPath);
      if (modDir.startsWith(`${otherDir}/`)) {
        const rel = modDir.slice(otherDir.length + 1);
        if (!rel.startsWith('submodules/')) {
          throw new KerithError(
            'SUBMODULE_OUTSIDE_FOLDER',
            `Module "${mod.name}" cannot be nested inside module "${other.name}" outside "submodules/".`,
            `Path "${mod.dirPath}" is inside "${other.dirPath}". Move it under "submodules/" or outside "${other.name}".`,
          );
        }
      }
    }
  }

  const plainModules = modules.filter(m => !m.domain);
  const domainModules = modules.filter(m => m.domain);

  for (const plain of plainModules) {
    const conflict = domainModules.find(dm => dm.name === plain.name);
    if (conflict) {
      throw new KerithError(
        'MODULE_SPACE_CONFLICT',
        `Module name conflict: "${plain.name}" exists in both flat space ("${plain.dirPath}") and domain space ("${conflict.dirPath}").`,
        `Rename one of the modules or move both into domains.`
      );
    }
  }

  const resolvedSubmodules: SubModuleScanEntry[] = [];
  for (const sub of submodules) {
    const relFromOrigin = normalizePath(path.relative(absoluteOrigin, sub.dirPath));
    const submodulesSegments = relFromOrigin.split('/').filter((seg) => seg === 'submodules').length;
    const normSubDir = normalizePath(sub.dirPath);
    const hasSubModuleAncestor = submodules.some(
      (other) => other !== sub && normSubDir.startsWith(`${normalizePath(other.dirPath)}/`),
    );
    if (submodulesSegments > 1 || hasSubModuleAncestor) {
      throw new KerithError(
        'SUBMODULE_NESTED',
        `SubModule "${sub.name}" cannot be nested inside another SubModule.`,
        `Path "${sub.dirPath}" has an ancestor SubModule or multiple "submodules/" segments.`,
      );
    }

    const parentModule = inferParentModule(sub.indexPath, modules);
    if (!parentModule) {
      log?.(
        'warn',
        `[Kerith] SubModule "${sub.name}" at "${sub.dirPath}" has no parent module — skipped`,
        { _module: 'scanner', name: sub.name, path: sub.dirPath },
      );
      continue;
    }
    sub.parentModule = parentModule;
    sub.domain = inferDomain(sub.indexPath, domains);
    resolvedSubmodules.push(sub);
  }

  const sharedIdentifierFindings = options.collectSharedIdentifierFindings ? [] : undefined;
  const shared = await detectSharedEntries(
    absoluteOrigin,
    domains,
    log,
    Boolean(options.strict),
    options.severityOverrides,
    sharedIdentifierFindings,
  );

  return {
    domains,
    modules,
    submodules: resolvedSubmodules,
    shared,
    sharedIdentifierFindings,
  };
}

// ─── Legacy modules glob (v1.x) ──────────────────────────────────────────────

export async function scanModulesLegacy(
  modulesGlob: string,
  cwd: string,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const ignore = options.ignore ?? [...DEFAULT_SCAN_IGNORE];
  const globPattern = modulesGlob.replace(/\\/g, '/');

  const moduleDirs = await fg(globPattern, {
    onlyDirectories: true,
    absolute: true,
    cwd,
    ignore,
  });

  moduleDirs.sort();

  const modules: ModuleScanEntry[] = [];

  for (const dirPath of moduleDirs) {
    const indexPath = resolveIndexFile(dirPath);
    if (!indexPath) {
      throw new KerithError(
        'MODULE_NOT_FOUND',
        `No index.ts or index.js found for module. A module directory must have an index file mapping its dependencies.`,
        `Directory: ${dirPath}`,
      );
    }

    const identifier = await extractTopLevelIdentifier(indexPath);
    if (identifier?.type === 'Module') {
      modules.push({
        name: identifier.name,
        dirPath,
        indexPath,
        imports: stringArrayOption(identifier.options.imports),
        exports: stringArrayOption(identifier.options.exports),
        shared: stringArrayOption(identifier.options.shared),
        options: identifier.options,
      });
    } else {
      modules.push({
        name: path.basename(dirPath),
        dirPath,
        indexPath,
        imports: [],
        exports: [],
        shared: [],
        options: {},
        synthetic: true,
      });
    }
  }

  const modulesBase = globPattern.split('*')[0].replace(/\/$/, '');
  const scanRoot = path.resolve(cwd, path.dirname(modulesBase) || modulesBase);
  const sharedIdentifierFindings = options.collectSharedIdentifierFindings ? [] : undefined;
  const shared = await detectSharedEntries(
    scanRoot,
    [],
    options.log,
    Boolean(options.strict),
    options.severityOverrides,
    sharedIdentifierFindings,
  );

  return {
    domains: [],
    modules,
    submodules: [],
    shared,
    sharedIdentifierFindings,
  };
}

// ─── Config entry point (bootstrap) ──────────────────────────────────────────

/**
 * Scans the project filesystem according to `kerith.config`.
 * Does not touch the registry — returns structured discovery data only.
 */
export async function scanFromConfig(
  config: KerithConfig,
  cwd: string,
  log?: LogHandler,
  domainsToScan?: string[],
  severityOverrides?: SeverityOverrides,
  scanOptions: Pick<ScanOptions, 'collectSharedIdentifierFindings'> = {},
): Promise<ScanResult> {
  const options: ScanOptions = {
    cwd,
    log,
    domainsToScan,
    strict: Boolean(config.strict),
    severityOverrides,
    collectSharedIdentifierFindings: scanOptions.collectSharedIdentifierFindings,
  };

  if (config.origin) {
    const originPath = path.resolve(cwd, config.origin);
    return scanOrigin(originPath, options);
  }

  if (config.modules) {
    return scanModulesLegacy(config.modules, cwd, options);
  }

  return {
    domains: [],
    modules: [],
    submodules: [],
    shared: [],
  };
}

/**
 * Maps scan modules to the shape consumed by the bootstrap pipeline.
 */
export function scanModulesToResolved(
  scan: ScanResult,
): { name: string; dirPath: string; indexPath: string; domain?: string }[] {
  return scan.modules.map((mod) => ({
    name: mod.name,
    dirPath: mod.dirPath,
    indexPath: mod.indexPath,
    domain: mod.domain,
  }));
}
