# Rules and Errors Reference

> This reference is auto-generated from the Kerith severity table and rule metadata. Do not edit manually.

## Severity scale

- **`error`** — Blocking failure: aborts bootstrap or exits `kerith check` with code `1`.
- **`warn`** — Non-blocking diagnostic: logged/reported; blocks `kerith check` when warnings exceed `--max-warnings` (default: unlimited). `--strict` is a deprecated alias for `--max-warnings 0`.
- **`off`** — Disabled in that context. Never allowed for `tier: invariant` rules.

Policy overrides are configured as `rules.<CODE>: "off" | "warn" | "error"` in `kerith.config`; invariant and operational codes ignore overrides.

> **What `lint: off` means:** Either no ESLint rule exists for that code in `@kerith/eslint-plugin` yet, or the rule is not enabled in the recommended ESLint config.

## Tiers

- **`invariant`** — Structural or boundary guarantee that cannot be `off` or downgraded by config.
- **`policy`** — Advisory, heuristic, or configurable rule (for example, `CIRCULAR_DEPENDENCY`, which defaults to `error`).
- **`operational`** — Non-rule operational error (CLI, config, lifecycle, extensions, runtime failures).

## Family: `shared`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `DOMAIN_SHARED_REEXPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | both | none |
| `GLOBAL_SHARED_REEXPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | both | none |
| `MODULE_IN_SHARED` | `policy` | `warn` | `error` | `error` | `error` | `error` | `off` | both | none |
| `SHARED_CONTAINS_IDENTIFIER` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | both | SHG-039 / DOM-066 |
| `SHARED_IMPORTS_BUSINESS` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | both | R285 / R305 |
| `SHARED_IN_IMPORTS` | `policy` | `warn` | `error` | `error` | `error` | `error` | `off` | both | none |
| `SHARED_MISSING_INDEX` | `policy` | `warn` | `error` | `error` | `error` | `error` | `off` | both | SHG-018b / DOM-074 |
| `SHARED_NON_LITERAL_DYNAMIC_IMPORT` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | check | SHG-047 |
| `SHARED_SCOPE_VIOLATION` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | both | SHD-023 / SHD-049 |
| `UNDECLARED_SHARED` | `policy` | `warn` | `error` | `warn` | `error` | `error` | `warn` | both | R267 / R269 / R270 |
| `UNUSED_SHARED` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | check | none |

### `DOMAIN_SHARED_REEXPORT`

- **Emitted in:** both
- **Rule ID:** none
- **Message:** The index of module "<name>" reexports shared symbols from its domain facade "<specifier>".
- **Cause:** A module or submodule `index` file re-exports symbols from a domain shared alias (`@<domain>/shared`).
- **Fix:** Remove the domain shared symbols from the module contract.

### `GLOBAL_SHARED_REEXPORT`

- **Emitted in:** both
- **Rule ID:** none
- **Message:** The index of module "<name>" reexports global shared symbols from "<specifier>".
- **Cause:** A module or submodule `index` file re-exports symbols from `@shared` (or `@shared/*`).
- **Fix:** Do not expose global shared symbols as part of this module contract.

### `MODULE_IN_SHARED`

- **Emitted in:** both
- **Rule ID:** none
- **Message:** Module "<name>" declares "<sharedAlias>" in shared[] but it is a Kerith module alias.
- **Cause:** A Kerith module name or alias was placed in `shared[]` instead of `imports[]` in `Module()`.
- **Fix:** Move the module alias from `shared[]` to `imports[]` in `Module()`.

**Invalid:**

```ts
Module('orders', { shared: ['users'] });
```

**Valid:**

```ts
Module('orders', { imports: ['users'] });
```

### `SHARED_CONTAINS_IDENTIFIER`

- **Emitted in:** both
- **Rule ID:** SHG-039 / DOM-066
- **Message:** <scopeDescription> cannot contain Kerith identifier <type>("<name>").
- **Cause:** A global shared directory or a domain `_shared` directory contains a Kerith identifier such as `Module()`, `Domain()`, or `SubModule()`.
- **Fix:** Remove the identifier call from the shared directory or move the file outside shared.

**Invalid:**

```ts
// src/shared/orders.ts
Module('orders');
```

**Valid:**

```ts
// src/modules/orders/index.ts
Module('orders');
```

### `SHARED_IMPORTS_BUSINESS`

- **Emitted in:** both
- **Rule ID:** R285 / R305
- **Message:** <scopeLabel> imports business target <targetLabel> via "<specifier>".
- **Cause:** A file inside global `@shared` or domain `@<domain>/shared` imports from a business module or domain facade.
- **Fix:** Move the shared contract into the appropriate shared directory or invert the dependency.

### `SHARED_IN_IMPORTS`

- **Emitted in:** both
- **Rule ID:** none
- **Message:** Module "<name>" declares "<importEntry>" in imports[] but it is a shared alias.
- **Cause:** A shared alias was placed in `imports[]` instead of `shared[]` in `Module()`.
- **Fix:** Move the shared alias from `imports[]` to `shared[]` in `Module()`.

**Invalid:**

```ts
Module('orders', { imports: ['@shared'] });
```

**Valid:**

```ts
Module('orders', { shared: ['@shared'] });
```

### `SHARED_MISSING_INDEX`

- **Emitted in:** both
- **Rule ID:** SHG-018b / DOM-074
- **Message:** Global shared directory is missing an index file (index.ts, index.js, index.mts, or index.mjs).
- **Cause:** A global `shared/` directory or domain `_shared/` directory exists without an `index.ts`, `index.js`, `index.mts`, or `index.mjs` file.
- **Fix:** Create an `index.ts` file inside the shared/`_shared` directory, or remove the empty folder.

### `SHARED_NON_LITERAL_DYNAMIC_IMPORT`

- **Emitted in:** check
- **Rule ID:** SHG-047
- **Message:** <scopeLabel> uses non-literal dynamic import "import(<expression>)" which cannot be statically verified against shared boundaries.
- **Cause:** A file inside shared uses `import(...)` with a non-literal expression that cannot be statically checked against shared boundaries.
- **Fix:** Use a static string literal in `import()` or avoid dynamic imports inside the shared directory.

### `SHARED_SCOPE_VIOLATION`

- **Emitted in:** both
- **Rule ID:** SHD-023 / SHD-049
- **Message:** '<@domain>/shared' is only available within the '<domain>' domain.
- **Cause:** A module from another domain imports `@<domain>/shared` directly, via a relative path into `_shared`, or through a configured alias.
- **Fix:** Move the shared resource to global `@shared` if it must be used across domains.

**Invalid:**

```ts
// inside domain "billing"
import { helper } from '@users/shared';
```

**Valid:**

```ts
// move helper into src/shared/
import { helper } from '@shared';
```

### `UNDECLARED_SHARED`

- **Emitted in:** both
- **Rule ID:** R267 / R269 / R270
- **Message:** Module "<name>" declares "<sharedAlias>" in shared[] but it is not a valid shared alias; only exact "@shared" is valid.
- **Cause:** A module imports `@shared` without declaring it in `shared[]`, declares an invalid/duplicate entry in `shared[]`, or declares `@shared` when no global shared folder exists.
- **Fix:** Declare `shared: ['@shared']` at most once in `Module()`, and ensure the global shared directory exists.

**Invalid:**

```ts
Module('orders', { imports: [] });
import { formatDate } from '@shared';
```

**Valid:**

```ts
Module('orders', { imports: [], shared: ['@shared'] });
import { formatDate } from '@shared';
```

### `UNUSED_SHARED`

- **Emitted in:** check
- **Rule ID:** none
- **Message:** Module "<name>" declares "<sharedDecl>" in shared[] but never imports from it.
- **Cause:** A module declares a shared alias in `shared[]`, but none of its source files import from it.
- **Fix:** Remove the unused alias from `shared[]` in `Module()`, or import from it.

**Invalid:**

```ts
Module('orders', { shared: ['@shared'] });
// no imports from @shared
```

**Valid:**

```ts
Module('orders', { shared: [] });
```

## Family: `boundary`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `CIRCULAR_DEPENDENCY` | `policy` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `CROSS_MODULE_REEXPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | — | — |
| `DEEP_IMPORT` | `policy` | `off` | `off` | `off` | `off` | `off` | `warn` | — | — |
| `DOMAIN_BOUNDARY_VIOLATION` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | — | — |
| `DOMAIN_IN_IMPORTS` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DOMAIN_MISSING_FACADE` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `EXPORT_DEFAULT_FORBIDDEN` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | — | — |
| `EXPORT_MISMATCH` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | — | — |
| `EXPORT_STAR_FORBIDDEN` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | — | — |
| `FACADE_EXPORT_MISMATCH` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | — | — |
| `MISSING_IMPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `MODULE_SPACE_CONFLICT` | `policy` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `PRIVATE_IMPORT` | `policy` | `off` | `off` | `warn` | `error` | `off` | `error` | — | — |
| `RELATIVE_BOUNDARY_VIOLATION` | `invariant` | `error` | `error` | `error` | `error` | `error` | `error` | — | — |
| `SELF_IMPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `SUBMODULE_DIRECT_SIBLING` | `policy` | `warn` | `warn` | `warn` | `error` | `warn` | `off` | — | — |
| `SUBMODULE_DOMAIN_BYPASS` | `policy` | `warn` | `warn` | `warn` | `error` | `warn` | `warn` | — | — |
| `UNDECLARED_EXPORT` | `policy` | `off` | `warn` | `warn` | `error` | `warn` | `warn` | — | — |
| `UNDECLARED_IMPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `warn` | — | — |

## Family: `declaration`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `DOMAIN_NESTED` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_DOMAIN` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_MODULE` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_MODULE_EXPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_MODULE_IMPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_MODULE_SHARED` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_REPOSITORY` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_SCHEMA` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_SERVICE` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_SUBMODULE` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_DECLARATION` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_DOMAIN_DECLARATION` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_MODULE_DECLARATION` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_MODULE_IMPORT` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_MODULE_NAME` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_SUBMODULE_DECLARATION` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `MODULE_NON_LITERAL_OPTIONS` | `policy` | `off` | `warn` | `warn` | `error` | `warn` | `warn` | — | — |
| `MODULE_NOT_FOUND` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `MODULE_SHARED_FOLDER` | `policy` | `warn` | `error` | `error` | `error` | `error` | `off` | — | — |
| `PARENT_MODULE_NOT_FOUND` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `RESERVED_NAME` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `SUBMODULE_NESTED` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `SUBMODULE_OUTSIDE_FOLDER` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `UNKNOWN_MODULE_OPTION` | `policy` | `warn` | `warn` | `warn` | `error` | `warn` | `off` | — | — |
| `UNKNOWN_OPTION` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |

## Family: `alias`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `ALIAS_CIRCULAR` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `ALIAS_CONFLICT` | `policy` | `warn` | `error` | `error` | `error` | `error` | `off` | — | — |
| `ALIAS_CYCLE` | `policy` | `off` | `error` | `error` | `error` | `error` | `off` | — | — |
| `ALIAS_FACTORY_FAILED` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `ALIAS_FACTORY_TIMEOUT` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `ALIAS_INTO_MODULE` | `policy` | `off` | `off` | `error` | `error` | `off` | `off` | — | — |
| `ALIAS_INVALID` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `ALIAS_NOT_FOUND` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `ALIAS_NPM_COLLISION` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
| `ALIAS_SCAN_ERROR` | `policy` | `off` | `off` | `error` | `error` | `off` | `off` | — | — |
| `CONFLICTING_ALIAS_NAME` | `invariant` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `UNDECLARED_ALIAS` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |

## Family: `config`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `ALIAS_RESERVED` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_ALIAS` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_ALIAS_KEY` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_CONFIG_VALUE` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_ENV_CONFIG` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `NON_STATIC_CONFIG` | `policy` | `warn` | `warn` | `warn` | `error` | `warn` | `off` | — | — |
| `ORIGIN_NOT_FOUND` | `policy` | `warn` | `warn` | `warn` | `error` | `warn` | `off` | — | — |
| `UNKNOWN_CONFIG_OPTION` | `policy` | `warn` | `warn` | `warn` | `error` | `warn` | `off` | — | — |

## Family: `lifecycle`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `DUPLICATE_BOOTSTRAP` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_CONTROLLER` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_ESM_ENV` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `MODULE_LOAD_TIMEOUT` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `PRELOADER_REQUIRED` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `PRELOADER_VERSION_MISMATCH` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `REGISTRY_MISSING_CONTEXT` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |

## Family: `extension`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `BINDING_EXECUTION_FAILED` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_ALIAS_IDENTIFIER` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_BINDING_IDENTIFIER` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_EXTENSION_PROVIDER` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_MIDDLEWARE_IDENTIFIER` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `DUPLICATE_SCHEDULE_IDENTIFIER` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_CRON_EXPRESSION` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `INVALID_IDENTIFIER_NAME` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `MIDDLEWARE_RESOLUTION_FAILED` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |
| `MISSING_PEER_DEPENDENCY` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |

## Family: `cli`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `CLI_ERROR` | `operational` | `error` | `error` | `error` | `error` | `error` | `off` | — | — |

## Family: `quality`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `EMPTY_MODULE` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
| `FAN_IN_HIGH` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
| `FAN_OUT_HIGH` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
| `INDEX_BUSINESS_LOGIC` | `policy` | `off` | `warn` | `warn` | `error` | `warn` | `warn` | — | — |
| `INDEX_HYGIENE` | `policy` | `off` | `off` | `error` | `error` | `off` | `error` | — | — |
| `MODULE_DEPTH_EXCEEDED` | `policy` | `off` | `off` | `warn` | `error` | `off` | `warn` | — | — |
| `MODULE_TOO_LARGE` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
| `TOO_MANY_EXPORTS` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
| `TOO_MANY_SUBMODULES` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
| `UNUSED_EXPORT` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
| `UNUSED_IMPORT` | `policy` | `warn` | `error` | `warn` | `error` | `error` | `off` | — | — |

## Family: `other`

| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `NITS_DELETE_CONFIRMED` | `policy` | `off` | `off` | `off` | `off` | `off` | `off` | — | — |
| `SUBMODULE_STALE_IDENTITY` | `policy` | `off` | `off` | `warn` | `error` | `off` | `off` | — | — |
