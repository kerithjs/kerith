import { describe, it, expect } from 'vitest';
import {
  buildDocsUrl,
  createDiagnostic,
  findSimilar,
  formatDidYouMean,
} from '../../src/core/diagnostic.js';
import { KerithError } from '../../src/core/errors.js';
import { ViolationType, violationToDiagnostic } from '../../src/cli/lib/violations.js';
import { extractAstImportsFromCode } from '../../src/cli/lib/ast-import-extractor.js';
import { loadKerithConfig } from '../../src/config/kerith-config.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('B.1 & B.2 — Diagnostic model, columns, D-16 hint, and did-you-mean', () => {
  it('createDiagnostic derives tier and default severity from SEVERITY_TABLE and includes docsUrl', () => {
    const diag = createDiagnostic({
      code: 'DOMAIN_BOUNDARY_VIOLATION',
      context: 'check',
      message: 'Module "orders" cannot import internal file of "billing".',
      file: 'src/billing/orders/index.ts',
      line: 3,
      column: 10,
      specifier: '@billing/internal',
      hint: 'Import from "@billing" instead.',
    });

    expect(diag.code).toBe('DOMAIN_BOUNDARY_VIOLATION');
    expect(diag.tier).toBe('invariant');
    expect(diag.severity).toBe('error');
    expect(diag.column).toBe(10);
    expect(diag.specifier).toBe('@billing/internal');
    expect(diag.docsUrl).toBe(buildDocsUrl('DOMAIN_BOUNDARY_VIOLATION'));
  });

  it('KerithError transports optional diagnostic without breaking code/message/details', () => {
    const diagnostic = createDiagnostic({
      code: 'INVALID_CONFIG_VALUE',
      message: 'Invalid "shutdownTimeoutMs".',
      hint: 'Use an integer between 0 and 2147483647.',
    });
    const err = new KerithError('INVALID_CONFIG_VALUE', 'Invalid config', 'shutdownTimeoutMs', {
      diagnostic,
    });

    expect(err.code).toBe('INVALID_CONFIG_VALUE');
    expect(err.message).toBe('Invalid config');
    expect(err.details).toBe('shutdownTimeoutMs');
    expect(err.diagnostic).toBe(diagnostic);
  });

  it('violationToDiagnostic converts StandardViolation and RelativeBoundaryViolation into Diagnostic', () => {
    const standard = violationToDiagnostic({
      type: ViolationType.UNUSED_IMPORT,
      severity: 'warn',
      module: 'orders',
      message: 'Unused import "users".',
      suggestion: 'Remove "users" from imports[].',
      location: { file: 'src/orders/index.ts', line: 4, column: 2 },
    });
    expect(standard.code).toBe('UNUSED_IMPORT');
    expect(standard.tier).toBe('policy');
    expect(standard.severity).toBe('warn');
    expect(standard.line).toBe(4);
    expect(standard.column).toBe(2);

    const boundary = violationToDiagnostic({
      type: ViolationType.RELATIVE_BOUNDARY_VIOLATION,
      severity: 'error',
      module: 'orders',
      file: 'src/orders/service.ts',
      line: 2,
      column: 1,
      import: '../users/repo',
      hint: 'Use "@modules/users".',
    });
    expect(boundary.code).toBe('RELATIVE_BOUNDARY_VIOLATION');
    expect(boundary.specifier).toBe('../users/repo');
    expect(boundary.column).toBe(1);
  });

  it('extractAstImportsFromCode returns 1-indexed line and column', () => {
    const code = `  import { foo } from '@modules/users';\nexport { bar } from './bar.js';\n`;
    const imports = extractAstImportsFromCode(code, 'test.ts');
    expect(imports).toHaveLength(2);
    expect(imports![0]).toMatchObject({ specifier: '@modules/users', line: 1, column: 3 });
    expect(imports![1]).toMatchObject({ specifier: './bar.js', line: 2, column: 1 });
  });

  it('findSimilar and formatDidYouMean suggest close matches for typos', () => {
    expect(findSimilar('enabledd', ['enabled', 'similarityThreshold'])).toEqual(['enabled']);
    expect(formatDidYouMean('ordres', ['orders', 'users', 'billing'])).toBe(' Did you mean: "orders"?');
    expect(formatDidYouMean('completely-different', ['orders', 'users'])).toBe('');
  });

  it('loadKerithConfig emits "Did you mean?" hint for unknown nested and root keys', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-dym-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'kerith.config.mjs'),
        'export default { strct: true, nits: { enabledd: false } };\n',
        'utf8',
      );
      const warnings: string[] = [];
      await loadKerithConfig(tmpDir, (level, msg) => {
        if (level === 'warn') warnings.push(msg);
      });
      expect(warnings.some((w) => w.includes('strct') && w.includes('Did you mean: "strict"?'))).toBe(true);
      expect(warnings.some((w) => w.includes('nits.enabledd') && w.includes('Did you mean: "enabled"?'))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
