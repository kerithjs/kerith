import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEVERITY_TABLE, type SeverityCode } from '../../src/core/severity-table.js';
import { RULE_METADATA } from '../../src/core/rule-metadata.js';
import { renderRulesAndErrorsMarkdown } from '../../scripts/generate-rules-doc.js';

describe('A.4 — rules-and-errors.md generator & metadata', () => {
  it('defines metadata for every code in SEVERITY_TABLE and enforces strict verified contract', () => {
    const tableCodes = Object.keys(SEVERITY_TABLE).sort();
    const metaCodes = Object.keys(RULE_METADATA).sort();
    expect(metaCodes).toEqual(tableCodes);

    for (const code of tableCodes as SeverityCode[]) {
      const meta = RULE_METADATA[code];
      expect(meta.family).toBeTruthy();
      expect(['runtime', 'check', 'both', 'unknown']).toContain(meta.emittedIn);
      if (meta.verified) {
        expect(meta.message, `${code} must have message`).toBeTruthy();
        expect(meta.ruleId, `${code} must have ruleId or 'none'`).toBeTruthy();
        expect(meta.emittedIn, `${code} must specify emission context`).not.toBe('unknown');
        expect(meta.verifiedByTest, `${code} must reference a paired invalid/valid test`).toBeTruthy();
      }
    }
  });

  it('keeps docs/rules-and-errors.md in sync, in English, without internal file paths or draft markers', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const docPath = path.join(repoRoot, 'docs', 'rules-and-errors.md');
    expect(fs.existsSync(docPath), 'docs/rules-and-errors.md must exist').toBe(true);

    const actual = fs.readFileSync(docPath, 'utf8');
    const expected = renderRulesAndErrorsMarkdown();
    expect(actual).toBe(expected);
    expect(actual).toContain('lint: off');
    expect(actual).not.toContain('Por verificar');
    expect(actual).not.toContain('| Status |');
    expect(actual).not.toMatch(/shared-checker\.ts|step-07-validations\.ts|scanner\.ts|violations\.ts/);
  });
});
