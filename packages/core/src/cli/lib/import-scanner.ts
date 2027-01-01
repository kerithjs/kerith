import path from 'node:path';
import type { LogHandler } from '../../types/index.js';
import type { KerithConfig } from '../../config/kerith-config.types.js';
import type { KerithRegistry } from '../../types/index.js';
import { normalizePath } from '../../core/utils/paths.js';
import { ALIAS_CHANNEL_PREFIXES } from '../../aliases/virtual-hooks.js';
import {
  extractAstImports,
  extractAstImportsAsync,
  type ImportedSymbol,
  type ImportKind,
} from './ast-import-extractor.js';

export type {
  ImportedSymbol,
  ImportKind,
  AstImportRecord,
} from './ast-import-extractor.js';
export {
  extractAstImports,
  extractAstImportsAsync,
  extractAstImportsFromCode,
} from './ast-import-extractor.js';

export interface ImportFound {
  specifier: string;
  line: number;
  column?: number;
  file: string;
  symbols?: ImportedSymbol[];
  isTypeOnly?: boolean;
  isDynamic?: boolean;
  isRequire?: boolean;
  isExportStar?: boolean;
  isDefault?: boolean;
  kind?: ImportKind;
}

/**
 * Strips comments from source code while preserving line count.
 *
 * Uses a state machine to handle:
 *   - `//` line comments
 *   - `/* ... *\/` block comments (including multi-line JSDoc)
 *   - single-quoted, double-quoted, and template-literal strings
 *     (so `'http://x'` or `'**\/*.ts'` never trigger false comment stripping)
 *   - escape sequences inside strings (`\'`, `\"`, `` \` ``)
 *
 * Each comment character is replaced with a space, **except `\n`**, so that
 * line-number calculations derived from `code.split('\n')` remain accurate.
 *
 * Known limitation: regex literals are not tracked. An AST-based
 * stripper (B7) is the definitive fix for that edge case.
 */
export function stripComments(code: string): string {
  type State =
    | 'code'
    | 'lineComment'
    | 'blockComment'
    | 'singleStr'
    | 'doubleStr'
    | 'templateStr';

  let state: State = 'code';
  const out = code.split('');
  const len = code.length;

  for (let i = 0; i < len; i++) {
    const ch = code[i];
    const next = code[i + 1];

    switch (state) {
      case 'code':
        if (ch === '/' && next === '/') {
          state = 'lineComment';
          out[i] = ' ';
        } else if (ch === '/' && next === '*') {
          state = 'blockComment';
          out[i] = ' ';
        } else if (ch === "'") {
          state = 'singleStr';
        } else if (ch === '"') {
          state = 'doubleStr';
        } else if (ch === '`') {
          state = 'templateStr';
        }
        break;

      case 'lineComment':
        if (ch === '\n') {
          state = 'code';
          // keep the newline so line numbers are preserved
        } else {
          out[i] = ' ';
        }
        break;

      case 'blockComment':
        if (ch === '*' && next === '/') {
          out[i] = ' ';
          out[i + 1] = ' ';
          i++; // skip '/'
          state = 'code';
        } else if (ch !== '\n') {
          out[i] = ' ';
        }
        break;

      case 'singleStr':
        if (ch === '\\') {
          i++; // skip escaped char
        } else if (ch === "'") {
          state = 'code';
        }
        break;

      case 'doubleStr':
        if (ch === '\\') {
          i++;
        } else if (ch === '"') {
          state = 'code';
        }
        break;

      case 'templateStr':
        if (ch === '\\') {
          i++;
        } else if (ch === '`') {
          state = 'code';
        }
        break;
    }
  }

  return out.join('');
}

const DEFAULT_ACTIVE_ALIASES = ['@modules'] as const;

/**
 * Returns bare alias keys registered in the runtime (excludes `/*` wildcard entries).
 * Falls back to `@modules` when the registry has no aliases yet.
 */
export function getRegisteredAliases(registry: KerithRegistry): string[] {
  const keys = Object.keys(registry.getAllAliases()).filter(k => !k.endsWith('/*'));
  return keys.length > 0 ? keys : [...DEFAULT_ACTIVE_ALIASES];
}

