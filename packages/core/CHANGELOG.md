# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Note:** Kerith 2.0.0 succeeds Nodulus (≤1.8.2). Releases prior to 2.0.0 were developed under `@vlynk-studios/nodulus-core`. For migration guidance and project asset renaming, see [MIGRATION.md](./MIGRATION.md).

## [2.0.0-alpha.1] - Unreleased

### Added

- **Black-Box Modules, Domains & SubModules (Phases 1–9)**:
  - Exact single-entrypoint alias resolution (`@modules/<name>`, `@<domain>`, `@shared`, `@<domain>/shared`) in runtime (`createAliasMatcher`), `preload.js` (`createResolveHook`), and `tsconfig.json` (`generatePathAliases`), with no automatic `/*` wildcards or implicit prefixes.
  - Runtime boundary protection in `createAliasMatcher()` blocking path traversal and private module access via manual wildcard/prefix aliases (`ALIAS_INVALID`), plus static config validation in `loadKerithConfig` (`ALIAS_RESERVED`) and `kerith check` (`ALIAS_INTO_MODULE`, `CONFLICTING_ALIAS_NAME`, `ALIAS_NPM_COLLISION`).
  - Complete Global & Domain Shared enforcement (`SHARED_IMPORTS_BUSINESS`, `SHARED_SCOPE_VIOLATION`, `SHARED_MISSING_INDEX`, `SHARED_CONTAINS_IDENTIFIER`, `SHARED_IN_IMPORTS`), separate `type: 'shared'` file analysis graph, and Mtime/cache revalidation for shared folders.
  - `Domain()` facade contract enforcement (`FACADE_EXPORT_MISMATCH`, `DOMAIN_MISSING_FACADE`, `INVALID_DECLARATION` when mixing `Domain()` + `Module()` in one index), type-only export support (`export type` / `export interface`) in runtime and `check`, and domain-facade coupling metrics (`fanInMap` on `@<domain>`).
  - SubModule boundary & lifecycle rules across runtime and `kerith check`: inherited parent `imports[]`, `SUBMODULE_OUTSIDE_FOLDER`, full ancestor-chain `SUBMODULE_NESTED`, `SUBMODULE_DIRECT_SIBLING`, `PARENT_INDEX` (`@modules/<parent>`), internal sibling cycle detection, and `SUBMODULE_STALE_IDENTITY`.
  - Added `UNUSED_IMPORT` detection in `kerith check`, physical-path `PRIVATE_IMPORT` resolution, outside-module import checks (`R421`), opt-in `rules.maxModuleExports` (`TOO_MANY_EXPORTS`, disabled by default), `prefix` normalization, non-fatal missing `origin` handling, `nits.similarityThreshold` range validation, and adaptive similarity thresholds.
- **Static alias discovery (Phase 3 / 7.1)**: `scanAliasDeclarations()` scans `origin` for `Config()`, `Client()`, `Store()`, `Provider()` and `Adapter()` imported from `@kerith/app` / `@kerith/identifiers`. Step 05b injects the resulting `key → file` table into the alias runtime before dynamic imports run, so `@prefix/name` works without the declaring file having been evaluated first. Duplicate declarations and dependency cycles (`ALIAS_CIRCULAR`, with the full chain and declaring files) fail fast before Step 06.
- `kerith sync-preload` and `kerith build` now generate `.kerith/alias-table.json` and initialize the virtual alias hooks from it. The table maps source declarations to compiled output paths for production; it must be deployed alongside `dist/`.
- **`kerith check` alias rules**: new `undeclared-alias` and `alias-cycle` violations, with "did you mean" hints for typos. Alias-channel imports are excluded from domain/module boundary checks and validated by the new rules instead.
- **`kerith sync-types` type inference**: generated alias declarations infer the factory return type (including awaited async and generic factories) and fall back to `unknown` when a type cannot be referenced safely. The generated file no longer depends on `@kerith/app` being resolvable.
- **Lifecycle & Process Management**:
  - Read-only `app.state` lifecycle getter (`'booting' | 'booted' | 'stopping' | 'failed'`) on `KerithApp`.
  - Configurable `shutdownTimeoutMs` (default `10000` ms) in `KerithConfig`, closing idle keep-alive connections (`closeIdleConnections()`) on shutdown and forcing `closeAllConnections()` on timeout.
  - Opt-in `handleProcessErrors` (`false` by default) in `KerithConfig` to handle `uncaughtException` and `unhandledRejection`, logging under `[system]` or `[app]`, running graceful shutdown, and exiting with code `1`.

