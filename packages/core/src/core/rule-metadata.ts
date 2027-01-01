import type { SeverityCode } from './severity-table.js';

export type RuleFamily =
  | 'shared'
  | 'boundary'
  | 'declaration'
  | 'alias'
  | 'config'
  | 'lifecycle'
  | 'extension'
  | 'cli'
  | 'quality'
  | 'other';

export type EmissionContext = 'runtime' | 'check' | 'both' | 'unknown';

export interface RuleMetadata {
  /** Logical family used to group entries in generated documentation. */
  family: RuleFamily;
  /** Rule ID(s) from source comments/specs, `'none'` when none exists, or `undefined` when not audited yet. */
  ruleId?: string;
  /** Where the code is actually emitted today. */
  emittedIn: EmissionContext;
  /** Message template observed in code, or `undefined` when not audited yet. */
  message?: string;
  /** Grounded root cause in English (no internal file paths), or `undefined` when not audited yet. */
  cause?: string;
  /** Grounded fix/suggestion in English, or `undefined` when not audited yet. */
  fix?: string;
  /** Optional invalid code example grounded in tests/rules. */
  badExample?: string;
  /** Optional valid code example grounded in tests/rules. */
  goodExample?: string;
  /**
   * Test file asserting both the invalid and valid examples and the emitted code.
   * Required when `verified` is `true`.
   */
  verifiedByTest?: string;
  /**
   * `true` ONLY when `message`, `ruleId` (or `'none'`), `emittedIn`, and a
   * paired invalid/valid test (`verifiedByTest`) all exist.
   */
  verified: boolean;
}

const unaudited = (family: RuleFamily): RuleMetadata => ({
  family,
  emittedIn: 'unknown',
  verified: false,
});

/**
 * Metadata registry for every code in `SEVERITY_TABLE`.
 * Typed as `Record<SeverityCode, RuleMetadata>` so adding a severity code
 * without metadata fails TypeScript compilation.
 *
 * Current review batch: **`shared` family (11 codes audited)**.
 * Entries remain `verified: false` until backed by a paired invalid/valid test.
 */
