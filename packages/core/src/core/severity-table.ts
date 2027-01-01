import type { KerithErrorCode } from './errors.js';
import type { ViolationType } from '../cli/lib/violations.js';

/**
 * Final severity scale shared across runtime, `kerith check`, and ESLint.
 *
 * - `'error'` — Blocking failure: aborts bootstrap or exits `check` with code `1`.
 * - `'warn'`  — Non-blocking diagnostic: logged/reported; blocks `check` only under `--strict`.
 * - `'off'`   — Disabled in that context. Never allowed for `tier: 'invariant'` rules.
 */
export type SeverityLevel = 'error' | 'warn' | 'off';

/**
 * Rule tier (D-2, A.3):
 * - `'invariant'`   — Structural or boundary guarantee that cannot be `'off'` or downgraded by config.
 * - `'policy'`      — Advisory, heuristic, or configurable rule (e.g. `CIRCULAR_DEPENDENCY`, default `'error'`).
 *                     User overrides (`rules.<CODE>: 'off' | 'warn' | 'error'`) apply only to `'policy'` rules.
 * - `'operational'` — Non-rule operational error (CLI, config, lifecycle, extensions, runtime failures).
 */
export type SeverityTier = 'invariant' | 'policy' | 'operational';

export type SeverityContext = 'normal' | 'strict' | 'check' | 'checkStrict' | 'build' | 'lint';

export interface SeverityRule {
  /** Whether this rule is an unbreakable `'invariant'` or a configurable `'policy'`. */
  tier: SeverityTier;
  /** Severity during runtime bootstrap when `strict` is false. */
  normal: SeverityLevel;
  /** Severity during runtime bootstrap when `strict` is true. */
  strict: SeverityLevel;
  /** Severity during `kerith check` static analysis. */
  check: SeverityLevel;
  /**
   * Severity during `kerith check --strict`.
   * Defaults to `'error'` when `check` is `'warn'` or `'error'`, or `'off'` when `check` is `'off'`.
   */
  checkStrict?: SeverityLevel;
  /**
   * Severity during `kerith build`.
   * Defaults to `strict`.
   */
  build?: SeverityLevel;
  /** Severity in `@kerith/eslint-plugin` (when an ESLint rule exists). */
  lint?: SeverityLevel;
}

/** @public Severity codes emitted only by static checks or lint rules. */
export type CheckOnlySeverityCode =
  | 'PRIVATE_IMPORT'
  | 'SUBMODULE_DIRECT_SIBLING'
  | 'UNDECLARED_ALIAS'
  | 'ALIAS_CYCLE'
  | 'ALIAS_SCAN_ERROR'
  | 'FAN_OUT_HIGH'
  | 'FAN_IN_HIGH'
  | 'DEEP_IMPORT'
  | 'MODULE_DEPTH_EXCEEDED'
  | 'MODULE_TOO_LARGE'
  | 'TOO_MANY_SUBMODULES'
  | 'TOO_MANY_EXPORTS'
  | 'UNUSED_EXPORT'
  | 'EMPTY_MODULE'
  | 'INDEX_HYGIENE'
  | 'UNDECLARED_EXPORT'
  | 'MODULE_NON_LITERAL_OPTIONS'
  | 'EXPORT_DEFAULT_FORBIDDEN'
  | 'INDEX_BUSINESS_LOGIC'
  | 'CROSS_MODULE_REEXPORT'
  | 'GLOBAL_SHARED_REEXPORT'
  | 'EXPORT_STAR_FORBIDDEN'
  | 'DOMAIN_SHARED_REEXPORT'
  | 'ALIAS_INTO_MODULE'
  | 'ALIAS_NPM_COLLISION'
  | 'SUBMODULE_STALE_IDENTITY'
  | 'SHARED_NON_LITERAL_DYNAMIC_IMPORT';

export type SeverityCode = KerithErrorCode | CheckOnlySeverityCode;
export type SeverityOverrides = Partial<Record<SeverityCode, SeverityLevel>>;

/**
 * Single source of truth for rule/error severities across:
 * - runtime (`normal` vs `strict`)
 * - static analysis (`check`)
 * - linter (`lint`)
 *
 * All current values preserve existing observable behavior.
 */
