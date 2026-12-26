import { getActiveRegistry } from '../core/registry.js';
import { getFileCallerInfo } from '../core/caller.js';
import { resolveFileIdentifierScope } from './_scope.js';
import type { RepositoryOptions } from '../types/index.js';

/**
 * Declares a file as a named repository and registers it in the Kerith registry.
 *
 * The `module` and `domain` fields are inferred from the owning module in the
 * registry when not provided explicitly, falling back to the parent folder name.
 *
 * @param name    - Unique repository name within the module scope (e.g. 'UserRepository').
 * @param options - Optional configuration: module/domain override, description, and data source type.
 */
export function Repository(name: string, options: RepositoryOptions = {}): void {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new TypeError(`Repository name must be a non-empty string, received ${typeof name}`);
  }

  const { filePath } = getFileCallerInfo('Repository()');
  const { module, domain } = resolveFileIdentifierScope(filePath, options.module, options.domain);

  getActiveRegistry().registerFileMetadata({
    name,
    path: filePath,
    type: 'repository',
    module,
    domain,
    description: options.description,
    source: options.source,
  });
}
