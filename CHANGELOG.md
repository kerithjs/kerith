# Kerith — Suite Changelog

All notable changes to the **Kerith suite** are documented here.
This file covers [`@kerith/core`](./packages/core), [`@kerith/identifiers`](./packages/identifiers), [`@kerith/app`](./packages/app), [`@kerith/eslint-plugin`](./packages/eslint-plugin), and [`create-kerith`](./packages/create-kerith).
Packages are managed with Changesets and published independently to npm.

For full technical details, see the individual package changelogs:
-> [`packages/core/CHANGELOG.md`](./packages/core/CHANGELOG.md)
-> [`packages/identifiers/CHANGELOG.md`](./packages/identifiers/CHANGELOG.md)
-> [`packages/app/CHANGELOG.md`](./packages/app/CHANGELOG.md)
-> [`packages/eslint-plugin/CHANGELOG.md`](./packages/eslint-plugin/CHANGELOG.md)

## [2.0.0-alpha.1] - Unreleased

### `@kerith/core`

- **Black-Box Modules, Domains & SubModules**:
  - Enforced strict single-entry-point resolution (`@modules/<name>`, `@<domain>`, `@shared`, `@<domain>/shared`) pointing directly to `index` files without automatic `/*` wildcards or implicit prefixes in runtime hooks, `preload.js`, and `tsconfig.json`.
  - Unified runtime (`createAliasMatcher`) and pre-loader (`createResolveHook`) resolution precedence with path-traversal and private-module boundary guards (`ALIAS_INVALID`), plus static config alias checks (`ALIAS_RESERVED`, `ALIAS_INTO_MODULE`, `CONFLICTING_ALIAS_NAME`, `ALIAS_NPM_COLLISION`).
  - Added full Shared isolation and lifecycle rules (`SHARED_IMPORTS_BUSINESS`, `SHARED_SCOPE_VIOLATION`, `SHARED_MISSING_INDEX`, `SHARED_CONTAINS_IDENTIFIER`), dedicated shared file analysis graph, and Mtime/cache revalidation for global and domain `_shared`.
  - Enforced `Domain()` facade contracts (`FACADE_EXPORT_MISMATCH`, `DOMAIN_MISSING_FACADE`, `INVALID_DECLARATION`), type-only export support (`export type` / `export interface`) in runtime and `check`, and domain-facade coupling metrics (`fanInMap` on `@<domain>`).
  - Aligned SubModule analysis across runtime and `kerith check`: inherited parent `imports[]`, `SUBMODULE_OUTSIDE_FOLDER`, full ancestor `SUBMODULE_NESTED`, `SUBMODULE_DIRECT_SIBLING`, `PARENT_INDEX` (`@modules/<parent>`), sibling cycle detection, and `SUBMODULE_STALE_IDENTITY`.
  - Added `UNUSED_IMPORT` detection and opt-in `rules.maxModuleExports` (`TOO_MANY_EXPORTS`, disabled by default) in `kerith check`, disabled `unusedExports` by default until symbol-level reimplementation, and added `prefix` normalization, `origin`-missing tolerance, and adaptive `nits.similarityThreshold`.
- Completed Phase 3 alias-channel discovery: static scan under `origin`, `key → file` table injected at bootstrap Step 05b, duplicate detection and dependency-cycle detection (`ALIAS_CIRCULAR`) before dynamic imports.
- `kerith check` now reports undeclared `@prefix/name` imports and alias cycles, and no longer treats alias-channel imports as module/domain boundary violations.
- Fixed alias-channel imports being invisible to the CLI module graph, `resolveAliases: false` being ignored by `check`, and fatal scan errors crashing the command instead of becoming blocking violations.
- Renamed-import warnings now originate from the scanner, `strictLiteralName: false` is honoured, and the static-scan limitations are documented.
- `kerith sync-types` now infers factory return types (including awaited async and generic factories) and falls back to `unknown` when a type cannot be referenced safely.

### `@kerith/eslint-plugin`

- Upgraded `no-private-imports` to resolve physical target paths (including configured `kerith.config.*` wildcard/exact aliases and `@shared/*` / `@<domain>/shared/*` subpaths) against unit exposure contracts instead of segment counting.
- Enhanced `no-undeclared-imports` to validate `@<domain>` facade declarations in `imports[]` and imported symbols against `Domain().exports[]`.
- Updated `no-relative-boundary` to block `@modules/<parent>` inside SubModules (`PARENT_INDEX`), and enhanced `no-shared-scope-violation` and `no-shared-imports-business` to handle wildcard aliases and real `src/<domain>/` layouts.