export const RULE_METADATA: Record<SeverityCode, RuleMetadata> = {
  // ─── Family: shared (AUDITED — awaiting paired example tests for verified: true) ─
  UNDECLARED_SHARED: {
    family: 'shared',
    ruleId: 'R267 / R269 / R270',
    emittedIn: 'both',
    message: 'Module "<name>" declares "<sharedAlias>" in shared[] but it is not a valid shared alias; only exact "@shared" is valid.',
    cause: 'A module imports `@shared` without declaring it in `shared[]`, declares an invalid/duplicate entry in `shared[]`, or declares `@shared` when no global shared folder exists.',
    fix: 'Declare `shared: [\'@shared\']` at most once in `Module()`, and ensure the global shared directory exists.',
    badExample: `Module('orders', { imports: [] });\nimport { formatDate } from '@shared';`,
    goodExample: `Module('orders', { imports: [], shared: ['@shared'] });\nimport { formatDate } from '@shared';`,
    verified: false,
  },
  UNUSED_SHARED: {
    family: 'shared',
    ruleId: 'none',
    emittedIn: 'check',
    message: 'Module "<name>" declares "<sharedDecl>" in shared[] but never imports from it.',
    cause: 'A module declares a shared alias in `shared[]`, but none of its source files import from it.',
    fix: 'Remove the unused alias from `shared[]` in `Module()`, or import from it.',
    badExample: `Module('orders', { shared: ['@shared'] });\n// no imports from @shared`,
    goodExample: `Module('orders', { shared: [] });`,
    verified: false,
  },
  SHARED_SCOPE_VIOLATION: {
    family: 'shared',
    ruleId: 'SHD-023 / SHD-049',
    emittedIn: 'both',
    message: `'<@domain>/shared' is only available within the '<domain>' domain.`,
    cause: 'A module from another domain imports `@<domain>/shared` directly, via a relative path into `_shared`, or through a configured alias.',
    fix: 'Move the shared resource to global `@shared` if it must be used across domains.',
    badExample: `// inside domain "billing"\nimport { helper } from '@users/shared';`,
    goodExample: `// move helper into src/shared/\nimport { helper } from '@shared';`,
    verified: false,
  },
  SHARED_CONTAINS_IDENTIFIER: {
    family: 'shared',
    ruleId: 'SHG-039 / DOM-066',
    emittedIn: 'both',
    message: '<scopeDescription> cannot contain Kerith identifier <type>("<name>").',
    cause: 'A global shared directory or a domain `_shared` directory contains a Kerith identifier such as `Module()`, `Domain()`, or `SubModule()`.',
    fix: 'Remove the identifier call from the shared directory or move the file outside shared.',
    badExample: `// src/shared/orders.ts\nModule('orders');`,
    goodExample: `// src/modules/orders/index.ts\nModule('orders');`,
    verified: false,
  },
  SHARED_MISSING_INDEX: {
    family: 'shared',
    ruleId: 'SHG-018b / DOM-074',
    emittedIn: 'both',
    message: 'Global shared directory is missing an index file (index.ts, index.js, index.mts, or index.mjs).',
    cause: 'A global `shared/` directory or domain `_shared/` directory exists without an `index.ts`, `index.js`, `index.mts`, or `index.mjs` file.',
    fix: 'Create an `index.ts` file inside the shared/`_shared` directory, or remove the empty folder.',
    verified: false,
  },
  SHARED_IN_IMPORTS: {
    family: 'shared',
    ruleId: 'none',
    emittedIn: 'both',
    message: 'Module "<name>" declares "<importEntry>" in imports[] but it is a shared alias.',
    cause: 'A shared alias was placed in `imports[]` instead of `shared[]` in `Module()`.',
    fix: 'Move the shared alias from `imports[]` to `shared[]` in `Module()`.',
    badExample: `Module('orders', { imports: ['@shared'] });`,
    goodExample: `Module('orders', { shared: ['@shared'] });`,
    verified: false,
  },
  MODULE_IN_SHARED: {
    family: 'shared',
    ruleId: 'none',
    emittedIn: 'both',
    message: 'Module "<name>" declares "<sharedAlias>" in shared[] but it is a Kerith module alias.',
    cause: 'A Kerith module name or alias was placed in `shared[]` instead of `imports[]` in `Module()`.',
    fix: 'Move the module alias from `shared[]` to `imports[]` in `Module()`.',
    badExample: `Module('orders', { shared: ['users'] });`,
    goodExample: `Module('orders', { imports: ['users'] });`,
    verified: false,
  },
  SHARED_IMPORTS_BUSINESS: {
    family: 'shared',
    ruleId: 'R285 / R305',
    emittedIn: 'both',
    message: '<scopeLabel> imports business target <targetLabel> via "<specifier>".',
    cause: 'A file inside global `@shared` or domain `@<domain>/shared` imports from a business module or domain facade.',
    fix: 'Move the shared contract into the appropriate shared directory or invert the dependency.',
    verified: false,
  },
  SHARED_NON_LITERAL_DYNAMIC_IMPORT: {
    family: 'shared',
    ruleId: 'SHG-047',
    emittedIn: 'check',
    message: '<scopeLabel> uses non-literal dynamic import "import(<expression>)" which cannot be statically verified against shared boundaries.',
    cause: 'A file inside shared uses `import(...)` with a non-literal expression that cannot be statically checked against shared boundaries.',
    fix: 'Use a static string literal in `import()` or avoid dynamic imports inside the shared directory.',
    verified: false,
  },
  GLOBAL_SHARED_REEXPORT: {
    family: 'shared',
    ruleId: 'none',
    emittedIn: 'both',
    message: 'The index of module "<name>" reexports global shared symbols from "<specifier>".',
    cause: 'A module or submodule `index` file re-exports symbols from `@shared` (or `@shared/*`).',
    fix: 'Do not expose global shared symbols as part of this module contract.',
    verified: false,
  },
  DOMAIN_SHARED_REEXPORT: {
    family: 'shared',
    ruleId: 'none',
    emittedIn: 'both',
    message: 'The index of module "<name>" reexports shared symbols from its domain facade "<specifier>".',
    cause: 'A module or submodule `index` file re-exports symbols from a domain shared alias (`@<domain>/shared`).',
    fix: 'Remove the domain shared symbols from the module contract.',
    verified: false,
  },

  // ─── Remaining families (not yet audited) ──────────────────────────────────
  MODULE_NOT_FOUND: unaudited('declaration'),
  DUPLICATE_MODULE: unaudited('declaration'),
  DUPLICATE_DOMAIN: unaudited('declaration'),
  DOMAIN_NESTED: unaudited('declaration'),
  DOMAIN_MISSING_FACADE: unaudited('boundary'),
  DUPLICATE_SUBMODULE: unaudited('declaration'),
  SUBMODULE_NESTED: unaudited('declaration'),
  SUBMODULE_OUTSIDE_FOLDER: unaudited('declaration'),
  UNKNOWN_MODULE_OPTION: unaudited('declaration'),
  DUPLICATE_MODULE_IMPORT: unaudited('declaration'),
  DUPLICATE_MODULE_EXPORT: unaudited('declaration'),
  DUPLICATE_MODULE_SHARED: unaudited('declaration'),
  SELF_IMPORT: unaudited('boundary'),
  RESERVED_NAME: unaudited('declaration'),
  MODULE_SHARED_FOLDER: unaudited('declaration'),
  INVALID_MODULE_NAME: unaudited('declaration'),
  UNKNOWN_OPTION: unaudited('declaration'),
  DOMAIN_IN_IMPORTS: unaudited('boundary'),
  INVALID_MODULE_IMPORT: unaudited('declaration'),
  NON_STATIC_CONFIG: unaudited('config'),
  UNKNOWN_CONFIG_OPTION: unaudited('config'),
  INVALID_CONFIG_VALUE: unaudited('config'),
  ORIGIN_NOT_FOUND: unaudited('config'),
  PARENT_MODULE_NOT_FOUND: unaudited('declaration'),
  INVALID_DECLARATION: unaudited('declaration'),
  INVALID_DOMAIN_DECLARATION: unaudited('declaration'),
  INVALID_SUBMODULE_DECLARATION: unaudited('declaration'),
  INVALID_MODULE_DECLARATION: unaudited('declaration'),
  INVALID_CONTROLLER: unaudited('lifecycle'),
  ALIAS_NOT_FOUND: unaudited('alias'),
  ALIAS_INVALID: unaudited('alias'),
  ALIAS_RESERVED: unaudited('config'),
  INVALID_ALIAS_KEY: unaudited('config'),
  DUPLICATE_ALIAS: unaudited('config'),
  DUPLICATE_BOOTSTRAP: unaudited('lifecycle'),
  REGISTRY_MISSING_CONTEXT: unaudited('lifecycle'),
  DUPLICATE_SERVICE: unaudited('declaration'),
  DUPLICATE_REPOSITORY: unaudited('declaration'),
  DUPLICATE_SCHEMA: unaudited('declaration'),
  INVALID_ESM_ENV: unaudited('lifecycle'),
  CLI_ERROR: unaudited('cli'),
  PRELOADER_REQUIRED: unaudited('lifecycle'),
  PRELOADER_VERSION_MISMATCH: unaudited('lifecycle'),
  MODULE_LOAD_TIMEOUT: unaudited('lifecycle'),
  INVALID_IDENTIFIER_NAME: unaudited('extension'),
  DUPLICATE_ALIAS_IDENTIFIER: unaudited('extension'),
  DUPLICATE_MIDDLEWARE_IDENTIFIER: unaudited('extension'),
  DUPLICATE_SCHEDULE_IDENTIFIER: unaudited('extension'),
  DUPLICATE_BINDING_IDENTIFIER: unaudited('extension'),
  DUPLICATE_EXTENSION_PROVIDER: unaudited('extension'),
  MISSING_PEER_DEPENDENCY: unaudited('extension'),
  INVALID_CRON_EXPRESSION: unaudited('extension'),
  ALIAS_FACTORY_FAILED: unaudited('alias'),
  ALIAS_FACTORY_TIMEOUT: unaudited('alias'),
  ALIAS_CIRCULAR: unaudited('alias'),
  BINDING_EXECUTION_FAILED: unaudited('extension'),
  MIDDLEWARE_RESOLUTION_FAILED: unaudited('extension'),
  INVALID_ENV_CONFIG: unaudited('config'),
  EXPORT_MISMATCH: unaudited('boundary'),
  FACADE_EXPORT_MISMATCH: unaudited('boundary'),
  RELATIVE_BOUNDARY_VIOLATION: unaudited('boundary'),
  NITS_DELETE_CONFIRMED: unaudited('other'),
  MISSING_IMPORT: unaudited('boundary'),
  UNDECLARED_IMPORT: unaudited('boundary'),
  UNUSED_IMPORT: unaudited('quality'),
  CIRCULAR_DEPENDENCY: unaudited('boundary'),
  DOMAIN_BOUNDARY_VIOLATION: unaudited('boundary'),
  MODULE_SPACE_CONFLICT: unaudited('boundary'),
  ALIAS_CONFLICT: unaudited('alias'),
  CONFLICTING_ALIAS_NAME: unaudited('alias'),
  UNDECLARED_EXPORT: unaudited('boundary'),
  MODULE_NON_LITERAL_OPTIONS: unaudited('declaration'),
  EXPORT_DEFAULT_FORBIDDEN: unaudited('boundary'),
  INDEX_BUSINESS_LOGIC: unaudited('quality'),
  CROSS_MODULE_REEXPORT: unaudited('boundary'),
  EXPORT_STAR_FORBIDDEN: unaudited('boundary'),
  PRIVATE_IMPORT: unaudited('boundary'),
  SUBMODULE_DIRECT_SIBLING: unaudited('boundary'),
  SUBMODULE_DOMAIN_BYPASS: unaudited('boundary'),
  UNDECLARED_ALIAS: unaudited('alias'),
  ALIAS_CYCLE: unaudited('alias'),
  ALIAS_SCAN_ERROR: unaudited('alias'),
  FAN_OUT_HIGH: unaudited('quality'),
  FAN_IN_HIGH: unaudited('quality'),
  DEEP_IMPORT: unaudited('boundary'),
  MODULE_DEPTH_EXCEEDED: unaudited('quality'),
  MODULE_TOO_LARGE: unaudited('quality'),
  TOO_MANY_SUBMODULES: unaudited('quality'),
  TOO_MANY_EXPORTS: unaudited('quality'),
  UNUSED_EXPORT: unaudited('quality'),
  EMPTY_MODULE: unaudited('quality'),
  INDEX_HYGIENE: unaudited('quality'),
  ALIAS_INTO_MODULE: unaudited('alias'),
  ALIAS_NPM_COLLISION: unaudited('alias'),
  SUBMODULE_STALE_IDENTITY: unaudited('other'),
};