/**
 * Builds the active-alias list for static analysis (CLI `check`) from config + discovered modules.
 * `@modules` covers every `@modules/<name>` subpath via prefix matching (REGLA-22).
 *
 * The five alias-channel prefixes are always active: they are registered at
 * bootstrap independently of `config.aliases`. Without them, `@client/x`
 * imports never reach `ModuleNode.actualImports`, so `detectAliasViolations()`
 * cannot report undeclared aliases (Fase 3 / 7.1).
 */
export function buildActiveAliasesFromConfig(
  config: KerithConfig,
  _moduleNames: string[] = [],
  domainNames: string[] = [],
): string[] {
  const aliases = new Set<string>([
    '@modules',
    ...[...ALIAS_CHANNEL_PREFIXES].map((prefix) => `@${prefix}`),
  ]);
  if (config.aliases) {
    for (const key of Object.keys(config.aliases)) {
      aliases.add(key);
    }
  }
  for (const domain of domainNames) {
    aliases.add(`@${domain}`);
  }
  return [...aliases];
}

function isKerithAlias(specifier: string, activeAliases: readonly string[]): boolean {
  if (!specifier.startsWith('@')) {
    return false;
  }
  return activeAliases.some(
    alias => specifier === alias || specifier.startsWith(`${alias}/`),
  );
}

/**
 * REGLA-22: only include imports that match active Kerith aliases (inclusion list).
 * Relative cross-module imports are handled by `extractRelativeCrossModuleImports`.
 */
export function extractModuleImports(
  filePath: string,
  activeAliases: readonly string[] = DEFAULT_ACTIVE_ALIASES,
  log?: LogHandler,
): ImportFound[] {
  const parsed = extractAstImports(filePath, log);
  if (parsed.length === 0) return [];

  return parsed.filter((rec) => isKerithAlias(rec.specifier, activeAliases));
}

export async function extractModuleImportsAsync(
  filePath: string,
  activeAliases: readonly string[] = DEFAULT_ACTIVE_ALIASES,
  log?: LogHandler,
): Promise<ImportFound[]> {
  const parsed = await extractAstImportsAsync(filePath, log);
  if (parsed.length === 0) return [];

  return parsed.filter((rec) => isKerithAlias(rec.specifier, activeAliases));
}

/**
 * Scans a file for relative imports whose resolved target lies outside `moduleDirPath`.
 * Never throws — resolution errors yield an empty array and a debug log.
 */
export interface RelativeCrossModuleImport {
  specifier: string;
  line: number;
}

export interface RelativeBoundaryOptions {
  forbiddenRootIndexDir?: string;
}

function targetsDirectoryIndex(resolvedPath: string, dirPath: string): boolean {
  const root = normalizePath(dirPath);
  if (resolvedPath === root) return true;
  if (!resolvedPath.startsWith(`${root}/`)) return false;
  const rel = resolvedPath.slice(root.length + 1);
  return /^index(\.(ts|js|mts|mjs|tsx|jsx))?$/i.test(rel);
}

export function extractRelativeCrossModuleImports(
  filePath: string,
  moduleDirPath: string,
  log?: LogHandler,
  options?: RelativeBoundaryOptions,
): RelativeCrossModuleImport[] {
  try {
    const parsed = extractAstImports(filePath, log);
    if (parsed.length === 0) return [];

    const moduleRoot = normalizePath(moduleDirPath);
    const fileDir = path.dirname(filePath);
    const crossModule: RelativeCrossModuleImport[] = [];

    for (const { specifier, line } of parsed) {
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        continue;
      }
      try {
        const resolvedPath = normalizePath(path.resolve(fileDir, specifier));
        const isInside =
          resolvedPath === moduleRoot || resolvedPath.startsWith(`${moduleRoot}/`);

        const hitsForbiddenIndex =
          options?.forbiddenRootIndexDir !== undefined &&
          targetsDirectoryIndex(resolvedPath, options.forbiddenRootIndexDir);

        if (!isInside || hitsForbiddenIndex) {
          crossModule.push({ specifier, line });
        }
      } catch (resolveErr: unknown) {
        const message = resolveErr instanceof Error ? resolveErr.message : String(resolveErr);
        log?.('debug', `[import-scanner] Could not resolve "${specifier}" in "${filePath}": ${message}`, {
          _module: 'import-scanner',
          file: filePath,
          specifier,
        });
      }
    }

    return crossModule;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    log?.('debug', `[import-scanner] Failed to scan relative imports in "${filePath}": ${message}`, {
      _module: 'import-scanner',
      file: filePath,
    });
    return [];
  }
}
