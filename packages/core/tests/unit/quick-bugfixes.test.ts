import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateDirectoryGuard } from '../../src/cli/commands/init.js';
import { runSetupPhase } from '../../src/bootstrap/steps/step-01b-setup.js';
import { KerithError } from '../../src/core/errors.js';

describe('Quick bug fixes regression tests (B-07, B-11)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  it('validateDirectoryGuard throws KerithError instead of exiting 0 when package.json exists (B-07)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-init-guard-'));
    tempDirs.push(tmpDir);
    fs.writeFileSync(path.join(tmpDir, 'package.json'), '{"name":"existing"}', 'utf8');

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit should not be called');
    }) as never);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => validateDirectoryGuard(tmpDir, true)).toThrow(KerithError);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('package.json already exists'));
  });

  it('runSetupPhase pre-loader warning does not mention legacy mode (v1.4.0) (B-11)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-setup-warn-'));
    tempDirs.push(tmpDir);
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });

    const warn = vi.fn();
    const log = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() };

    await runSetupPhase({
      cwd: tmpDir,
      preloaderActive: false,
      preloadConfig: null,
      log,
      config: {
        origin: 'src',
        modules: undefined,
        prefix: '',
        strict: false,
        resolveAliases: true,
        aliases: {},
        resolvedAliases: new Map(),
      } as any,
    } as any);

    expect(warn).toHaveBeenCalled();
    const messages = warn.mock.calls.map((c) => String(c[0]));
    expect(messages.some((m) => m.includes('Pre-loader not detected'))).toBe(true);
    expect(messages.some((m) => m.includes('v1.4.0') || m.toLowerCase().includes('legacy mode'))).toBe(false);
  });
});