### `@kerith/testing`

- Updated E2E fixtures (`02-full-surface-core`, `04-error-paths/circular-dependency`) to use exact `@modules/<name>` entrypoints and the `<module>/submodules/<name>/` SubModule layout, and sorted NITS registry snapshots deterministically in `02-full-surface.test.ts`.

### `@kerith/app`

- Documented the alias-channel contract: the alias default export is the factory value, `lazy`/`timeout`/`required`/`dispose` are honored, and only `Config`, `Client`, `Store`, `Provider`, and `Adapter` are implemented.
- Added `MIGRATION.md` for moving from file-based aliases to factory-value aliases.

### `@kerith/identifiers`

- Alias identifiers now expose a generic signature `<T>(name, factory: () => T | Promise<T>, options?)`, so factory return types flow into `kerith sync-types`.

### `create-kerith`

- The `alias` stub generates `src/infrastructure/app.config.ts` using the scanner's naming convention.
- All channel stubs live under `src/infrastructure/` and are imported from `server.ts` before `createApp()`; the synthetic `Module('channels')` file is no longer generated.

### CI/CD & Infrastructure

- **Automated Monorepo Publishing with Changesets**: Migrated the publication strategy to Changesets (`@changesets/cli`) to support independent versioning and selective package publication (`core`, `identifiers`, `eslint-plugin`, `app`, `create-kerith`).
- **Main-only Release Pipeline**: Configured `.github/workflows/publish.yml` to trigger exclusively on `push` to `main`, generating automatic "Version Packages" pull requests when changesets exist and publishing only modified packages to npm with `--provenance`. `develop` branch remains reserved for validation and pre-release integration.

> **Note:** v1.0.0 - v1.8.1 were developed under the `Nodulus` repository
> prior to the KerithJS rebranding. Full history is preserved below for reference.

### Extension API & New Packages (`2.0.0-alpha.1`)

> **Headline: A pluggable Kerith.** This release introduces two new packages — `@kerith/identifiers` and `@kerith/app` — that let you declare infrastructure, guards, rate limits, scheduled jobs, and background workers the same declarative way you already declare modules and controllers. `@kerith/core` itself stays exactly as self-contained as before: both new packages are entirely optional, and Core has no knowledge of either one. This release also brings a domain-based project structure, shared code boundaries, and a much faster local dev loop.

### Added

#### New packages

- **`@kerith/identifiers`** — an extended catalog of declarative identifiers on top of `@kerith/core`: infrastructure clients, config, guards, rate limits, scheduled jobs, background workers, and more. First identifiers available now: `Client`, `Config`, `Provider`, `Store`, `Adapter`, `Guard`, `RateLimit`, `Middleware`, `Filter`, `Cron`, `HealthCheck`, `Probe`, `Worker`, `Message`, `Stream` — the rest of the catalog ships incrementally in upcoming releases. See [`packages/identifiers/CHANGELOG.md`](./packages/identifiers/CHANGELOG.md) for the full list.
- **`@kerith/app`** — the optional runtime that brings those identifiers to life: it wires infrastructure clients, mounts guards and rate limits, runs scheduled jobs, and connects background workers, using `bullmq` and `node-cron` under the hood when needed. Projects that don't need this can keep using `@kerith/core` on its own, exactly as before. Features a new `infrastructure` option in `createApp` to inject Redis configurations directly (bypassing env vars). See [`packages/app/CHANGELOG.md`](./packages/app/CHANGELOG.md) for details.

#### Extension API

- `@kerith/core` now exposes a stable, documented way for an optional runtime (like `@kerith/app`) to plug in behavior at four points in the request/bootstrap lifecycle — aliasing, middleware, scheduled tasks, and infrastructure bindings — without Core needing to know anything about what's plugged in. This is what makes `@kerith/identifiers` and `@kerith/app` possible without touching `@kerith/core`'s internals.
- Clearer, more specific error messages when an identifier is declared twice, named invalidly, or fails to initialize.
- `Controller()` now accepts a flexible `metadata` option, so extensions like `Guard()` or `RateLimit()` can attach their own configuration to a controller without `@kerith/core` needing to know what a "guard" or a "rate limit" is.

#### Runtime

- Bootstrap cache for near-instant startup in development, with automatic invalidation when files actually change.
- `kerith dev --force` to force a full rescan when needed.
- Faster project scanning overall (a longstanding inefficiency for larger projects has been resolved).

#### Shared

