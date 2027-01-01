import path from 'node:path';
import { getAliasCache } from './cache.js';
import { registryContext } from '../core/registry.js';
import type { GetAliasesOptions } from '../types/index.js';
import { defaultLogHandler } from '../core/logger.js';

let hasWarnedVirtualAlias = false;

function isStructuralAliasFallback(alias: string): boolean {
  return (
    alias.startsWith('@modules/') ||
    alias === '@shared' ||
    /^@[^/]+\/shared$/.test(alias)
  );
}

/**
 * Resets the virtual alias exclusion warning flag.
 * Used primarily for testing.
 * @internal
 */
export function _resetWarnedVirtualAlias(): void {
  hasWarnedVirtualAlias = false;
}

export async function getAliases(options: GetAliasesOptions = {}): Promise<Record<string, string>> {
  const includeConfigAliases = options.includeConfigAliases ?? options.includeFolders ?? true;
  const absolute = options.absolute ?? false;

  const activeRegistry = registryContext.getStore();
  const allAliases = getAliasCache();
  const result: Record<string, string> = {};
  const cwd = process.cwd();
  
  for (const [alias, target] of Object.entries(allAliases)) {
    if (target.startsWith('kerith-alias:')) {
      if (!hasWarnedVirtualAlias) {
        defaultLogHandler(
          'warn',
          `[kerith] Virtual alias "${alias}" (${target}) excluded from getAliases(). Virtual aliases resolve to runtime instances and cannot be bundled as static file paths.`,
          { _module: 'alias', alias },
        );
        hasWarnedVirtualAlias = true;
      }
      continue;
    }

    if (!includeConfigAliases) {
      const isConfig = activeRegistry
        ? activeRegistry.isConfigAlias(alias)
        : !isStructuralAliasFallback(alias);
      if (isConfig) {
        continue;
      }
    }
    
    let resolvedPath: string;
    
    if (absolute) {
      resolvedPath = path.isAbsolute(target) ? target : path.resolve(cwd, target);
      // Extra step if it's a @modules to point to index specifically (optional, but often useful for bundlers resolving dynamic exports)
      // Actually, we maintain exactly what is stored!
    } else {
      resolvedPath = path.isAbsolute(target) ? path.relative(cwd, target) : target;
      
      // Ensure positive POSIX formatting for bundlers
      resolvedPath = resolvedPath.replace(/\\/g, '/');
      if (!resolvedPath.startsWith('.') && !resolvedPath.startsWith('/')) {
        resolvedPath = './' + resolvedPath;
      }
    }
    
    result[alias] = resolvedPath;
  }
  
  return result;
}
