import fs from 'node:fs';
import path from 'node:path';
import { getActiveRegistry } from '../registry.js';
import { getModuleCallerInfo } from '../caller.js';
import { generateModuleId } from '../../nits/nits-id.js';
import { normalizePath } from '../utils/paths.js';
import { inferDomain, type DomainEntry } from '../utils/domain-inference.js';
import type { ModuleOptions } from '../types/hierarchy.js';
import { KerithError, type KerithErrorCode } from '../errors.js';
import { defaultLogHandler } from '../logger.js';
import { assertCalledFromIndex, assertNameMatchesFolder, assertValidModuleName } from './validation.js';

const SIMPLE_IMPORT_NAME_REGEX = /^[a-zA-Z0-9_-]+$/;
const DOMAIN_FACADE_IMPORT_REGEX = /^@[a-z0-9-]+$/;

const KNOWN_MODULE_OPTIONS = new Set(['imports', 'exports', 'shared', 'description']);

function toDomainEntries(
  domains: { name: string; path: string }[],
): DomainEntry[] {
  return domains.map((d) => ({
    name: d.name,
    dirPath: d.path,
  }));
}

function assertUniqueArrayEntries(
  entries: string[] | undefined,
  field: 'imports' | 'exports' | 'shared',
  code: KerithErrorCode,
  moduleName: string,
): void {
  if (!Array.isArray(entries)) return;
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry)) {
      throw new KerithError(
        code,
        `Duplicate entry "${entry}" in Module("${moduleName}") ${field}[].`,
        `Remove the duplicate "${entry}" from ${field}[] in "${moduleName}".`,
      );
    }
    seen.add(entry);
  }
}

function warnUnknownModuleOptions<N extends string>(
  moduleName: N,
  options: ModuleOptions<N>,
): void {
  if (!options || typeof options !== 'object') return;
  for (const key of Object.keys(options)) {
    if (!KNOWN_MODULE_OPTIONS.has(key)) {
      defaultLogHandler(
        'warn',
        `[UNKNOWN_MODULE_OPTION] Unknown option "${key}" in Module("${moduleName}"). Allowed options: ${[...KNOWN_MODULE_OPTIONS].join(', ')}.`,
        { _module: 'module', moduleName, option: key },
      );
    }
  }
}

/**
 * Declares a Kerith module and registers its options in the application registry.
 * Must be called from the module's index file.
 */
