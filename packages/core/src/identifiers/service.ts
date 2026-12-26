import { getActiveRegistry } from '../core/registry.js';
import { getFileCallerInfo } from '../core/caller.js';
import { resolveFileIdentifierScope } from './_scope.js';
import type { ServiceOptions } from '../types/index.js';

/**
 * Declares a file as a named service and registers it in the Kerith registry.
 *
 * The `module` and `domain` fields are inferred from the owning module in the
 * registry when not provided explicitly, falling back to the parent folder name.
 *
 * @param name    - Unique service name within the module scope (e.g. 'UserService').
 * @param options - Optional configuration: module/domain override and description.
 */
export function Service(name: string, options: ServiceOptions = {}): void {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new TypeError(`Service name must be a non-empty string, received ${typeof name}`);
  }

  const { filePath } = getFileCallerInfo('Service()');
  const { module, domain } = resolveFileIdentifierScope(filePath, options.module, options.domain);

  getActiveRegistry().registerFileMetadata({
    name,
    path: filePath,
    type: 'service',
    module,
    domain,
    description: options.description,
  });
}
