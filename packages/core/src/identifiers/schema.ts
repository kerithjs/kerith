import { getActiveRegistry } from '../core/registry.js';
import { getFileCallerInfo } from '../core/caller.js';
import { resolveFileIdentifierScope } from './_scope.js';
import type { SchemaOptions } from '../types/index.js';

/**
 * Declares a file as a named validation schema and registers it in the Kerith registry.
 *
 * The `module` and `domain` fields are inferred from the owning module in the
 * registry when not provided explicitly, falling back to the parent folder name.
 *
 * @param name    - Unique schema name within the module scope (e.g. 'CreateUserSchema').
 * @param options - Optional configuration: module/domain override, description, and validation library.
 */
export function Schema(name: string, options: SchemaOptions = {}): void {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new TypeError(`Schema name must be a non-empty string, received ${typeof name}`);
  }

  const { filePath } = getFileCallerInfo('Schema()');
  const { module, domain } = resolveFileIdentifierScope(filePath, options.module, options.domain);

  getActiveRegistry().registerFileMetadata({
    name,
    path: filePath,
    type: 'schema',
    module,
    domain,
    description: options.description,
    library: options.library,
  });
}
