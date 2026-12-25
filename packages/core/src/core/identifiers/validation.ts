import path from 'node:path';
import { KerithError, type KerithErrorCode } from '../errors.js';
import { normalizePath } from '../utils/paths.js';
import { RESERVED_ALIASES } from '../../config/kerith-config.types.js';

export const MODULE_NAME_REGEX = /^[a-z0-9-]+$/;

const RESERVED_ENTITY_NAMES = new Set([
  'shared',
  '_shared',
  'modules',
  'submodules',
  ...RESERVED_ALIASES.map((a) => a.replace(/^@/, '')),
]);

/**
 * Validates that a Module or Domain name is not reserved (R080, R088, SHG-056, SHG-057).
 * Exact names `shared`, `_shared`, `modules`, `submodules` and prefix `.kerith*` are reserved.
 */
export function assertNotReservedName(name: string, entityLabel: 'Module' | 'Domain' = 'Module'): void {
  if (RESERVED_ENTITY_NAMES.has(name) || name.startsWith('.kerith')) {
    throw new KerithError(
      'RESERVED_NAME',
      `${entityLabel} name "${name}" is reserved by Kerith and cannot be used.`,
      `Choose a different ${entityLabel.toLowerCase()} name (reserved: shared, _shared, modules, submodules, .kerith*, and reserved aliases).`,
    );
  }
}

/**
 * Validates that a module name is not reserved (R080, R088) and matches the
 * canonical lowercase kebab-case format enforced by `create-module` (R085).
 */
export function assertValidModuleName(name: string): void {
  assertNotReservedName(name, 'Module');

  if (!MODULE_NAME_REGEX.test(name)) {
    throw new KerithError(
      'INVALID_MODULE_NAME',
      `Invalid module name "${name}". Module names must be lowercase and contain only letters, numbers, or hyphens.`,
      `Rename the module folder and Module() call to match /^[a-z0-9-]+$/.`,
    );
  }
}

/**
 * Validates that a domain name is not reserved (DOM-028) and matches the
 * canonical lowercase kebab-case format enforced by `create-domain` (DOM-027).
 */
export function assertValidDomainName(name: string): void {
  assertNotReservedName(name, 'Domain');

  if (!MODULE_NAME_REGEX.test(name)) {
    throw new KerithError(
      'INVALID_DOMAIN_DECLARATION',
      `Invalid domain name "${name}". Domain names must be lowercase and contain only letters, numbers, or hyphens.`,
      `Rename the domain folder and Domain() call to match /^[a-z0-9-]+$/.`,
    );
  }
}

/**
 * Validates that a SubModule name matches the canonical lowercase kebab-case
 * format enforced by `create-submodule` (SUB-035).
 */
export function assertValidSubModuleName(name: string): void {
  assertNotReservedName(name, 'Module');

  if (!MODULE_NAME_REGEX.test(name)) {
    throw new KerithError(
      'INVALID_SUBMODULE_DECLARATION',
      `Invalid submodule name "${name}". SubModule names must be lowercase and contain only letters, numbers, or hyphens.`,
      `Rename the submodule folder and SubModule() call to match /^[a-z0-9-]+$/.`,
    );
  }
}

export function assertNameMatchesFolder(
  name: string,
  dirPath: string,
  errorCode: KerithErrorCode,
  identifierLabel: string,
): void {
  const normalizedDirPath = normalizePath(dirPath);
  if (!normalizedDirPath) return;

  const folderName = path.basename(normalizedDirPath);
  if (folderName && folderName !== name) {
    throw new KerithError(
      errorCode,
      `${identifierLabel} name "${name}" does not match its containing folder "${folderName}".`,
      `The name in ${identifierLabel}() MUST match the folder name exactly.`,
    );
  }
}

export function assertCalledFromIndex(
  indexPath: string,
  errorCode: KerithErrorCode,
  identifierLabel: string,
): void {
  const fileName = path.basename(indexPath);
  const isIndexFile = /^index\.(ts|js|mts|mjs)(\?.*)?$/i.test(fileName);
  if (!isIndexFile) {
    throw new KerithError(
      errorCode,
      `${identifierLabel}() was called from "${fileName}", but it must be called only from the index file.`,
      `File: ${indexPath}`,
    );
  }
}