- **`kerith sync-types` module & domain declarations (E3-1, E3-6)**: `kerith sync-types` (and `sync-tsconfig` / `kerith dev`) now generates `.kerith/types/modules.d.ts` with `KerithModules` and `KerithDomains` declaration merging for `@kerith/core` using static scanning (`scanFromConfig` + `readIndexExports`, without executing user code). `Module()`, `Domain()`, `Service()`, `Repository()`, and `Schema()` validate and autocomplete against the generated names/exports, falling back to `string` when no generated file exists.
- **Public surface split (`@kerith/core/internal`, E4-3)**: Replaced wildcard `export *` in `src/index.ts` with explicit named exports and moved shared internal helpers to the `@unstable` `@kerith/core/internal` subpath.
- **Severity table tiers & contexts (E4 / A.1–A.3)**:
  - Added required `tier: 'invariant' | 'policy' | 'operational'` to every entry in `SEVERITY_TABLE`, along with `checkStrict` and `build` contexts (`getTier()`, `isInvariant()`, `resolveRuleSeverity()`, `getBuildSeverity()`, `isCheckEnabled()`).
  - Added `SHARED_NON_LITERAL_DYNAMIC_IMPORT` (`policy`, `check: 'warn'`) for non-literal dynamic `import()` inside shared folders, replacing the hardcoded `'warn'` in `shared-checker.ts`.
  - Attached `code: 'PRELOADER_VERSION_MISMATCH'` to the pre-loader version mismatch warning in bootstrap setup.

### Changed

- **Strict & read-only public types (E3-5)**:
  - `ModuleOptions.shared` narrowed to `'@shared'[]`.
  - `RepositoryOptions.source` and `SchemaOptions.library` use `(string & {})` for literal autocomplete.
  - `RegisteredModule` (`imports`, `exports`, `controllers`) and `KerithApp` (`modules`, `routes`) are now `readonly`.
  - `MiddlewareResolver.getHandlers` now returns `Array<RequestHandler | ErrorRequestHandler>`.
  - Removed `modules` and `subModules` from `DomainOptions` (D-19).
- `DEFAULT_QUALITY_RULES.unusedExports` is now `false` by default until symbol-level reimplementation; `rules.circularDependency` is now also honoured during runtime validation (`step-07-validations.ts`).
- `SUBMODULE_DIRECT_SIBLING` now emits a warning in both runtime (`normal`/`strict`) and `kerith check`.
- `MODULE_SPACE_CONFLICT` severity in `kerith check` is now `'error'` (matching runtime).
- `ORIGIN_NOT_FOUND` in `SEVERITY_TABLE` now matches its runtime `'warn'` behavior (`policy`).
- `getCheckSeverity()` now throws if a rule's check severity is `'off'` instead of coercing it to `'warn'`.

### Fixed

- Alias-channel imports (`@config`, `@client`, `@store`, `@provider`, `@adapter`) are now part of the CLI module graph, so `undeclared-alias` fires in real projects and not only in unit tests.
- `kerith check` honours `resolveAliases: false`, and fatal scan errors (`ALIAS_INVALID`, duplicates, cycles) are reported as blocking violations instead of crashing the command.
- Renamed imports (`import { Client as K }`) now emit the v1 warning from the scanner itself; the warning no longer fires for third-party libraries with the same identifier name.
- `extractMultipleIdentifierCalls()` honours `strictLiteralName: false` (skip non-literal calls instead of throwing).
- Documented static-scan limitations (no transitive modules, no computed specifiers) and the runtime timeout fallback; `ALIAS_INVALID` is no longer listed as a reserved/unused error code.
- **Bootstrap Rollback (L-1)**: `createApp()` now awaits all in-flight eager aliases via `Promise.allSettled()`, runs `disposeAll()` in `catch`, resets extension/alias state so a subsequent `createApp()` succeeds, attaches rollback errors to `err.rollbackError` without masking the original error, and executes `bind()` after `runValidations()`.
- **Ambiguous `@modules/<name>` Collision Handling**: `tsconfig-generator`, `preload-generator`, `step-05-aliases`, `createAliasMatcher`, and `kerith check` omit ambiguous `@modules/<name>` aliases across domains and report both colliding paths instead of silently overwriting.
- **Scoped `Service` / `Repository` / `Schema` (E1-D1)**: File-level identifiers are now scoped by `domain + module`, infer their owning module by file path from the registry, include both paths in `DUPLICATE_*` errors, and support `{ domain?, module? }` in `getService()`, `getRepository()`, and `getSchema()`.
- **Graceful Shutdown & Signal Handling (L-3, L-4)**: Exits with code `1` when any shutdown step fails or times out, and handles a second `SIGINT`/`SIGTERM` by forcing immediate exit (`130`/`143`).
- **Audit Remnants (E1-D5)**: `getAliases({ includeConfigAliases: false })` now excludes only `kerith.config` aliases while preserving domain and shared aliases; removed bare `@modules` registration; mapped `kerith/no-deep-imports` to its own `DEEP_IMPORT` severity code; hook errors in `after-bootstrap`, `on-listen`, `on-shutdown`, and `onShutdown` log under `[app]` (or `[system]` for `KerithError`).
- **Deferred**: NITS module hashing on FAT32/NFS (`E1-D6`) is deferred to `v2.1.0`.

