import { describe, it, expect } from 'vitest';
import {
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
} from '../../src/core/severity-table.js';
import { ViolationType } from '../../src/cli/lib/violations.js';

describe('T0.3 — severity-table', () => {
  it('maps every ViolationType to a valid SEVERITY_TABLE entry', () => {
    for (const vType of Object.values(ViolationType)) {
      const code = VIOLATION_TO_SEVERITY_CODE[vType];
      expect(code).toBeDefined();
      expect(SEVERITY_TABLE[code]).toBeDefined();
      const sev = getCheckSeverity(vType);
      expect(['error', 'warn']).toContain(sev);
    }
  });

  it('returns expected severities across normal, strict, check, and lint contexts', () => {
    expect(getRuntimeSeverity('EXPORT_MISMATCH', false)).toBe('error');
    expect(getRuntimeSeverity('EXPORT_MISMATCH', true)).toBe('error');
    expect(getRuntimeSeverity('FACADE_EXPORT_MISMATCH', false)).toBe('error');
    expect(getRuntimeSeverity('FACADE_EXPORT_MISMATCH', true)).toBe('error');
    expect(getCheckSeverity(ViolationType.FACADE_EXPORT_MISMATCH)).toBe('error');

    expect(getRuntimeSeverity('UNDECLARED_IMPORT', false)).toBe('error');
    expect(getRuntimeSeverity('UNDECLARED_IMPORT', true)).toBe('error');
    expect(getSeverity('UNDECLARED_IMPORT', 'check')).toBe('error');
    expect(getRuntimeSeverity('UNUSED_IMPORT', false)).toBe('warn');
    expect(getRuntimeSeverity('UNUSED_IMPORT', true)).toBe('error');
    expect(getSeverity('UNUSED_IMPORT', 'check')).toBe('warn');
    expect(getRuntimeSeverity('CIRCULAR_DEPENDENCY', false)).toBe('error');
    expect(getRuntimeSeverity('CIRCULAR_DEPENDENCY', true)).toBe('error');
    expect(getSeverity('CIRCULAR_DEPENDENCY', 'check')).toBe('error');
    expect(getRuntimeSeverity('DOMAIN_BOUNDARY_VIOLATION', false)).toBe('error');
    expect(getRuntimeSeverity('DOMAIN_BOUNDARY_VIOLATION', true)).toBe('error');
    expect(getSeverity('DOMAIN_BOUNDARY_VIOLATION', 'check')).toBe('error');
    expect(getRuntimeSeverity('SHARED_SCOPE_VIOLATION', false)).toBe('error');
    expect(getRuntimeSeverity('SHARED_SCOPE_VIOLATION', true)).toBe('error');
    expect(getSeverity('SHARED_SCOPE_VIOLATION', 'check')).toBe('error');
    expect(getRuntimeSeverity('SHARED_IMPORTS_BUSINESS', false)).toBe('error');
    expect(getRuntimeSeverity('SHARED_IMPORTS_BUSINESS', true)).toBe('error');
    expect(getCheckSeverity(ViolationType.SHARED_IMPORTS_BUSINESS)).toBe('error');
    expect(getRuntimeSeverity('SHARED_CONTAINS_IDENTIFIER', false)).toBe('error');
    expect(getRuntimeSeverity('SHARED_CONTAINS_IDENTIFIER', true)).toBe('error');
    expect(getRuntimeSeverity('SHARED_MISSING_INDEX', false)).toBe('warn');
    expect(getRuntimeSeverity('SHARED_MISSING_INDEX', true)).toBe('error');
    expect(getCheckSeverity(ViolationType.SHARED_MISSING_INDEX)).toBe('error');
    expect(getLintSeverity('kerith/no-undeclared-imports')).toBe('warn');
    expect(getSeverity('UNDECLARED_EXPORT', 'check')).toBe('warn');
    expect(getSeverity('UNDECLARED_EXPORT', 'lint')).toBe('warn');
    expect(getCheckSeverity(ViolationType.EXPORT_MISMATCH)).toBe('error');

    expect(getRuntimeSeverity('SHARED_IN_IMPORTS', false)).toBe('warn');
    expect(getRuntimeSeverity('SHARED_IN_IMPORTS', true)).toBe('error');

    expect(getRuntimeSeverity('UNDECLARED_SHARED', false)).toBe('warn');
    expect(getRuntimeSeverity('UNDECLARED_SHARED', true)).toBe('error');
    expect(getRuntimeSeverity('UNKNOWN_OPTION', false)).toBe('error');
    expect(getRuntimeSeverity('DOMAIN_IN_IMPORTS', false)).toBe('error');
    expect(getRuntimeSeverity('CONFLICTING_ALIAS_NAME', false)).toBe('error');
    expect(getRuntimeSeverity('CONFLICTING_ALIAS_NAME', true)).toBe('error');
    expect(getRuntimeSeverity('SUBMODULE_DOMAIN_BYPASS', false)).toBe('warn');
    expect(getRuntimeSeverity('SUBMODULE_DOMAIN_BYPASS', true)).toBe('warn');
    expect(getCheckSeverity(ViolationType.SUBMODULE_DOMAIN_BYPASS)).toBe('warn');
    expect(getLintSeverity('SUBMODULE_DOMAIN_BYPASS')).toBe('warn');
    expect(getRuntimeSeverity('NON_STATIC_CONFIG', false)).toBe('warn');
    expect(getRuntimeSeverity('UNKNOWN_CONFIG_OPTION', false)).toBe('warn');
    expect(getSeverity('ALIAS_SCAN_ERROR', 'check')).toBe('error');

    expect(getLintSeverity('kerith/no-private-imports')).toBe('error');
    expect(getLintSeverity('kerith/no-relative-boundary')).toBe('error');
    expect(getLintSeverity('kerith/no-domain-boundary')).toBe('error');
    expect(getLintSeverity('kerith/no-own-domain-facade-imports')).toBe('warn');
    expect(getLintSeverity('kerith/no-shared-scope-violation')).toBe('error');
    expect(getLintSeverity('kerith/no-shared-imports-business')).toBe('error');
    expect(getLintSeverity('kerith/no-undeclared-shared')).toBe('warn');
    expect(getLintSeverity('kerith/no-deep-imports')).toBe('warn');
    expect(getLintSeverity('kerith/unknown-rule')).toBe('off');

    for (const ruleName of Object.keys(ESLINT_RULE_TO_SEVERITY_CODE)) {
      expect(getLintSeverity(ruleName)).not.toBe('off');
    }
  });

  it('A.1 (D-2): assigns a valid tier to every row and prevents invariants from being off or downgraded', () => {
    for (const [code, rule] of Object.entries(SEVERITY_TABLE)) {
      expect(['invariant', 'policy']).toContain(rule.tier);
      if (rule.tier === 'invariant') {
        expect(rule.normal, `${code}.normal must not be off`).not.toBe('off');
        expect(rule.strict, `${code}.strict must not be off`).not.toBe('off');
        expect(rule.check, `${code}.check must not be off`).not.toBe('off');
        if (rule.lint !== undefined) {
          expect(rule.lint, `${code}.lint must not be off`).not.toBe('off');
        }
        expect(resolveRuleSeverity(code as keyof typeof SEVERITY_TABLE, 'normal', 'off')).toBe(rule.normal);
        expect(resolveRuleSeverity(code as keyof typeof SEVERITY_TABLE, 'check', 'warn')).toBe(rule.check);
      }
    }

    // D-2 specific decisions: boundaries are invariant; cycles are policy (default error).
    expect(getTier('DOMAIN_BOUNDARY_VIOLATION')).toBe('invariant');
    expect(getTier('RELATIVE_BOUNDARY_VIOLATION')).toBe('invariant');
    expect(getTier('SHARED_SCOPE_VIOLATION')).toBe('invariant');
    expect(isInvariant('CIRCULAR_DEPENDENCY')).toBe(false);
    expect(getTier('CIRCULAR_DEPENDENCY')).toBe('policy');
    expect(getSeverity('CIRCULAR_DEPENDENCY', 'normal')).toBe('error');
    expect(resolveRuleSeverity('CIRCULAR_DEPENDENCY', 'check', 'warn')).toBe('warn');
  });

  it('A.2: supports checkStrict and build contexts and does not coerce off to warn in getCheckSeverity', () => {
    expect(getSeverity('UNUSED_IMPORT', 'check')).toBe('warn');
    expect(getSeverity('UNUSED_IMPORT', 'checkStrict')).toBe('error');
    expect(getCheckSeverity(ViolationType.UNUSED_IMPORT, true)).toBe('error');
    expect(getSeverity('MODULE_SPACE_CONFLICT', 'check')).toBe('error');
    expect(getBuildSeverity('PRELOADER_REQUIRED')).toBe('error');
    expect(getBuildSeverity('UNUSED_IMPORT')).toBe('error');
    expect(isCheckEnabled(ViolationType.UNUSED_IMPORT)).toBe(true);

    const original = SEVERITY_TABLE.UNUSED_IMPORT.check;
    SEVERITY_TABLE.UNUSED_IMPORT.check = 'off';
    try {
      expect(isCheckEnabled(ViolationType.UNUSED_IMPORT)).toBe(false);
      expect(() => getCheckSeverity(ViolationType.UNUSED_IMPORT)).toThrow(/severity is "off"/);
    } finally {
      SEVERITY_TABLE.UNUSED_IMPORT.check = original;
    }
  });
});