export function Module<N extends string = string>(name: N, options: ModuleOptions<N> = {}): void {
  if (typeof name !== 'string') {
    throw new TypeError(`Module name must be a string, received ${typeof name}`);
  }

  assertValidModuleName(name);

  warnUnknownModuleOptions(name, options);
  assertUniqueArrayEntries(options.imports, 'imports', 'DUPLICATE_MODULE_IMPORT', name);
  assertUniqueArrayEntries(options.exports, 'exports', 'DUPLICATE_MODULE_EXPORT', name);
  assertUniqueArrayEntries(options.shared, 'shared', 'DUPLICATE_MODULE_SHARED', name);

  const { filePath: indexPath, dirPath } = getModuleCallerInfo('Module()');

  assertNameMatchesFolder(name, dirPath, 'INVALID_MODULE_DECLARATION', 'Module');
  assertCalledFromIndex(indexPath, 'INVALID_MODULE_DECLARATION', 'Module');

  const registry = getActiveRegistry();
  const normalizedDir = normalizePath(dirPath);

  // R009: A folder/index cannot declare both Module() and Domain()
  if (registry.getAllDomains().some((d) => normalizePath(d.path) === normalizedDir)) {
    throw new KerithError(
      'INVALID_DECLARATION',
      `Module "${name}" cannot be declared in the same folder as an existing Domain().`,
      `Path: ${dirPath}. A folder can only declare a single architectural boundary entity.`,
    );
  }

  // R087: A module name cannot collide with an existing domain name.
  if (registry.getAllDomains().some((d) => d.name === name)) {
    throw new KerithError(
      'RESERVED_NAME',
      `Module name "${name}" conflicts with an existing domain of the same name.`,
      `Rename module "${name}" or the domain "${name}".`,
    );
  }

  // R081: A module should not have its own `_shared` folder.
  const moduleSharedDir = path.join(dirPath, '_shared');
  if (fs.existsSync(moduleSharedDir) && fs.statSync(moduleSharedDir).isDirectory()) {
    defaultLogHandler(
      'warn',
      `[MODULE_SHARED_FOLDER] Module "${name}" has its own "_shared" folder at "${moduleSharedDir}". Use domain or global _shared instead.`,
      { _module: 'module', moduleName: name, path: moduleSharedDir },
    );
  }

  // R010: A module cannot be placed inside another module's folder, except under `submodules/`.
  for (const existing of registry.getAllModules()) {
    const existingDir = normalizePath(existing.path);
    if (existingDir === normalizedDir) continue;
    const isChildOutsideSubmodules =
      normalizedDir.startsWith(`${existingDir}/`) &&
      !normalizedDir.slice(existingDir.length + 1).startsWith('submodules/');
    const isParentOfNonSubmodule =
      existingDir.startsWith(`${normalizedDir}/`) &&
      !existingDir.slice(normalizedDir.length + 1).startsWith('submodules/');
    if (isChildOutsideSubmodules || isParentOfNonSubmodule) {
      throw new KerithError(
        'SUBMODULE_OUTSIDE_FOLDER',
        `Module "${name}" cannot be nested inside another module ("${existing.name}") outside "submodules/".`,
        `Path "${dirPath}" overlaps with "${existing.path}". Move it under "submodules/" or outside.`,
      );
    }
  }

  const domain = inferDomain(indexPath, toDomainEntries(registry.getAllDomains()));

  // R054: A module cannot declare itself in its own imports[].
  if (Array.isArray(options.imports)) {
    const selfAliases = new Set([name, `@modules/${name}`]);
    if (domain) {
      selfAliases.add(`@${domain}/${name}`);
    }
    const selfImport = options.imports.find((entry) => selfAliases.has(entry));
    if (selfImport) {
      throw new KerithError(
        'SELF_IMPORT',
        `Module "${name}" cannot declare itself ("${selfImport}") in its own imports[].`,
        `Remove "${selfImport}" from imports[] in Module("${name}").`,
      );
    }

    // AIE-066: A bare domain name cannot be declared in imports[]; use `@<domain>` instead.
    const bareDomain = options.imports.find((entry) => registry.hasDomain(entry));
    if (bareDomain) {
      throw new KerithError(
        'DOMAIN_IN_IMPORTS',
        `Module "${name}" cannot declare bare domain "${bareDomain}" in imports[]. Use "@${bareDomain}" instead.`,
        `Replace "${bareDomain}" with "@${bareDomain}" in Module("${name}") imports[].`,
      );
    }

    const invalidImport = (options.imports as unknown[]).find((entry) => {
      if (typeof entry !== 'string') return true;
      if (entry.trim() === '') return false;
      if (
        entry === '@shared' ||
        entry.startsWith('@shared/') ||
        entry === '_shared' ||
        /^@[a-z0-9-]+\/shared(?:\/.*)?$/.test(entry)
      ) {
        return false;
      }
      return !SIMPLE_IMPORT_NAME_REGEX.test(entry) && !DOMAIN_FACADE_IMPORT_REGEX.test(entry);
    });
    if (invalidImport !== undefined) {
      throw new KerithError(
        'INVALID_MODULE_IMPORT',
        `Module "${name}" cannot declare invalid import "${invalidImport}" in imports[].`,
        `Use a module name or a domain facade such as "@billing"; paths, files, symbols, and alias subpaths are not valid imports[].`,
      );
    }
  }

  const nitsId = registry.getNitsIdForPath(normalizedDir) || generateModuleId();

  registry.registerModule(name, options, dirPath, indexPath, nitsId, domain);
}