### Base 2.0.0-alpha.1 Architecture & Breaking Changes

### Breaking Changes

- **Node.js Requirement**: Minimum supported Node.js version is now **Node ≥24.0.0** (aligned with `package.json` `engines`). Native on-thread ESM customization hooks now use `node:module`'s `registerHooks()` API with synchronous `resolve` and `load` hooks and `.deregister()` lifecycle.
- **Nodulus Succession**: Rebranded and restructured from Nodulus (≤1.8.2) to Kerith 2.0. The npm package is `@kerith/core`, the CLI binary is `kerith`, the configuration file is `kerith.config.ts`, and the cache/state directory is `.kerith/`.

### Added

- **Domain-Driven Hierarchy**: Inferred `Domain → Module → SubModule` architecture directly from the filesystem layout.
  - `origin` config key: single scan root replacing separate `domains`/`modules` config.
  - `Domain()` identifier: semantic marker for domain boundaries.
  - `SubModule()` identifier: implementation unit within a module.
  - Domain-scoped aliases: `@{domain}`, `@{domain}/{module}` automatically registered.
  - CLI commands: `kerith create-domain`, `kerith create-submodule`, `kerith create-module --domain`.
- **Shared Code Boundaries**:
  - Global shared (`@shared`): located in `src/shared/`, declared via `shared: ['@shared']` in `Module()`.
  - Domain-scoped shared (`@{domain}/shared`): located in `src/{domain}/_shared/`, accessible implicitly by domain modules.
  - CLI commands: `kerith create-shared --domain <name>` and `kerith create-shared --global`.
  - Architecture checks: `kerith check` detects `UNDECLARED_SHARED`, `UNUSED_SHARED`, and `SHARED_SCOPE_VIOLATION`.
- **Architecture & Coupling Rules**:
  - `kerith check` reports violations across Domains, Modules, and SubModules.
  - Architectural boundary rules: `DOMAIN_BOUNDARY_VIOLATION`, `RELATIVE_BOUNDARY_VIOLATION`, `MODULE_SPACE_CONFLICT`, `SUBMODULE_DOMAIN_BYPASS`, `SUBMODULE_DIRECT_SIBLING`.
  - Coupling analysis: detects `FAN_OUT_HIGH` and `FAN_IN_HIGH` based on configurable thresholds in `kerith.config.ts`.
- **Extension API Subpath (`@kerith/core/extension`)**:
  - Exposes internal extension registration methods (`registerAliasProvider`, `registerMiddlewareResolver`, `registerScheduleProvider`, `registerBindingProvider`, `registerIdentifierMetadata`).
  - *Internal API*: Exclusively consumed by `@kerith/app` to wire higher-level channels (Schedule, Middleware, Alias, Binding). Carries no semver stability guarantees for end developers.
- **Class-Based Controller & Route Decorator Bridge**:
  - Internal bridge in `app-controller-bridge.ts` to support decorated controller classes and route metadata when `@kerith/app` is present.
  - Route-level middleware resolution for pre-handlers (such as guards, rate limiters, and schema validators).
- **TypeScript & Preload Tooling**:
  - `kerith sync-tsconfig`: generates `tsconfig.kerith.json` extending IDE paths for domains, modules, and shared roots.
  - `kerith sync-preload`: generates `.kerith/preload.js` with `registerHooks()` for zero-overhead startup.

### Changed

- **Bootstrap Pipeline**: Refactored `createApp()` into an explicit step-based pipeline (`step-00` through `step-09`) with an isolated `BootstrapContext`.
- **Optional Express App**: `createApp(app?)` allows omitting the Express instance for worker or CLI execution modes.
- **Homonymous Modules**: Module keys in the internal registry use `domain/name`, allowing identically named modules in different domains without collisions.
- **Optimized Scanning**: Module scanner uses a single unified glob scan, eliminating redundant filesystem passes.
- **Bootstrap Log Capping**: Console output for domains, modules, and routes is capped to 3 visible lines per category at `info` level to prevent terminal clutter, with full details available at `debug` level.
- **Severity-Based Diagnostics**: Exit-code handling in `kerith check` derives from rule severity (`severity: 'error'` exits with code 1; `severity: 'warn'` reports warnings and exits with 0 unless `--strict` is enabled).
- **Circular Dependency Severity**: `CIRCULAR_DEPENDENCY` is categorized as a warning, blocking only when `--strict` is active.

### Fixed

- Purge cycles default aligned with configured threshold (`stalePurgeCycles: 5`).
- Modules without controllers no longer emit spurious warnings.
- AST parser fallback captures string and array literals from decorator and identifier options via TypeScript compiler AST.
