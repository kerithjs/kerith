import { describe, it, expect, vi, afterEach } from 'vitest';
import { extractDeclarationLocations } from '../../src/cli/lib/ast-parser.js';
import { DiagnosticCollector } from '../../src/core/diagnostic-collector.js';
import { createDiagnostic } from '../../src/core/diagnostic.js';
import { createCliReporter } from '../../src/cli/lib/cli-reporter.js';
import { printViolationDetails } from '../../src/cli/lib/check-reporter.js';
import { ViolationType } from '../../src/cli/lib/violations.js';

describe('Phase B completion — locations, collector, cli-reporter, clickable paths', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extractDeclarationLocations captures line and column for Module/Domain/SubModule and imports/exports', () => {
    const code = [
      `import { Module } from '@kerith/core';`,
      `Module('orders', {`,
      `  imports: ['users', '@billing'],`,
      `  exports: ['OrderService'],`,
      `});`,
      `Domain('billing', { exports: ['OrderService'] });`,
      `SubModule('items');`,
    ].join('\n');

    const locs = extractDeclarationLocations(code, 'src/orders/index.ts');
    expect(locs).toHaveLength(3);

    expect(locs[0]).toMatchObject({ type: 'Module', name: 'orders', line: 2, column: 1 });
    expect(locs[0].imports).toEqual([
      { value: 'users', line: 3, column: 13 },
      { value: '@billing', line: 3, column: 22 },
    ]);
    expect(locs[0].exports).toEqual([
      { value: 'OrderService', line: 4, column: 13 },
    ]);

    expect(locs[1]).toMatchObject({ type: 'Domain', name: 'billing', line: 6, column: 1 });
    expect(locs[1].exports).toEqual([{ value: 'OrderService', line: 6, column: 31 }]);

    expect(locs[2]).toMatchObject({ type: 'SubModule', name: 'items', line: 7, column: 1 });
  });

  it('DiagnosticCollector accumulates errors and throws KerithError with summary of all errors', () => {
    const collector = new DiagnosticCollector();
    collector.add(createDiagnostic({ code: 'INVALID_CONFIG_VALUE', message: 'Bad timeout.' }));
    collector.add(createDiagnostic({ code: 'UNKNOWN_CONFIG_OPTION', message: 'Unknown key.' }));
    collector.add(createDiagnostic({ code: 'DOMAIN_BOUNDARY_VIOLATION', message: 'Boundary crossed.' }));

    expect(collector.all()).toHaveLength(3);
    expect(collector.errors()).toHaveLength(2);
    expect(collector.warnings()).toHaveLength(1);
    expect(collector.hasErrors()).toBe(true);

    try {
      collector.throwIfErrors({ color: false });
      expect.unreachable('should have thrown');
    } catch (err: any) {
      expect(err.code).toBe('INVALID_CONFIG_VALUE');
      expect(err.message).toContain('Found 2 validation errors.');
      expect(err.message).toContain('Bad timeout.');
      expect(err.details).toContain('Bad timeout.');
      expect(err.details).toContain('Boundary crossed.');
      expect(err.diagnostic?.code).toBe('INVALID_CONFIG_VALUE');
    }
  });

  it('createCliReporter strictly separates stdout from stderr', () => {
    const outChunks: string[] = [];
    const errChunks: string[] = [];
    const reporter = createCliReporter({
      stdout: { write: (s) => outChunks.push(s), isTTY: false },
      stderr: { write: (s) => errChunks.push(s), isTTY: false },
    });

    reporter.stdout('{"ok":true}');
    reporter.stderr('warning message');
    reporter.diagnostic(createDiagnostic({ code: 'CLI_ERROR', message: 'Invalid flag.' }));

    expect(outChunks).toEqual(['{"ok":true}\n']);
    expect(errChunks).toHaveLength(2);
    expect(errChunks[0]).toBe('warning message\n');
    expect(errChunks[1]).toContain('ERROR [CLI_ERROR] Invalid flag.');
  });

  it('check-reporter printViolationDetails renders relative path:line:column', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    printViolationDetails(
      [
        {
          type: ViolationType.PRIVATE_IMPORT,
          severity: 'warn',
          module: 'orders',
          message: 'Private import.',
          suggestion: 'Use alias.',
          location: { file: 'src/orders/service.ts', line: 12, column: 5 },
        },
      ],
      {
        version: '2.0.0',
        projectName: 'demo',
        domains: [],
        modules: [],
        submodules: [],
        violations: [],
        qualityWarnings: [],
        nitsResult: null,
        options: { verbose: false, strict: false },
      },
    );
    const output = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(output).toContain('src/orders/service.ts:12:5');
  });

  it('check-reporter uses the shared diagnostic formatter for violations', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    printViolationDetails(
      [{
        type: ViolationType.PRIVATE_IMPORT,
        severity: 'warn',
        module: 'orders',
        message: 'Module "orders" imports a private file.',
        suggestion: 'Import through the module public index.',
        location: { file: 'src/orders/service.ts', line: 12, column: 5 },
      }],
      {
        version: '2.0.0',
        projectName: 'demo',
        domains: [],
        modules: [],
        submodules: [],
        violations: [],
        qualityWarnings: [],
        nitsResult: null,
        options: { verbose: false, strict: false },
      },
    );
    const output = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(output).toContain('WARN [PRIVATE_IMPORT]');
    expect(output).toContain('src/orders/service.ts:12:5');
    expect(output).toContain('hint: Import through the module public index.');
  });
});
