/**
 * @file internal/index.ts
 * @packageDocumentation
 *
 * Internal shared APIs for Kerith ecosystem packages (`@kerith/identifiers`,
 * `@kerith/app`, `@kerith/eslint-plugin`, and internal tests).
 *
 * @beta
 * @unstable Not part of the public `@kerith/core` surface. Breaking changes
 * may occur between minor or patch versions without notice.
 */

/** @beta @unstable */
export {
  registryContext,
  createRegistry,
  getRegistry,
  getActiveRegistry,
  buildModuleKey,
  buildSubModuleQualifiedName,
} from '../core/registry.js';
/** @beta @unstable */
export type { InternalRegistry } from '../core/registry.js';
/** @beta @unstable */
export { resetGlobalState } from '../core/state.js';

/** @beta @unstable */
export { getFileCallerInfo } from '../core/caller.js';

/** @beta @unstable */
export {
  SEVERITY_TABLE,
  VIOLATION_TO_SEVERITY_CODE,
  ESLINT_RULE_TO_SEVERITY_CODE,
  getSeverity,
  getTier,
  isInvariant,
  resolveRuleSeverity,
  getRuntimeSeverity,
  getBuildSeverity,
  getCheckSeverity,
  isCheckEnabled,
  getLintSeverity,
} from '../core/severity-table.js';
/** @beta @unstable */
export type {
  SeverityLevel,
  SeverityTier,
  SeverityContext,
  SeverityRule,
  CheckOnlySeverityCode,
  SeverityCode,
  SeverityOverrides,
} from '../core/severity-table.js';

/** @beta @unstable */
export { DEFAULTS, normalizePrefix, loadConfig } from '../core/config.js';
/** @beta @unstable */
export type { BootConfig } from '../core/config.js';
/** @beta @unstable */
export { loadKerithConfig } from '../config/kerith-config.js';
/** @beta @unstable */
export type { ResolvedKerithConfig } from '../config/kerith-config.js';

/** @beta @unstable */
export { defaultLogHandler, resolveLogLevel, resolveLogFormat } from '../core/logger.js';

/** @beta @unstable */
export {
  ALIAS_RUNTIME_KEY,
  getAliasRuntime,
  _resetAliasRuntime,
  normalizeCanonicalFileUrl,
} from '../aliases/runtime.js';
/** @beta @unstable */
export type {
  AliasDeclaration,
  AliasDeclarationOptions,
  AliasIdentifierOptions,
  AliasRuntime,
} from '../aliases/runtime.js';
/** @beta @unstable */
export { getAliasCache, updateAliasCache, clearAliasCache } from '../aliases/cache.js';
/** @beta @unstable */
export { clearAliasResolverOptions, activateAliasResolver } from '../aliases/resolver.js';
/** @beta @unstable */
export type { ResolveHookContext, NextResolve, ResolveHook } from '../aliases/resolver.js';
/** @beta @unstable */
export {
  VIRTUAL_HOOKS_REGISTERED_KEY,
  createVirtualAliasHooks,
  registerVirtualAliasHooks,
  clearVirtualAliasHooks,
  isVirtualAliasHookRegistered,
} from '../aliases/virtual-hooks.js';
/** @beta @unstable */
export { _resetWarnedVirtualAlias } from '../aliases/getAliases.js';

/** @beta @unstable */
export {
  scanAliasDeclarations,
  type AliasScanEntry,
  type AliasScanResult,
  type AliasScanOptions,
} from '../bootstrap/alias-scan.js';
/** @beta @unstable */
export {
  generateAliasTable,
  writeAliasTableFile,
  readAliasTableFile,
  getAliasTablePath,
  isRuntimeDistMode,
  selectAliasTarget,
  resolveTsConfigOptions,
  computeDistPath,
  type AliasTableFile,
  type AliasTableFileEntry,
  type CachedAliasEntry,
} from '../bootstrap/alias-table.js';
/** @beta @unstable */
export { CACHE_SCHEMA_VERSION } from '../cache/bootstrap-cache.js';
/** @beta @unstable */
export {
  getOrExtractSync,
  getOrExtractAsync,
  clearExtractionCache,
  getExtractionCacheStats,
  type ExtractionCacheEntry,
  type ExtractionCacheStats,
} from '../cache/extraction-cache.js';
/** @beta @unstable */
export {
  resolveDomainFacadeProvenance,
  type FacadeSymbolProvenance,
} from '../cli/lib/index-exports-reader.js';

/** @beta @unstable */
export {
  buildDocsUrl,
  createDiagnostic,
  findSimilar,
  formatDidYouMean,
  type Diagnostic,
  type DiagnosticRelated,
  type CreateDiagnosticInput,
} from '../core/diagnostic.js';
/** @beta @unstable */
export {
  supportsColor,
  formatDiagnosticLocation,
  renderCodeFrame,
  formatDiagnostic,
  type FormatDiagnosticOptions,
} from '../core/diagnostic-formatter.js';
/** @beta @unstable */
export { DiagnosticCollector } from '../core/diagnostic-collector.js';

/** @beta @unstable */
export {
  getRegisteredAliasProviders,
  getRegisteredBindingProviders,
  getRegisteredScheduleProviders,
  getRegisteredMiddlewareResolvers,
  getRegisteredIdentifierMetadata,
  _resetExtensionStore,
} from '../extension/store.js';

/** @beta @unstable */
export { initPreloadVirtualAliases } from '../preload/preload-hook.js';
