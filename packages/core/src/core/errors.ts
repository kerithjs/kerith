export type KerithErrorCode =
  | "MODULE_NOT_FOUND"
  | "DUPLICATE_MODULE"
  | "DUPLICATE_DOMAIN"
  | "DOMAIN_NESTED"
  | "DOMAIN_MISSING_FACADE"
  | "DUPLICATE_SUBMODULE"
  | "SUBMODULE_NESTED"
  | "SUBMODULE_OUTSIDE_FOLDER"
  | "UNKNOWN_MODULE_OPTION"
  | "DUPLICATE_MODULE_IMPORT"
  | "DUPLICATE_MODULE_EXPORT"
  | "DUPLICATE_MODULE_SHARED"
  | "SELF_IMPORT"
  | "RESERVED_NAME"
  | "MODULE_SHARED_FOLDER"
  | "INVALID_MODULE_NAME"
  | "UNKNOWN_OPTION"
  | "DOMAIN_IN_IMPORTS"
  | "INVALID_MODULE_IMPORT"
  | "SUBMODULE_DOMAIN_BYPASS"
  | "NON_STATIC_CONFIG"
  | "UNKNOWN_CONFIG_OPTION"
  | "INVALID_CONFIG_VALUE"
  | "ORIGIN_NOT_FOUND"
  | "PARENT_MODULE_NOT_FOUND"
  | "INVALID_DECLARATION"
  | "INVALID_DOMAIN_DECLARATION"
  | "INVALID_SUBMODULE_DECLARATION"
  | "MISSING_IMPORT"
  | "UNDECLARED_IMPORT"
  | "CIRCULAR_DEPENDENCY"
  | "EXPORT_MISMATCH"
  | "FACADE_EXPORT_MISMATCH"
  | "MODULE_NON_LITERAL_OPTIONS"
  | "EXPORT_DEFAULT_FORBIDDEN"
  | "INDEX_BUSINESS_LOGIC"
  | "CROSS_MODULE_REEXPORT"
  | "GLOBAL_SHARED_REEXPORT"
  | "EXPORT_STAR_FORBIDDEN"
  | "DOMAIN_SHARED_REEXPORT"
  | "SHARED_CONTAINS_IDENTIFIER"
  | "SHARED_MISSING_INDEX"
  | "INVALID_CONTROLLER"
  | "ALIAS_NOT_FOUND"
  | "ALIAS_INVALID"
  | "ALIAS_CONFLICT"
  | "CONFLICTING_ALIAS_NAME"
  | "ALIAS_RESERVED"
  | "INVALID_ALIAS_KEY"
  | "DUPLICATE_ALIAS"
  | "DUPLICATE_BOOTSTRAP"
  | "REGISTRY_MISSING_CONTEXT"
  | "INVALID_MODULE_DECLARATION"
  | "RELATIVE_BOUNDARY_VIOLATION"
  | "DOMAIN_BOUNDARY_VIOLATION"
  | "MODULE_SPACE_CONFLICT"
  | "DUPLICATE_SERVICE"
  | "DUPLICATE_REPOSITORY"
  | "DUPLICATE_SCHEMA"
  | "INVALID_ESM_ENV"
  | "CLI_ERROR"
  | "UNUSED_IMPORT"
  | "PRELOADER_REQUIRED"
  | "PRELOADER_VERSION_MISMATCH"
  | "MODULE_LOAD_TIMEOUT"
  // ─── NITS structured logging codes (not thrown as exceptions) ─────────────
  /**
   * Emitted via structured log when the reconciler confirms that a stale module
   * is a real deletion (its shadow ID is absent from all discovered modules in
   * the current cycle). Used for observability only — never passed to `new KerithError()`.
   * @since v1.5.5
   */
  | "NITS_DELETE_CONFIRMED"
  // ─── Part 2 — Shared system violation codes ───────────────────────────────
  /**
   * Module imports `@shared` (or a subpath) without declaring it in `shared[]`.
   * @since v2.0.0-alpha.1
   */
  | "UNDECLARED_SHARED"
  /**
   * Module declares `@shared` in `shared[]` but no source file imports it.
   * @since v2.0.0-alpha.1 (detected via kerith check, not thrown at runtime)
   */
  | "UNUSED_SHARED"
  /**
   * Module from a foreign domain imports `@{domain}/shared`.
   * @since v2.0.0-alpha.1 (detected via kerith check, not thrown at runtime)
   */
  | "SHARED_SCOPE_VIOLATION"
  /**
   * A shared alias was placed in `imports[]` instead of `shared[]`.
   * @since v2.0.0-alpha.1
   */
  | "SHARED_IN_IMPORTS"
  /**
   * A module name was placed in `shared[]` instead of `imports[]`.
   * @since v2.0.0-alpha.1
   */
  | "MODULE_IN_SHARED"
  /**
   * Shared code imports from a business module or domain facade.
   * @since v2.0.0-alpha.1
   */
  | "SHARED_IMPORTS_BUSINESS"
  // ─── Extension API — identifier registration codes ────────────────────────
  /**
   * An identifier registered via `@kerith/identifiers` (or any third-party
   * extension) has an invalid name: empty string, non-string value, or a value
   * that does not match the allowed identifier name pattern.
   *
   * Hard error — thrown unconditionally regardless of `--strict` mode.
   * @since v2.0.0-alpha.1
   */
  | "INVALID_IDENTIFIER_NAME"
  /**
   * Two identifiers in the **Alias channel** (`Client`, `Config`, `Provider`,
   * `Store`, `Vault`, `Publisher`, `Tracer`, `Gateway`) were registered with
   * the same name inside the same module.
   * @since v2.0.0-alpha.1
   */
  | "DUPLICATE_ALIAS_IDENTIFIER"
  /**
   * Two identifiers in the **Middleware channel** (`Guard`, `RateLimit`,
   * `Firewall`, `Middleware`, `Interceptor`, `Pipe`, `Filter`, `Webhook`) were
   * registered with the same name inside the same module.
   * @since v2.0.0-alpha.1
   */
  | "DUPLICATE_MIDDLEWARE_IDENTIFIER"
  /**
   * Two identifiers in the **Schedule channel** (`Cron`, `Daemon`,
   * `HealthCheck`, `Probe`) were registered with the same name inside the same
   * module.
   * @since v2.0.0-alpha.1
   */
  | "DUPLICATE_SCHEDULE_IDENTIFIER"
  /**
   * Two identifiers in the **Binding channel** (`Worker`, `Processor`,
   * `Batch`, `Message`, `Subscriber`, `Saga`, `Choreography`, `SSE`,
   * `Metric`) were registered with the same name inside the same module.
   * @since v2.0.0-alpha.1
   */
  | "DUPLICATE_BINDING_IDENTIFIER"
  /**
   * Two extension providers (AliasProvider, MiddlewareResolver, ScheduleProvider,
   * or BindingProvider) were registered with the same name. Providers are global
   * and their names must be unique.
   * @since v2.0.0-alpha.1
   */
  | "DUPLICATE_EXTENSION_PROVIDER"
  /**
   * A peer dependency required by a `@kerith/app` adapter (e.g. `bullmq` for
   * queue support, `node-cron` for scheduling, `socket.io` for real-time,
   * `@opentelemetry/api` for tracing) is not installed in the user's project.
   *
   * The code lives in `@kerith/core` so that `KerithError` can carry it;
   * the error is always thrown by the adapter layer in `@kerith/app`.
   * @since v2.0.0-alpha.1
   */
  | "MISSING_PEER_DEPENDENCY"
  /**
   * A `Cron()` identifier was declared with a syntactically invalid cron
   * expression (wrong number of fields, illegal characters, out-of-range
   * values).
   *
   * The code lives in `@kerith/core` so that `KerithError` can carry it;
   * the error is thrown by the Cron executor in `@kerith/app` at bootstrap.
   * @since v2.0.0-alpha.1
   */
  | "INVALID_CRON_EXPRESSION"
  /**
   * The factory of an alias identifier (`Config`, `Client`, `Store`,
   * `Provider`, `Adapter`) threw synchronously or rejected during resolution.
   * The original error is preserved as `error.cause`.
   *
   * Tier: `[app]` — the factory is user code.
   * @since v2.0.0-alpha.1
   */
  | "ALIAS_FACTORY_FAILED"
  /**
   * The factory of an alias identifier did not resolve within the configured
   * `timeout` milliseconds. The factory promise is left running (cannot be
   * cancelled) but the alias resolution rejects immediately.
   *
   * Common cause: a cycle between aliases resolved via dynamic imports
   * (a TLA that never settles). The error message includes a hint when
   * other aliases are currently in-flight.
   *
   * Tier: `[app]` — the factory is user code.
   * @since v2.0.0-alpha.1
   */
  | "ALIAS_FACTORY_TIMEOUT"
  /**
   * A direct or indirect cycle between alias factories was detected at
   * declaration time or during static analysis. At runtime the cycle
   * manifests as an `ALIAS_FACTORY_TIMEOUT`; this code is reserved for
   * structural/static detection.
   *
   * Tier: `[system]`.
   * @since v2.0.0-alpha.1
   */
  | "ALIAS_CIRCULAR"
  /**
   * A BindingProvider (e.g., Worker, Message, Subscriber) failed during
   * its `bind()` execution. This is a fail-fast error that aborts the
   * bootstrap process to prevent the application from running with a
   * critical integration (e.g., queue, database) in a broken state.
   *
   * The error wraps the underlying engine error (BullMQ, Redis, etc.)
   * with the provider name for clear attribution.
   * @since v2.0.0-alpha.1
   */
  | "BINDING_EXECUTION_FAILED"
  /**
   * A MiddlewareResolver (e.g., Guard, RateLimit, Middleware) failed during
   * its `getHandlers()` execution during controller mounting. This is a fail-fast
   * error that aborts the bootstrap process to prevent the application from
   * running with a misconfigured middleware (e.g., a guard that throws during
   * handler resolution).
   *
   * The error wraps the underlying error with the resolver name and file path
   * for clear attribution.
   * @since v2.0.0-alpha.1
   */
  | "MIDDLEWARE_RESOLUTION_FAILED"
  /**
   * An environment variable required by an adapter (e.g., Redis connection
   * settings for BullMQ) has an invalid value. This is a configuration error
   * that prevents the application from starting with a malformed environment.
   *
   * The error message includes the variable name and the invalid value received.
   * @since v2.0.0-alpha.1
   */
  | "INVALID_ENV_CONFIG";

import type { Diagnostic } from './diagnostic.js';

export class KerithError extends Error {
  readonly code: KerithErrorCode;
  readonly details?: string;
  readonly diagnostic?: Diagnostic;

  constructor(
    code: KerithErrorCode,
    message: string,
    details?: string,
    options?: { cause?: unknown; diagnostic?: Diagnostic },
  ) {
    super(message, options);
    this.name = "KerithError";
    this.code = code;
    this.details = details;
    this.diagnostic = options?.diagnostic;
    if (options?.cause !== undefined && (this as any).cause === undefined) {
      (this as any).cause = options.cause;
    }
  }
}
