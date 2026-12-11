import { getActiveRegistry } from '../registry.js';
import { getModuleCallerInfo } from '../caller.js';
import { normalizePath } from '../utils/paths.js';
import { KerithError } from '../errors.js';
import type { DomainOptions } from '../types/hierarchy.js';
import { assertCalledFromIndex, assertNameMatchesFolder, assertNotReservedName } from './validation.js';

const ALLOWED_DOMAIN_OPTIONS = new Set(['exports', 'description']);
const FORBIDDEN_DOMAIN_OPTIONS = new Set(['imports', 'shared', 'domain']);
const DEPRECATED_DOMAIN_OPTIONS = new Set(['modules', 'subModules']);

function validateDomainOptions(name: string, options: DomainOptions): void {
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
      console.warn(
        `[UNKNOWN_OPTION] Deprecated option "${key}" in Domain("${name}") has no runtime effect and will be removed.`,
      );
      continue;
    }

    console.warn(
      `[UNKNOWN_OPTION] Unknown option "${key}" in Domain("${name}"). Allowed options: exports, description.`,
    );
  }
}

/**
 * Declares a Kerith domain (semantic marker). Hierarchy is inferred from the filesystem.
 * Must be called from the domain's index file.
 */
export function Domain(name: string, options: DomainOptions = {}): void {
  if (typeof name !== 'string') {
    throw new TypeError(`Domain name must be a string, received ${typeof name}`);
  }

  assertNotReservedName(name, 'Domain');
  validateDomainOptions(name, options);

  const { filePath: indexPath, dirPath } = getModuleCallerInfo('Domain()');

  assertNameMatchesFolder(name, dirPath, 'INVALID_DOMAIN_DECLARATION', 'Domain');
  assertCalledFromIndex(indexPath, 'INVALID_DOMAIN_DECLARATION', 'Domain');

  const domainExports = Array.isArray(options.exports)
    ? options.exports.filter((entry): entry is string => typeof entry === 'string')
    : undefined;

  const registry = getActiveRegistry();
  const existing = registry.getDomain(name);
  if (existing && normalizePath(existing.path) === normalizePath(dirPath)) {
    if (domainExports !== undefined) {
      existing.exports = domainExports;
    }
    return;
  }

  registry.registerDomain({
    name,
    path: dirPath,
    exports: domainExports,
    description: options.description,
    registeredAt: new Date().toISOString(),
  });
}
