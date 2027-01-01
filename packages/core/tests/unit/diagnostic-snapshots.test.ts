import { describe, it, expect } from 'vitest';
import { SEVERITY_TABLE, type SeverityCode } from '../../src/core/severity-table.js';
import { RULE_METADATA } from '../../src/core/rule-metadata.js';
import { createDiagnostic } from '../../src/core/diagnostic.js';
import { formatDiagnostic } from '../../src/core/diagnostic-formatter.js';

describe('Phase B — rendered diagnostic contract for every severity code', () => {
  const allCodes = (Object.keys(SEVERITY_TABLE) as SeverityCode[]).sort();

  it('renders a canonical diagnostic string for every code in SEVERITY_TABLE', () => {
    for (const code of allCodes) {
      const meta = RULE_METADATA[code];
      const diag = createDiagnostic({
        code,
        context: 'check',
        message: meta.message ?? `Sample message for ${code}.`,
        hint: meta.fix ?? `Sample fix for ${code}.`,
      });
      const rendered = formatDiagnostic(diag, { color: false });
      expect(rendered, `${code} rendered output`).toContain(`[${code}]`);
      expect(rendered, `${code} docsUrl`).toContain(`#${code.toLowerCase()}`);
      expect(rendered, `${code} hint`).toContain('hint:');
      expect(rendered).toMatch(/^(ERROR|WARN|OFF) \[/);
    }
  });
});