- Shared code boundaries: a project-wide `@shared` for code used everywhere, and a domain-scoped `@{domain}/shared` for code shared only within one domain.
- `kerith create-shared` scaffolds either kind.
- `kerith check` and the ESLint plugin now catch undeclared, unused, or out-of-scope shared imports.

#### Domains

- Projects can now be organized as `Domain → Module → SubModule`, inferred automatically from your folder structure, with automatic aliases (`@{domain}`, `@{domain}/{module}`) generated to match.
- `kerith create-domain` and `kerith create-submodule` scaffold the new structure.
- `kerith check` reports domain boundary violations and groups its output by domain.
- New coupling warnings (`FAN_OUT_HIGH` / `FAN_IN_HIGH`) with configurable thresholds.
- `@kerith/eslint-plugin`: two new rules matching the domain and shared-boundary checks above.

### Changed

- Project configuration is simpler: a single `origin` key replaces the old separate `domains`/`modules` config.
- `createApp()` no longer requires an Express app to be passed in — it's optional.
- `kerith check`'s exit code is more predictable: warnings like coupling or circular dependencies only fail the command in `--strict` mode.
- Existing v1.x projects continue to work without any changes — see `MIGRATION.md` if you want to adopt the new domain structure.
- **Monorepo Architecture**: Migrated from npm workspaces to **pnpm + Turborepo** for strict dependency boundaries (phantom dependency elimination) and sub-second cached builds/tests in local development and CI.
- **`create-kerith`**: Added new non-interactive flags (`--channels`, `--redis`, `--socketio`) for automated scaffolding in CI/E2E environments.

### Fixed

- A stale purge-cycle default that didn't match its intended value has been corrected.
- **`create-kerith`**: Fixed a wiring issue where certain channels were not properly integrated in the scaffolded app template.

### Known Limitations (alpha)

- `Message()` and `Stream()` (background messaging/streaming identifiers) are available to declare but don't yet run against real infrastructure — this is coming in a follow-up alpha.
- The `Gateway()` identifier (real-time/Socket.io) is still being finalized and isn't usable yet.
- Worker infrastructure connection settings are not yet configurable per-project — this is planned before beta.

---

## [1.8.2] - 2026-06-03

### @kerith/core

- **Rebranding**: Project renamed from Nodulus to **Kerith** (internal rename, no public API changes).
  - NPM package: `@vlynk-studios/nodulus-core` -> `@kerith/core`
  - CLI binary: `nodulus` -> `kerith`
  - Config file: `nodulus.config.*` -> `kerith.config.*`
  - NITS directory: `.nodulus/` -> `.kerith/`
  - Preload global: `__NODULUS_PRELOAD_CONFIG__` -> `__KERITH_PRELOAD_CONFIG__`
  - Generated tsconfig: `tsconfig.nodulus.json` -> `tsconfig.kerith.json`
  - IPC signal: `nodulus:shutdown` -> `kerith:shutdown`

### @kerith/eslint-plugin

- **Rebranding**: Plugin renamed from `@vlynk-studios/eslint-plugin-nodulus` to `@kerith/eslint-plugin`.
  - Rule prefix: `nodulus/*` -> `kerith/*`

---

## [1.8.1] - 2026-05-28

### @kerith/core

- **Bug Fix**: Fixed a failing test in `tsconfig-generator.test.ts` due to a mismatch in log emission levels.
- **Internal**: Re-triaged items N-50, N-51, N-55 into the resolved section of Backlog.md.

### @kerith/eslint-plugin

- Version synchronized with `@kerith/core@1.8.1`. No new rules or behavioral changes.

---

## [1.8.0] - 2026-05-27

### nodulus-core

- **Configuration Unification**: `createApp()` no longer accepts declarative configuration options.
- **Graceful Shutdown**: `onShutdown` hook moved to `nodulus.listen(server, { onShutdown })`.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.8.0`. No new rules or behavioral changes.

---

## [1.7.0] - 2026-05-25

### nodulus-core

- **Alias system**: `nodulus.config.ts` as the single source of truth; automatic `tsconfig.nodulus.json` generation.
- **Module boundaries**: `RELATIVE_BOUNDARY_VIOLATION` for relative imports crossing module directories.
- **REGLA-22**: import scanner filters by active Nodulus aliases.

### eslint-plugin-nodulus

- `no-private-imports` reports `relativeBoundary` for cross-module relative imports.

---

## [1.6.0] - 2026-05-24

### nodulus-core

- Verification Triangle reconciler unit tests.
- Hardened `loadNitsRegistry()` validation.
- `INVALID_ESM_ENV` on non-ESM setups.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.6.0`. No new rules or behavioral changes.

