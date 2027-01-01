# Error Taxonomy & Stability Policy

## Canonical Naming Conventions

- **Severity & error codes (`KerithErrorCode` / `SeverityCode`):** `UPPER_SNAKE_CASE` (for example, `DOMAIN_BOUNDARY_VIOLATION`, `INVALID_CONFIG_VALUE`).
- **`kerith check` violation types (`ViolationType`):** `kebab-case` (for example, `domain-boundary-violation`, `private-import`).
- **Mapping:** Every `ViolationType` maps 1:1 to a `SeverityCode` via `VIOLATION_TO_SEVERITY_CODE`.

## Families

Every code is assigned to exactly one family in `RULE_METADATA`:

- `config` — `kerith.config.*` parsing, validation, and alias declarations
- `declaration` — `Domain()`, `Module()`, `SubModule()`, `Service()`, `Repository()`, `Schema()` declarations
- `boundary` — Domain/module/submodule isolation and export contracts
- `alias` — Static and runtime alias discovery, conflicts, and resolution
- `shared` — Global `@shared` and domain `@<domain>/shared` boundaries
- `lifecycle` — Bootstrap, shutdown, pre-loader, and controller mounting
- `extension` — `@kerith/app` / `@kerith/identifiers` providers, bindings, and middleware
- `cli` — Command-line usage and argument validation (`CLI_ERROR`)
- `quality` — Coupling, size, depth, and unused-code heuristics
- `other` — Structured observability events (e.g. `NITS_DELETE_CONFIRMED`)

## Tiers

- **`invariant`** — Structural or boundary guarantee. Cannot be set to `off` or downgraded by configuration.
- **`policy`** — Advisory, heuristic, or configurable rule (e.g. `CIRCULAR_DEPENDENCY`, default `error`).
- **`operational`** — Non-rule operational error (CLI, config, lifecycle, extensions, runtime failures).

## Stability Policy

1. **Public contract:** `KerithError.code`, `KerithError.message`, `KerithError.details`, `KerithError.diagnostic`, and every `invariant`/`policy` code documented in [rules-and-errors.md](./rules-and-errors.md) are stable across minor versions once 2.0.0 is released.
2. **Renames & deprecations:** If a code is ever renamed, the previous name must remain accepted as a deprecated alias for at least one minor version and be recorded in `MIGRATION.md`.
3. **Reserved codes:** Codes used by ecosystem packages (such as `@kerith/app`) remain in `KerithErrorCode` even if not thrown directly by `@kerith/core`.
4. **Operational codes:** `CLI_ERROR` covers command-line usage/argument errors; future specific CLI codes may be introduced without removing `CLI_ERROR`.
