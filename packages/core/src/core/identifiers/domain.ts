import { getActiveRegistry } from '../registry.js';
import { getModuleCallerInfo } from '../caller.js';
import { normalizePath } from '../utils/paths.js';
import { KerithError } from '../errors.js';
import { defaultLogHandler } from '../logger.js';
import type { DomainOptions } from '../types/hierarchy.js';
import { assertCalledFromIndex, assertNameMatchesFolder, assertValidDomainName } from './validation.js';

const ALLOWED_DOMAIN_OPTIONS = new Set(['exports', 'description']);
const FORBIDDEN_DOMAIN_OPTIONS = new Set(['imports', 'shared', 'domain']);
const DEPRECATED_DOMAIN_OPTIONS = new Set(['modules', 'subModules']);

function validateDomainOptions<D extends string>(name: D, options: DomainOptions<D>): void {
  if (!options || typeof options !== 'object') return;
  for (const key of Object.keys(options)) {
    if (ALLOWED_DOMAIN_OPTIONS.has(key)) continue;

    if (FORBIDDEN_DOMAIN_OPTIONS.has(key)) {
      throw new KerithError(
        'UNKNOWN_OPTION',
        `Option "${key}" is not allowed in Domain("${name}").`,
        `Domain() only accepts "exports" and "description". Remove "${key}".`,
      );
    }

    if (DEPRECATED_DOMAIN_OPTIONS.has(key)) {
      defaultLogHandler(
        'warn',
        `[UNKNOWN_OPTION] Deprecated option "${key}" in Domain("${name}") has no runtime effect and will be removed.`,
        { _module: 'domain', domain: name, option: key },
      );
      continue;
    }

    defaultLogHandler(
      'warn',
      `[UNKNOWN_OPTION] Unknown option "${key}" in Domain("${name}"). Allowed options: exports, description.`,
      { _module: 'domain', domain: name, option: key },
    );
  }
}

/**
 * Declares a Kerith domain (semantic marker). Hierarchy is inferred from the filesystem.
 * Must be called from the domain's index file.
 */
export function Domain<D extends string = string>(name: D, options: DomainOptions<D> = {}): void {
  if (typeof name !== 'string') {
    throw new TypeError(`Domain name must be a string, received ${typeof name}`);
  }

  assertValidDomainName(name);
  validateDomainOptions(name, options);

  const { filePath: indexPath, dirPath } = getModuleCallerInfo('Domain()');

  assertNameMatchesFolder(name, dirPath, 'INVALID_DOMAIN_DECLARATION', 'Domain');
  assertCalledFromIndex(indexPath, 'INVALID_DOMAIN_DECLARATION', 'Domain');

  const domainExports = Array.isArray(options.exports)
    ? (options.exports as unknown[]).filter((entry): entry is string => typeof entry === 'string')
    : undefined;

  const normalizedDir = normalizePath(dirPath);
  const registry = getActiveRegistry();

  // R009: A folder/index cannot declare both Domain() and Module()
  if (registry.getModuleByPath(dirPath)) {
    throw new KerithError(
      'INVALID_DECLARATION',
      `Domain "${name}" cannot be declared in the same folder as an existing Module().`,
      `Path: ${dirPath}. A folder can only declare a single architectural boundary entity.`,
    );
  }
  const existing = registry.getDomain(name);
  if (existing && normalizePath(existing.path) === normalizedDir) {
    if (domainExports !== undefined) {
      existing.exports = domainExports;
    }
    return;
  }

  // DOM-034: A domain cannot be nested inside another domain's folder.
  for (const other of registry.getAllDomains()) {
    const otherDir = normalizePath(other.path);
    if (otherDir === normalizedDir) continue;
    if (normalizedDir.startsWith(`${otherDir}/`) || otherDir.startsWith(`${normalizedDir}/`)) {
      throw new KerithError(
        'DOMAIN_NESTED',
        `Domain "${name}" cannot be nested inside another domain ("${other.name}").`,
        `Path "${dirPath}" overlaps with "${other.path}". Move the domain outside.`,
      );
    }
  }

  registry.registerDomain({
    name,
    path: dirPath,
    exports: domainExports,
    description: options.description,
    registeredAt: new Date().toISOString(),
  });
}