---

## [1.5.8] - 2026-05-17

### nodulus-core

- **`nodulus check` Redesign**: Ayu Dark-themed report via `check-reporter.ts`.
- `--verbose` shows combined Architecture + Identity table.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.5.8`. No new rules or behavioral changes.

---

## [1.5.7] - 2026-05-16

### nodulus-core

- **NITS Delete Detection**: Shadow File ID-based move vs delete detection.
- Layer 1 and Layer 2 guards against build artifact contamination.
- Windows cross-platform path normalization.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.5.7`. No new rules or behavioral changes.

---

## [1.5.5] - 2026-05-11

### nodulus-core

- Shadow File (`.nodulus`): persistent module identity per directory.
- NITS resolution: Shadow File ID > path > Jaccard.
- `create-module` auto-generates the shadow file.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.5.5`. No new rules or behavioral changes.

---

## [1.5.3] - 2026-05-09

### nodulus-core

- Pino logger integration.
- `NODULUS_LOG_FORMAT` env var.
- `useLogger()` spawns Pino child loggers.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.5.3`. No new rules or behavioral changes.

---

## [1.5.2] - 2026-05-08

### nodulus-core

- `create-module` opt-in flags (`--service`, `--routes`, `--full`).
- NITS IDs hidden by default in `nodulus check` output.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.5.2`. No new rules or behavioral changes.

---

## [1.5.1] - 2026-05-07

### nodulus-core

- Integration test suite (`scenarios.test.ts`).
- Single root-level glob replaces per-module globs.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.5.1`. No new rules or behavioral changes.

---

## [1.5.0] - 2026-05-01

> **Headline: Runtime Pre-loader.** ESM aliases now available in top-level import statements.

### nodulus-core

- Runtime pre-loader hook via `node:module`.
- `nodulus sync-preload`: generates `.nodulus/preload.js`.
- `nodulus dev`: drop-in dev server with auto preload injection.
- Graceful shutdown via `nodulus.listen()`.
- `useLogger(name)` public API.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.5.0`. No new rules or behavioral changes.

---

## [1.4.0] - 2026-04-23

> **Headline: NITS + Alias Robustness.**

### nodulus-core

- NITS: stable `mod_{hex}` IDs persisted in `.nodulus/registry.json`.
- Alias Robustness Engine (P1-P7): complete overhaul.
- Bootstrap resilience: NITS as non-blocking audit layer.

### eslint-plugin-nodulus

- Version synchronized with `nodulus-core@1.4.0`. No new rules or behavioral changes.

---

## [1.3.1] - 2026-04-12

### nodulus-core

- Fixed NPM provenance publishing.
- Express v5 forward-compatibility hardening.

### eslint-plugin-nodulus

- Fixed NPM provenance failure.
- `plugin.meta.version` read dynamically from `package.json`.
- `no-undeclared-imports` reads `tsconfig.json` path mappings.

---

## [1.3.0] - 2026-04-12

> **Headline: ESLint Plugin - Initial Public Release.**

### nodulus-core

- NITS registry corruption warning with soft reset.
- `@domain/*` cross-module import support.

### eslint-plugin-nodulus Initial Release

- `no-private-imports` rule.
- `no-undeclared-imports` rule.
- `recommended` flat-config preset.

---

## [1.2.6] - 2026-04-11

### nodulus-core

- Publish CI version validation before npm dispatch.
- `UNDECLARED_IMPORT` runtime guard in strict mode.

---

## [1.2.5] - 2026-04-11

### nodulus-core

- NITS preview: stable `mod_{hex}` IDs first introduced.
- ESM hook singleton promise pattern.

---

## [1.2.0] - 2026-04-09

### nodulus-core

- `nodulus check`: static analysis with Acorn AST.
- `--strict` and `--format json` modes.

---

## [1.1.0] - 2026-04-08

### nodulus-core

- Centralized `getCallerInfo` into `src/core/caller.ts`.
- `nodulus --version` reads dynamically from `package.json`.
- `ERROR_MESSAGES` deprecated (removed in v2.0.0).

---

## [1.0.0] - 2026-04-05

> **Headline: Initial Release.**

### nodulus-core Initial Release

- `createApp()` bootstrap pipeline.
- `Module()`, `Controller()`, `Service()`, `Repository()`, `Schema()` identifiers.
- ESM Aliases via Node.js Hooks API.
- `nodulus` CLI with `create-module` and `sync-tsconfig`.
- ESM-only. Node.js >= 20.6.0.