export const SEVERITY_TABLE: Record<SeverityCode, SeverityRule> = {
  // ─── Hard runtime / structural errors ──────────────────────────────────────
  MODULE_NOT_FOUND:               { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_MODULE:               { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_DOMAIN:               { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DOMAIN_NESTED:                  { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DOMAIN_MISSING_FACADE:          { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_SUBMODULE:            { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  SUBMODULE_NESTED:               { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  SUBMODULE_OUTSIDE_FOLDER:       { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  UNKNOWN_MODULE_OPTION:          { tier: 'policy',    normal: 'warn',  strict: 'warn',  check: 'warn'  },
  DUPLICATE_MODULE_IMPORT:        { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_MODULE_EXPORT:        { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_MODULE_SHARED:        { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  SELF_IMPORT:                    { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  RESERVED_NAME:                  { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  MODULE_SHARED_FOLDER:           { tier: 'policy',    normal: 'warn',  strict: 'error', check: 'error' },
  INVALID_MODULE_NAME:            { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  UNKNOWN_OPTION:                 { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DOMAIN_IN_IMPORTS:              { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  INVALID_MODULE_IMPORT:          { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  NON_STATIC_CONFIG:              { tier: 'policy',    normal: 'warn',  strict: 'warn',  check: 'warn'  },
  UNKNOWN_CONFIG_OPTION:          { tier: 'policy',    normal: 'warn',  strict: 'warn',  check: 'warn'  },
  INVALID_CONFIG_VALUE:           { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  ORIGIN_NOT_FOUND:               { tier: 'policy',    normal: 'warn',  strict: 'warn',  check: 'warn'  },
  PARENT_MODULE_NOT_FOUND:        { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  INVALID_DECLARATION:            { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  INVALID_DOMAIN_DECLARATION:     { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  INVALID_SUBMODULE_DECLARATION:  { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  INVALID_MODULE_DECLARATION:     { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  INVALID_CONTROLLER:             { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  ALIAS_NOT_FOUND:                { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  ALIAS_INVALID:                  { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  ALIAS_RESERVED:                 { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  INVALID_ALIAS_KEY:              { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_ALIAS:                { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_BOOTSTRAP:            { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  REGISTRY_MISSING_CONTEXT:       { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_SERVICE:              { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_REPOSITORY:           { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_SCHEMA:               { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  INVALID_ESM_ENV:                { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  CLI_ERROR:                      { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  PRELOADER_REQUIRED:             { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  PRELOADER_VERSION_MISMATCH:     { tier: 'operational',    normal: 'error', strict: 'error', check: 'error' },
  MODULE_LOAD_TIMEOUT:            { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  INVALID_IDENTIFIER_NAME:        { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_ALIAS_IDENTIFIER:     { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_MIDDLEWARE_IDENTIFIER:{ tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_SCHEDULE_IDENTIFIER:  { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_BINDING_IDENTIFIER:   { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  DUPLICATE_EXTENSION_PROVIDER:   { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  MISSING_PEER_DEPENDENCY:        { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  INVALID_CRON_EXPRESSION:        { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  ALIAS_FACTORY_FAILED:           { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  ALIAS_FACTORY_TIMEOUT:          { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  ALIAS_CIRCULAR:                 { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  BINDING_EXECUTION_FAILED:       { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  MIDDLEWARE_RESOLUTION_FAILED:   { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  INVALID_ENV_CONFIG:             { tier: 'operational', normal: 'error', strict: 'error', check: 'error' },
  EXPORT_MISMATCH:                { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  FACADE_EXPORT_MISMATCH:         { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  RELATIVE_BOUNDARY_VIOLATION:    { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  NITS_DELETE_CONFIRMED:          { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'off'   },

  // ─── Mode-dependent runtime & boundary rules ───────────────────────────────
  MISSING_IMPORT:                 { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  UNDECLARED_IMPORT:              { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'warn'  },
  UNUSED_IMPORT:                  { tier: 'policy',    normal: 'warn',  strict: 'error', check: 'warn'  },
  CIRCULAR_DEPENDENCY:            { tier: 'policy',    normal: 'error', strict: 'error', check: 'error' },
  DOMAIN_BOUNDARY_VIOLATION:      { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  MODULE_SPACE_CONFLICT:          { tier: 'policy',    normal: 'error', strict: 'error', check: 'error' },
  UNDECLARED_SHARED:              { tier: 'policy',    normal: 'warn',  strict: 'error', check: 'warn',  lint: 'warn'  },
  UNUSED_SHARED:                  { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  SHARED_SCOPE_VIOLATION:         { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  SHARED_CONTAINS_IDENTIFIER:     { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  SHARED_MISSING_INDEX:           { tier: 'policy',    normal: 'warn',  strict: 'error', check: 'error' },
  SHARED_IN_IMPORTS:              { tier: 'policy',    normal: 'warn',  strict: 'error', check: 'error' },
  MODULE_IN_SHARED:               { tier: 'policy',    normal: 'warn',  strict: 'error', check: 'error' },
  SHARED_IMPORTS_BUSINESS:        { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  ALIAS_CONFLICT:                 { tier: 'policy',    normal: 'warn',  strict: 'error', check: 'error' },
  CONFLICTING_ALIAS_NAME:         { tier: 'invariant', normal: 'error', strict: 'error', check: 'error' },
  UNDECLARED_EXPORT:              { tier: 'policy',    normal: 'off',   strict: 'warn',  check: 'warn',  lint: 'warn'  },
  MODULE_NON_LITERAL_OPTIONS:     { tier: 'policy',    normal: 'off',   strict: 'warn',  check: 'warn',  lint: 'warn' },
  EXPORT_DEFAULT_FORBIDDEN:       { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  INDEX_BUSINESS_LOGIC:           { tier: 'policy',    normal: 'off',   strict: 'warn',  check: 'warn',  lint: 'warn' },
  CROSS_MODULE_REEXPORT:          { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  GLOBAL_SHARED_REEXPORT:         { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  EXPORT_STAR_FORBIDDEN:          { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },
  DOMAIN_SHARED_REEXPORT:         { tier: 'invariant', normal: 'error', strict: 'error', check: 'error', lint: 'error' },

  // ─── Check / Lint rules ────────────────────────────────────────────────────
  PRIVATE_IMPORT:                 { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn',  lint: 'error' },
  SUBMODULE_DIRECT_SIBLING:       { tier: 'policy',    normal: 'warn',  strict: 'warn',  check: 'warn'  },
  SUBMODULE_DOMAIN_BYPASS:        { tier: 'policy',    normal: 'warn',  strict: 'warn',  check: 'warn',  lint: 'warn'  },
  UNDECLARED_ALIAS:               { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  ALIAS_CYCLE:                    { tier: 'policy',    normal: 'off',   strict: 'error', check: 'error' },
  ALIAS_SCAN_ERROR:               { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'error' },
  FAN_OUT_HIGH:                   { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  FAN_IN_HIGH:                    { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  DEEP_IMPORT:                    { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'off',  lint: 'warn'  },
  MODULE_DEPTH_EXCEEDED:          { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn',  lint: 'warn'  },
  MODULE_TOO_LARGE:               { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  TOO_MANY_SUBMODULES:            { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  TOO_MANY_EXPORTS:               { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  UNUSED_EXPORT:                  { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  EMPTY_MODULE:                   { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  INDEX_HYGIENE:                  { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'error', lint: 'error' },
  ALIAS_INTO_MODULE:              { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'error' },
  ALIAS_NPM_COLLISION:            { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  SUBMODULE_STALE_IDENTITY:       { tier: 'policy',    normal: 'off',   strict: 'off',   check: 'warn'  },
  SHARED_NON_LITERAL_DYNAMIC_IMPORT: { tier: 'policy', normal: 'off',   strict: 'off',   check: 'warn'  },
};

export const VIOLATION_TO_SEVERITY_CODE: Record<ViolationType, SeverityCode> = {
  'private-import': 'PRIVATE_IMPORT',
  'undeclared-import': 'UNDECLARED_IMPORT',
  'unused-import': 'UNUSED_IMPORT',
  'circular-dependency': 'CIRCULAR_DEPENDENCY',
  'relative-boundary-violation': 'RELATIVE_BOUNDARY_VIOLATION',
  'domain-boundary-violation': 'DOMAIN_BOUNDARY_VIOLATION',
  'submodule-direct-sibling': 'SUBMODULE_DIRECT_SIBLING',
  'submodule-domain-bypass': 'SUBMODULE_DOMAIN_BYPASS',
  'module-space-conflict': 'MODULE_SPACE_CONFLICT',
  'module-in-shared': 'MODULE_IN_SHARED',
  'shared-in-imports': 'SHARED_IN_IMPORTS',
  'shared-contains-identifier': 'SHARED_CONTAINS_IDENTIFIER',
  'undeclared-shared': 'UNDECLARED_SHARED',
  'unused-shared': 'UNUSED_SHARED',
  'shared-scope-violation': 'SHARED_SCOPE_VIOLATION',
  'shared-missing-index': 'SHARED_MISSING_INDEX',
  'shared-imports-business': 'SHARED_IMPORTS_BUSINESS',
  'shared-non-literal-dynamic-import': 'SHARED_NON_LITERAL_DYNAMIC_IMPORT',
  'fan-out-high': 'FAN_OUT_HIGH',
  'fan-in-high': 'FAN_IN_HIGH',
  'module-depth-exceeded': 'MODULE_DEPTH_EXCEEDED',
  'module-too-large': 'MODULE_TOO_LARGE',
  'too-many-submodules': 'TOO_MANY_SUBMODULES',
  'too-many-exports': 'TOO_MANY_EXPORTS',
  'unused-export': 'UNUSED_EXPORT',
  'undeclared-export': 'UNDECLARED_EXPORT',
  'export-mismatch': 'EXPORT_MISMATCH',
  'facade-export-mismatch': 'FACADE_EXPORT_MISMATCH',
  'empty-module': 'EMPTY_MODULE',
  'undeclared-alias': 'UNDECLARED_ALIAS',
  'alias-cycle': 'ALIAS_CYCLE',
  'alias-scan-error': 'ALIAS_SCAN_ERROR',
  'module-non-literal-options': 'MODULE_NON_LITERAL_OPTIONS',
  'export-default-forbidden': 'EXPORT_DEFAULT_FORBIDDEN',
  'index-business-logic': 'INDEX_BUSINESS_LOGIC',
  'cross-module-reexport': 'CROSS_MODULE_REEXPORT',
  'global-shared-reexport': 'GLOBAL_SHARED_REEXPORT',
  'export-star-forbidden': 'EXPORT_STAR_FORBIDDEN',
  'domain-shared-reexport': 'DOMAIN_SHARED_REEXPORT',
  'alias-into-module': 'ALIAS_INTO_MODULE',
  'conflicting-alias-name': 'CONFLICTING_ALIAS_NAME',
  'alias-npm-collision': 'ALIAS_NPM_COLLISION',
  'submodule-stale-identity': 'SUBMODULE_STALE_IDENTITY',
};

export const ESLINT_RULE_TO_SEVERITY_CODE: Record<string, SeverityCode> = {
  'kerith/no-private-imports': 'PRIVATE_IMPORT',
  'kerith/no-relative-boundary': 'RELATIVE_BOUNDARY_VIOLATION',
  'kerith/no-domain-boundary': 'DOMAIN_BOUNDARY_VIOLATION',
  'kerith/no-undeclared-imports': 'UNDECLARED_IMPORT',
  'kerith/no-own-domain-facade-imports': 'SUBMODULE_DOMAIN_BYPASS',
  'kerith/no-undeclared-shared': 'UNDECLARED_SHARED',
  'kerith/no-shared-scope-violation': 'SHARED_SCOPE_VIOLATION',
  'kerith/no-shared-imports-business': 'SHARED_IMPORTS_BUSINESS',
  'kerith/no-deep-imports': 'DEEP_IMPORT',
  'kerith/no-index-hygiene': 'INDEX_HYGIENE',
  'kerith/no-module-non-literal-options': 'MODULE_NON_LITERAL_OPTIONS',
  'kerith/no-export-default': 'EXPORT_DEFAULT_FORBIDDEN',
  'kerith/no-export-star': 'EXPORT_STAR_FORBIDDEN',
  'kerith/no-index-business-logic': 'INDEX_BUSINESS_LOGIC',
};

/** Returns the tier (`'invariant' | 'policy'`) for a severity code. */
export function getTier(code: SeverityCode): SeverityTier {
  return SEVERITY_TABLE[code].tier;
}

/** Returns `true` when the code is a non-negotiable architectural invariant. */
export function isInvariant(code: SeverityCode): boolean {
  return SEVERITY_TABLE[code].tier === 'invariant';
}

/**
 * Resolves the effective severity for a rule, applying overrides only to policy rules.
 */
export function resolveRuleSeverity(
  code: SeverityCode,
  context: SeverityContext,
  override?: SeverityLevel,
): SeverityLevel {
  const base = getContextSeverity(code, context);
  if (override === undefined || getTier(code) !== 'policy') return base;
  return override;
}

function getContextSeverity(code: SeverityCode, context: SeverityContext): SeverityLevel {
  const rule = SEVERITY_TABLE[code];
  if (context === 'lint') {
    return rule.lint ?? 'off';
  }
  if (context === 'checkStrict') {
    return rule.checkStrict ?? (rule.check === 'off' ? 'off' : 'error');
  }
  if (context === 'build') {
    return rule.build ?? rule.strict;
  }
  return rule[context];
}

/** Returns the configured severity level for a code in the given context. */
export function getSeverity(
  code: SeverityCode,
  context: SeverityContext,
  overrides?: SeverityOverrides,
): SeverityLevel {
  return resolveRuleSeverity(code, context, overrides?.[code]);
}

/** Returns the runtime severity (`'error' | 'warn' | 'off'`) for a code given `strict` mode. */
export function getRuntimeSeverity(
  code: KerithErrorCode | 'UNDECLARED_EXPORT' | 'SUBMODULE_DIRECT_SIBLING',
  strict: boolean,
  overrides?: SeverityOverrides,
): SeverityLevel {
  return getSeverity(code, strict ? 'strict' : 'normal', overrides);
}

/** Returns the build-time severity (`'error' | 'warn' | 'off'`) for a code. */
export function getBuildSeverity(code: SeverityCode, overrides?: SeverityOverrides): SeverityLevel {
  return getSeverity(code, 'build', overrides);
}

/** Returns `true` when the violation type is enabled in `kerith check`. */
export function isCheckEnabled(
  violationType: ViolationType,
  strict = false,
  overrides?: SeverityOverrides,
): boolean {
  const code = VIOLATION_TO_SEVERITY_CODE[violationType];
  return getSeverity(code, strict ? 'checkStrict' : 'check', overrides) !== 'off';
}

/**
 * Returns the `kerith check` violation severity (`'error' | 'warn'`) for a `ViolationType`.
 * Throws if the rule is `'off'` in the check context instead of silently coercing it to `'warn'`.
 */
export function getCheckSeverity(
  violationType: ViolationType,
  strict = false,
  overrides?: SeverityOverrides,
): 'error' | 'warn' {
  const code = VIOLATION_TO_SEVERITY_CODE[violationType];
  const level = getSeverity(code, strict ? 'checkStrict' : 'check', overrides);
  if (level === 'off') {
    throw new Error(
      `[kerith] Cannot emit check violation "${violationType}" (${code}) because its severity is "off". ` +
      `Check isCheckEnabled("${violationType}") before constructing the violation.`,
    );
  }
  return level;
}

/** Returns the `@kerith/eslint-plugin` severity for an ESLint rule name or `SeverityCode`. */
export function getLintSeverity(ruleNameOrCode: string, overrides?: SeverityOverrides): SeverityLevel {
  const code =
    ESLINT_RULE_TO_SEVERITY_CODE[ruleNameOrCode] ??
    (ruleNameOrCode as SeverityCode);
  if (!SEVERITY_TABLE[code]) return 'off';
  return getSeverity(code, 'lint', overrides);
}
