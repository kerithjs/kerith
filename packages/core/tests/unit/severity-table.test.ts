import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
    expect(getLintSeverity('MODULE_NON_LITERAL_OPTIONS')).toBe('warn');
    expect(getLintSeverity('EXPORT_DEFAULT_FORBIDDEN')).toBe('error');
    expect(getLintSeverity('EXPORT_STAR_FORBIDDEN')).toBe('error');
    expect(getLintSeverity('INDEX_BUSINESS_LOGIC')).toBe('warn');

    for (const ruleName of Object.keys(ESLINT_RULE_TO_SEVERITY_CODE)) {
      expect(getLintSeverity(ruleName)).not.toBe('off');
    }
  });

  it('A.1 (D-2): assigns a valid tier to every row and prevents invariants from being off or downgraded', () => {
    for (const [code, rule] of Object.entries(SEVERITY_TABLE)) {
      expect(['invariant', 'policy', 'operational']).toContain(rule.tier);
      if (rule.tier === 'invariant') {
        expect(rule.normal, `${code}.normal must not be off`).not.toBe('off');
        expect(rule.strict, `${code}.strict must not be off`).not.toBe('off');
        expect(rule.check, `${code}.check must not be off`).not.toBe('off');
        if (
          rule.lint !== undefined &&
          Object.values(ESLINT_RULE_TO_SEVERITY_CODE).includes(code as keyof typeof SEVERITY_TABLE)
        ) {
          expect(rule.lint, `${code}.lint must not be off`).not.toBe('off');
        }
        expect(resolveRuleSeverity(code as keyof typeof SEVERITY_TABLE, 'normal', 'off')).toBe(rule.normal);
        expect(resolveRuleSeverity(code as keyof typeof SEVERITY_TABLE, 'check', 'warn')).toBe(rule.check);
        expect(resolveRuleSeverity(code as keyof typeof SEVERITY_TABLE, 'checkStrict', 'off')).toBe(
          getSeverity(code as keyof typeof SEVERITY_TABLE, 'checkStrict'),
        );
        expect(resolveRuleSeverity(code as keyof typeof SEVERITY_TABLE, 'build', 'off')).toBe(
          getSeverity(code as keyof typeof SEVERITY_TABLE, 'build'),
        );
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
    expect(resolveRuleSeverity('DOMAIN_BOUNDARY_VIOLATION', 'check', 'warn')).toBe('error');
    expect(resolveRuleSeverity('CLI_ERROR', 'check', 'off')).toBe('error');
  });

  it('A.1: applies configured overrides only to policy rules in every context', () => {
    const overrides = { CIRCULAR_DEPENDENCY: 'warn' as const };
    expect(getSeverity('CIRCULAR_DEPENDENCY', 'normal', overrides)).toBe('warn');
    expect(getSeverity('CIRCULAR_DEPENDENCY', 'build', overrides)).toBe('warn');
    expect(getSeverity('CIRCULAR_DEPENDENCY', 'lint', overrides)).toBe('warn');
    expect(getCheckSeverity(ViolationType.CIRCULAR_DEPENDENCY, false, overrides)).toBe('warn');
    expect(getRuntimeSeverity('CIRCULAR_DEPENDENCY', false, { CIRCULAR_DEPENDENCY: 'off' })).toBe('off');
    expect(getSeverity('DOMAIN_BOUNDARY_VIOLATION', 'normal', { DOMAIN_BOUNDARY_VIOLATION: 'warn' })).toBe('error');
    expect(getSeverity('CLI_ERROR', 'normal', { CLI_ERROR: 'off' })).toBe('error');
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

  it('A.3: forbids hardcoded severity literals/assignments outside severity-table.ts', () => {
    const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');
    const offenders: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith('.ts')) continue;
        if (full.endsWith(path.join('core', 'severity-table.ts'))) continue;

        const lines = fs.readFileSync(full, 'utf8').split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
          // Ignore TS union type declarations like `severity: 'error' | 'warn';`
          if (/severity\s*:\s*['"](error|warn|off)['"]\s*\|/.test(line)) continue;
          if (/\bseverity\s*[:=]\s*['"](error|warn|off)['"]/.test(line)) {
            offenders.push(`${path.relative(srcDir, full)}:${i + 1}: ${trimmed}`);
          }
        }
      }
    };

    walk(srcDir);
    expect(offenders).toEqual([]);
  });

  it('A.3: every code thrown directly via new KerithError() is error in normal and strict (unless guarded by getRuntimeSeverity)', () => {
    const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');
    // Codes whose throw sites are intentionally guarded by getRuntimeSeverity().
    const guardedByRuntimeSeverity = new Set([
      'SHARED_MISSING_INDEX',
      'ALIAS_CONFLICT',
      'DOMAIN_MISSING_FACADE',
      'FACADE_EXPORT_MISMATCH',
      'EXPORT_MISMATCH',
    ]);
    const offenders: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith('.ts')) continue;
        if (full.endsWith(path.join('core', 'errors.ts'))) continue;

        const lines = fs.readFileSync(full, 'utf8').split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].includes('new KerithError(')) continue;
          const snippet = lines.slice(i, i + 4).join(' ');
          const m = snippet.match(/new KerithError\(\s*['"]([A-Z_]+)['"]/);
          if (!m) continue;
          const code = m[1] as keyof typeof SEVERITY_TABLE;
          if (guardedByRuntimeSeverity.has(code)) continue;
          const rule = SEVERITY_TABLE[code];
          if (!rule) {
            offenders.push(`${path.relative(srcDir, full)}:${i + 1}: ${code} missing from SEVERITY_TABLE`);
          } else if (rule.normal !== 'error' || rule.strict !== 'error') {
            offenders.push(`${path.relative(srcDir, full)}:${i + 1}: ${code} is normal=${rule.normal}, strict=${rule.strict}`);
          }
        }
      }
    };

    walk(srcDir);
    expect(offenders).toEqual([]);
  });
});
