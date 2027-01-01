/**
 * @file internal/index.ts
 *
 * Internal shared APIs for Kerith ecosystem packages (`@kerith/identifiers`,
 * `@kerith/app`, `@kerith/eslint-plugin`, and internal tests).
 *
 * @unstable Not part of the public `@kerith/core` surface. Breaking changes
 * may occur between minor or patch versions without notice.
 */

// Registry internals
export {
  registryContext,
  createRegistry,
  getRegistry,
  getActiveRegistry,
  buildModuleKey,
  buildSubModuleQualifiedName,
} from '../core/registry.js';
export type { InternalRegistry } from '../core/registry.js';
export { resetGlobalState } from '../core/state.js';

// Caller / stack inspection
export { getFileCallerInfo } from '../core/caller.js';

// Severity table & lint/check helpers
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
export type {
  SeverityLevel,
  SeverityTier,
  SeverityContext,
  SeverityRule,
  CheckOnlySeverityCode,
  SeverityCode,
  SeverityOverrides,
} from '../core/severity-table.js';

// Config internals
export { DEFAULTS, normalizePrefix, loadConfig } from '../core/config.js';
export type { BootConfig } from '../core/config.js';
export { loadKerithConfig } from '../config/kerith-config.js';
export type { ResolvedKerithConfig } from '../config/kerith-config.js';

// Logger internals
export { defaultLogHandler, resolveLogLevel, resolveLogFormat } from '../core/logger.js';

// Alias runtime, cache, resolver & virtual hooks internals
export {
  ALIAS_RUNTIME_KEY,
  getAliasRuntime,
  _resetAliasRuntime,
  normalizeCanonicalFileUrl,
} from '../aliases/runtime.js';
export type {
  AliasDeclaration,
  AliasDeclarationOptions,
  AliasIdentifierOptions,
  AliasRuntime,
} from '../aliases/runtime.js';
export { getAliasCache, updateAliasCache, clearAliasCache } from '../aliases/cache.js';
export { clearAliasResolverOptions, activateAliasResolver } from '../aliases/resolver.js';
export type { ResolveHookContext, NextResolve, ResolveHook } from '../aliases/resolver.js';
export {
  VIRTUAL_HOOKS_REGISTERED_KEY,
  createVirtualAliasHooks,
  registerVirtualAliasHooks,
  clearVirtualAliasHooks,
  isVirtualAliasHookRegistered,
} from '../aliases/virtual-hooks.js';
export { _resetWarnedVirtualAlias } from '../aliases/getAliases.js';

// Bootstrap & cache internals
export {
  scanAliasDeclarations,
  type AliasScanEntry,
  type AliasScanResult,
  type AliasScanOptions,
} from '../bootstrap/alias-scan.js';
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
export { CACHE_SCHEMA_VERSION } from '../cache/bootstrap-cache.js';
export {
  getOrExtractSync,
  getOrExtractAsync,
  clearExtractionCache,
  getExtractionCacheStats,
  type ExtractionCacheEntry,
  type ExtractionCacheStats,
} from '../cache/extraction-cache.js';
export {
  resolveDomainFacadeProvenance,
  type FacadeSymbolProvenance,
} from '../cli/lib/index-exports-reader.js';

export {
  buildDocsUrl,
  createDiagnostic,
  findSimilar,
  formatDidYouMean,
  type Diagnostic,
  type DiagnosticRelated,
  type CreateDiagnosticInput,
} from '../core/diagnostic.js';
export {
  supportsColor,
  formatDiagnosticLocation,
  renderCodeFrame,
  formatDiagnostic,
  type FormatDiagnosticOptions,
} from '../core/diagnostic-formatter.js';
export { DiagnosticCollector } from '../core/diagnostic-collector.js';

// Preload hook internal
export { initPreloadVirtualAliases } from '../preload/preload-hook.js';
