export * from './core/registry.js';
export type {
  DomainRegistration,
  SubModuleRegistration,
  ModuleRegistration,
} from './core/types/registry.js';
export * from './core/errors.js';
export * from './core/severity-table.js';
export { getFileCallerInfo } from './core/caller.js';

export * from './identifiers/module.js';
export * from './core/identifiers/domain.js';
export * from './core/identifiers/submodule.js';
export * from './identifiers/controller.js';
export * from './identifiers/service.js';
export * from './identifiers/repository.js';
export * from './identifiers/schema.js';

export * from './bootstrap/createApp.js';
export * from './aliases/getAliases.js';
export * from './aliases/cache.js';
export * from './aliases/resolver.js';
export * from './aliases/virtual-hooks.js';
export {
  ALIAS_RUNTIME_KEY,
  getAliasRuntime,
  _resetAliasRuntime,
  normalizeCanonicalFileUrl,
} from './aliases/runtime.js';
export type {
  AliasDeclaration,
  AliasDeclarationOptions,
  AliasIdentifierOptions,
  AliasRuntime,
} from './aliases/runtime.js';
export {
  scanAliasDeclarations,
  type AliasScanEntry,
  type AliasScanResult,
  type AliasScanOptions,
} from './bootstrap/alias-scan.js';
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
} from './bootstrap/alias-table.js';
export { CACHE_SCHEMA_VERSION } from './cache/bootstrap-cache.js';
export {
  getOrExtractSync,
  getOrExtractAsync,
  clearExtractionCache,
  getExtractionCacheStats,
  type ExtractionCacheEntry,
  type ExtractionCacheStats,
} from './cache/extraction-cache.js';
export {
  resolveDomainFacadeProvenance,
  type FacadeSymbolProvenance,
} from './cli/lib/index-exports-reader.js';
export * from './core/config.js';
export * from './core/logger.js';
export * from './core/http-logger.js';
export * from './preload/index.js';
export { initPreloadVirtualAliases } from './preload/preload-hook.js';
export * from './extension/index.js';
export { resetGlobalState } from './core/state.js';

export * from './config/kerith-config.types.js';
export type * from './config/kerith-config.types.js';
export * from './config/kerith-config.js';
export type * from './config/kerith-config.js';

export type {
  CreateAppOptions,
  KerithApp,
  KerithRegistry,
  KerithRegistryAdvanced,
  RegisteredModule,
  MountedRoute,
  ModuleOptions,
  DomainOptions,
  SubModuleOptions,
  HierarchyLevel,
  ControllerOptions,
  ServiceOptions,
  RepositoryOptions,
  SchemaOptions,
  GetAliasesOptions,
  LogLevel,
  LogHandler,
  Logger,
  HttpLogger,
  HttpLoggerOptions,
  LogFormat,
  WatcherOptions
} from './types/index.js';

export type { PreloadConfig } from './preload/index.js';
