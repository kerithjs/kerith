// Structural identifiers
export { Domain } from './core/identifiers/domain.js';
export { Module } from './identifiers/module.js';
export { SubModule } from './core/identifiers/submodule.js';
export { Controller } from './identifiers/controller.js';
export { Service } from './identifiers/service.js';
export { Repository } from './identifiers/repository.js';
export { Schema } from './identifiers/schema.js';

// Bootstrap
export { createApp, KERITH_VERSION } from './bootstrap/createApp.js';

// Configuration
export { defineConfig, isValidAliasKey, RESERVED_ALIASES } from './config/kerith-config.types.js';
export type { KerithConfig, AliasMap } from './config/kerith-config.types.js';

// Errors
export type { Diagnostic, DiagnosticRelated, CreateDiagnosticInput } from './core/diagnostic.js';
export { buildDocsUrl, createDiagnostic } from './core/diagnostic.js';
export { KerithError } from './core/errors.js';
export type { KerithErrorCode } from './core/errors.js';

// Logging
export { useLogger, createLogger } from './core/logger.js';
export { useHttpLogger } from './core/http-logger.js';

// Aliases & preload
export { getAliases } from './aliases/getAliases.js';
export { resolveAlias } from './aliases/cache.js';
export { isPreloaderActive, getPreloadConfig } from './preload/index.js';
export type { PreloadConfig } from './preload/index.js';

// Public API types
export type {
  DomainRegistration,
  SubModuleRegistration,
  ModuleRegistration,
} from './core/types/registry.js';

export type {
  CreateAppOptions,
  KerithApp,
  KerithAppState,
  KerithRegistry,
  KerithRegistryAdvanced,
  KerithModules,
  KerithDomains,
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
  WatcherOptions,
} from './types/index.js';
