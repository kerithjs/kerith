import path from 'node:path';
import { getActiveRegistry } from '../registry.js';
import { getModuleCallerInfo } from '../caller.js';
import { KerithError } from '../errors.js';
import { normalizePath } from '../utils/paths.js';
import { buildSubModuleQualifiedName } from '../registry.js';
import {
  inferDomain,
  inferParentModule,
  type DomainEntry,
  type ModuleEntry,
} from '../utils/domain-inference.js';
import type { SubModuleOptions } from '../types/hierarchy.js';
import { assertCalledFromIndex, assertNameMatchesFolder, assertValidSubModuleName } from './validation.js';

function toDomainEntries(
  domains: { name: string; path: string }[],
): DomainEntry[] {
  return domains.map((d) => ({ name: d.name, dirPath: d.path }));
}

function toModuleEntries(
  modules: { name: string; path: string }[],
): ModuleEntry[] {
  return modules.map((m) => ({ name: m.name, dirPath: m.path }));
}

/**
 * Declares a Kerith sub-module. Parent module and domain are inferred from the path.
 * Must be called from the sub-module's index file.
 */
export function SubModule(name: string, options: SubModuleOptions = {}): void {
  if (typeof name !== 'string') {
    throw new TypeError(`SubModule name must be a string, received ${typeof name}`);
  }

  if (options && typeof options === 'object') {
    const rawOpts = options as Record<string, unknown>;
    if ('imports' in rawOpts || 'exports' in rawOpts) {
      throw new KerithError(
        'INVALID_SUBMODULE_DECLARATION',
        `SubModule("${name}") cannot declare "imports" or "exports"; only "description" is allowed.`,
        `Remove "imports" / "exports" from SubModule("${name}"). Dependencies are inherited from the parent Module().`,
      );
    }
  }

  assertValidSubModuleName(name);

  const { filePath: indexPath, dirPath } = getModuleCallerInfo('SubModule()');

  assertNameMatchesFolder(name, dirPath, 'INVALID_SUBMODULE_DECLARATION', 'SubModule');
  assertCalledFromIndex(indexPath, 'INVALID_SUBMODULE_DECLARATION', 'SubModule');

  const registry = getActiveRegistry();
  const normalizedDir = normalizePath(dirPath);
  const parentDir = normalizePath(path.dirname(dirPath));

  if (
    registry.isSubModulePath(parentDir) ||
    registry.getAllSubModules().some((s) => normalizedDir.startsWith(`${normalizePath(s.path)}/`))
  ) {
    throw new KerithError(
      'SUBMODULE_NESTED',
      `SubModule '${name}' cannot contain nested SubModules`,
      `Path: ${dirPath}`,
    );
  }

  const domainEntries = toDomainEntries(registry.getAllDomains());
  const registeredModules = registry.getAllModules();
  const moduleEntries = toModuleEntries(
    registeredModules
      .map((m) => {
        const raw = registry.getRawModule(m.name, m.domain);
        if (!raw) return null;
        return { name: m.name, path: raw.path };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null),
  );

  const parentModule = inferParentModule(indexPath, moduleEntries);
  if (!parentModule) {
    throw new KerithError(
      'PARENT_MODULE_NOT_FOUND',
      `SubModule '${name}' has no parent module in the registry.`,
      `Register the parent module before calling SubModule(). Path: ${dirPath}`,
    );
  }

  const parentModuleEntry = moduleEntries.find((m) => m.name === parentModule);
  const expectedSubmodulesRoot = parentModuleEntry
    ? normalizePath(path.join(parentModuleEntry.dirPath, 'submodules'))
    : '';
  const relFromParent = parentModuleEntry
    ? normalizePath(path.relative(parentModuleEntry.dirPath, dirPath))
    : '';
  if (relFromParent.split('/').filter((seg) => seg === 'submodules').length > 1) {
    throw new KerithError(
      'SUBMODULE_NESTED',
      `SubModule '${name}' cannot contain nested SubModules`,
      `Path: ${dirPath}`,
    );
  }
  if (path.basename(parentDir) !== 'submodules' || parentDir !== expectedSubmodulesRoot) {
    throw new KerithError(
      'SUBMODULE_OUTSIDE_FOLDER',
      `SubModule "${name}" must live directly under "${parentModule}/submodules/${name}/".`,
      `Move "${dirPath}" into "${parentModuleEntry?.dirPath ?? parentModule}/submodules/${name}".`,
    );
  }

  const domain = inferDomain(indexPath, domainEntries);
  const qualifiedName = buildSubModuleQualifiedName(name, parentModule, domain);

  if (registry.hasSubModule(qualifiedName)) {
    const existing = registry
      .getAllSubModules()
      .find((s) => s.name === name && normalizePath(s.path) === normalizePath(dirPath));
    if (existing) {
      return;
    }
  }

  registry.registerSubModule({
    name,
    path: dirPath,
    parentModule,
    domain,
    description: options.description,
  });
}
