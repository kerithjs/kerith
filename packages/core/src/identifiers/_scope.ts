import path from 'node:path';
import { getActiveRegistry } from '../core/registry.js';
import { normalizePath } from '../core/utils/paths.js';

function isWithinDir(filePath: string, dirPath: string): boolean {
  const normFile = normalizePath(path.resolve(filePath));
  const normDir = normalizePath(path.resolve(dirPath));
  return normFile === normDir || normFile.startsWith(`${normDir}/`);
}

/**
 * Resolves the owning `{ module, domain }` for a file-level identifier
 * (`Service`, `Repository`, `Schema`) from the active registry by file path,
 * falling back to the parent directory name when no module owns the path.
 */
export function resolveFileIdentifierScope(
  filePath: string,
  explicitModule?: string,
  explicitDomain?: string,
): { module: string; domain?: string } {
  const registry = getActiveRegistry();

  const matchingModules = registry
    .getAllModules()
    .filter((mod) => isWithinDir(filePath, mod.path))
    .sort((a, b) => normalizePath(b.path).length - normalizePath(a.path).length);
  const ownerModule = matchingModules[0];

  const matchingDomains = registry
    .getAllDomains()
    .filter((dom) => isWithinDir(filePath, dom.path))
    .sort((a, b) => normalizePath(b.path).length - normalizePath(a.path).length);
  const ownerDomain = matchingDomains[0];

  return {
    module: explicitModule ?? ownerModule?.name ?? path.basename(path.dirname(filePath)),
    domain: explicitDomain ?? ownerModule?.domain ?? ownerDomain?.name,
  };
}
