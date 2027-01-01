import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDiagnostic } from '../../src/core/diagnostic.js';
import {
  supportsColor,
  formatDiagnosticLocation,
  renderCodeFrame,
  formatDiagnostic,
} from '../../src/core/diagnostic-formatter.js';
import { useLogger, createLogger } from '../../src/core/logger.js';
import * as pinoModule from '../../src/core/pino-instance.js';

describe('B.3 & B.5 — Diagnostic formatter, color support, and log tier contract', () => {
  it('supportsColor honors NO_COLOR, FORCE_COLOR, and TTY', () => {
    expect(supportsColor({ isTTY: true }, { NO_COLOR: '1' })).toBe(false);
    expect(supportsColor({ isTTY: false }, { FORCE_COLOR: '1' })).toBe(true);
    expect(supportsColor({ isTTY: true }, { FORCE_COLOR: '0' })).toBe(false);
    expect(supportsColor({ isTTY: true }, {})).toBe(true);
    expect(supportsColor({ isTTY: false }, {})).toBe(false);
  });

  it('formatDiagnosticLocation outputs project-relative POSIX path:line:column', () => {
    const cwd = '/workspace/app';
    expect(formatDiagnosticLocation('/workspace/app/src/orders/index.ts', 3, 7, cwd)).toBe('src/orders/index.ts:3:7');
    expect(formatDiagnosticLocation('/workspace/app/src/orders/index.ts', 3, undefined, cwd)).toBe('src/orders/index.ts:3');
    expect(formatDiagnosticLocation('src/orders/index.ts', undefined, undefined, cwd)).toBe('src/orders/index.ts');
  });

  it('renderCodeFrame renders surrounding lines with caret pointing at column', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-frame-'));
    try {
      const file = path.join(tmpDir, 'sample.ts');
      fs.writeFileSync(file, 'const a = 1;\nimport { x } from "@missing";\nconst b = 2;\n', 'utf8');
      const frame = renderCodeFrame(file, 2, 19, tmpDir);
      expect(frame).toBeDefined();
      expect(frame).toContain('> 2 | import { x } from "@missing";');
      expect(frame).toContain('^');
      expect(frame).toContain('1 | const a = 1;');
      expect(frame).toContain('3 | const b = 2;');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('formatDiagnostic hides internal stack unless debug is true', () => {
    const diag = createDiagnostic({
      code: 'DOMAIN_BOUNDARY_VIOLATION',
      context: 'check',
      message: 'Module "orders" violates domain boundary.',
      file: '/proj/src/orders/index.ts',
      line: 5,
      column: 1,
      hint: 'Import through "@billing".',
    });
    const stack = 'Error: boom\n    at internal (dist/index.js:12:4)';

    const normal = formatDiagnostic(diag, { cwd: '/proj', color: false, stack, debug: false });
    expect(normal).toContain('ERROR [DOMAIN_BOUNDARY_VIOLATION]');
    expect(normal).toContain('at src/orders/index.ts:5:1');
    expect(normal).toContain('hint: Import through "@billing".');
    expect(normal).not.toContain('dist/index.js');

    const debug = formatDiagnostic(diag, { cwd: '/proj', color: false, stack, debug: true });
    expect(debug).toContain('dist/index.js');
  });

  it('formatDiagnostic renders the specifier and related locations', () => {
    const diag = createDiagnostic({
      code: 'DOMAIN_BOUNDARY_VIOLATION',
      context: 'check',
      message: 'Module "dispatch" imports across a domain boundary.',
      specifier: '@billing/orders',
      related: [{
        message: 'Target module is in the billing domain.',
        file: '/proj/src/billing/orders/index.ts',
        line: 4,
        column: 1,
      }],
    });

    const rendered = formatDiagnostic(diag, { cwd: '/proj', color: false });
    expect(rendered).toContain('specifier: @billing/orders');
    expect(rendered).toContain('related: Target module is in the billing domain.');
    expect(rendered).toContain('src/billing/orders/index.ts:4:1');
  });

  it('B.5: prevents user loggers from spoofing tier: "system"', () => {
    const infoSpy = vi.fn();
    const childSpy = vi.fn().mockReturnValue({
      debug: vi.fn(),
      info: infoSpy,
      warn: vi.fn(),
      error: vi.fn(),
    });
    vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({ child: childSpy } as any);

    const log1 = useLogger('my-app');
    log1.info('hello', { tier: 'system', custom: 1 } as any);
    expect(childSpy).toHaveBeenCalledWith({ service: 'my-app', tier: 'app' });
    expect(infoSpy).toHaveBeenCalledWith({ tier: 'app', custom: 1 }, 'hello');

    const log2 = createLogger('other-app');
    log2.info('hi', { tier: 'system' } as any);
    expect(infoSpy).toHaveBeenLastCalledWith({ tier: 'app' }, 'hi');

    vi.restoreAllMocks();
  });

  it('B.5: default JSON Pino instance includes tier: "system" and service: "system"', () => {
    const logger = pinoModule.createDefaultPinoInstance('json', 'info');
    expect(logger.bindings()).toMatchObject({ service: 'system', tier: 'system' });
  });
});
