import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadKerithConfig } from '../../src/config/kerith-config.js';
import { loadConfig } from '../../src/core/config.js';
import * as pinoModule from '../../src/core/pino-instance.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'Kerith-cfg-test-'));

const writeConfig = (dir: string, name: string, content: string) => {
  fs.writeFileSync(path.join(dir, name), content, 'utf-8');
};

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('loadKerithConfig', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkTmp();
    vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── No config file ─────────────────────────────────────────────────────────

  it('returns defaults and emits debug when no config file exists', async () => {
    const log = vi.fn();
    const result = await loadKerithConfig(tmpDir, log);

    expect(result.resolvedAliases.size).toBe(0);
    expect(log).toHaveBeenCalledWith(
      'debug',
      expect.stringContaining('No kerith.config found'),
      expect.any(Object),
    );
  });

  // ── Config search order ────────────────────────────────────────────────────

  it('loads kerith.config.js if present', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { prefix: "/api" };');
    const result = await loadKerithConfig(tmpDir);
    expect(result.prefix).toBe('/api');
  });

  it('loads kerith.config.mjs if kerith.config.ts and .js are absent', async () => {
    writeConfig(tmpDir, 'kerith.config.mjs', 'export default { prefix: "/mjs" };');
    const result = await loadKerithConfig(tmpDir);
    expect(result.prefix).toBe('/mjs');
  });

  // ── Alias key validation ───────────────────────────────────────────────────

  it('throws INVALID_ALIAS_KEY for a key that does not start with @', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { aliases: { "config": "./src" } };');
    await expect(loadKerithConfig(tmpDir)).rejects.toMatchObject({ code: 'INVALID_ALIAS_KEY' });
  });

  it('throws INVALID_ALIAS_KEY for a bare "@" key', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { aliases: { "@": "./src" } };');
    await expect(loadKerithConfig(tmpDir)).rejects.toMatchObject({ code: 'INVALID_ALIAS_KEY' });
  });

  it('throws INVALID_ALIAS_KEY when the key starts with @ but has no following char', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { aliases: { "@1invalid": "./src" } };');
    await expect(loadKerithConfig(tmpDir)).rejects.toMatchObject({ code: 'INVALID_ALIAS_KEY' });
  });

  // ── Reserved alias validation ──────────────────────────────────────────────

  it('throws ALIAS_RESERVED when the config defines @modules', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { aliases: { "@modules": "./custom" } };');
    await expect(loadKerithConfig(tmpDir)).rejects.toMatchObject({ code: 'ALIAS_RESERVED' });
  });

  it('throws ALIAS_RESERVED when the config defines @shared', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { aliases: { "@shared": "./custom" } };');
    await expect(loadKerithConfig(tmpDir)).rejects.toMatchObject({ code: 'ALIAS_RESERVED' });
  });

  it('AIE-027: throws ALIAS_RESERVED for @modules/*, @shared/*, and @<domain>/shared namespaces', async () => {
    for (const reserved of ['@modules/*', '@shared/*', '@billing/shared', '@billing/shared/*']) {
      writeConfig(tmpDir, 'kerith.config.js', `export default { aliases: { "${reserved}": "./custom" } };`);
      await expect(loadKerithConfig(tmpDir)).rejects.toMatchObject({ code: 'ALIAS_RESERVED' });
    }
  });

  // ── Missing target path (warn, don't throw) ────────────────────────────────

  it('emits warn when alias target does not exist but does not throw', async () => {
    const log = vi.fn();
    writeConfig(tmpDir, 'kerith.config.js', 'export default { aliases: { "@ghost": "./does-not-exist" } };');
    const result = await loadKerithConfig(tmpDir, log);

    expect(result.resolvedAliases.has('@ghost')).toBe(true);
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('@ghost'),
      expect.objectContaining({ alias: '@ghost' }),
    );
  });

  // ── Happy path ────────────────────────────────────────────────────────────

  it('resolves a valid alias to an absolute path', async () => {
    const srcDir = path.join(tmpDir, 'src', 'config');
    fs.mkdirSync(srcDir, { recursive: true });
    writeConfig(tmpDir, 'kerith.config.js', 'export default { aliases: { "@cfg": "./src/config" } };');

    const result = await loadKerithConfig(tmpDir);
    expect(result.resolvedAliases.get('@cfg')).toBe(srcDir);
  });

  it('accepts dashes in alias keys', async () => {
    const dir = path.join(tmpDir, 'my-lib');
    fs.mkdirSync(dir, { recursive: true });
    writeConfig(tmpDir, 'kerith.config.js', 'export default { aliases: { "@my-lib": "./my-lib" } };');

    const result = await loadKerithConfig(tmpDir);
    expect(result.resolvedAliases.has('@my-lib')).toBe(true);
  });

  it('populates resolvedAliases with absolute paths for all valid aliases', async () => {
    const aDir = path.join(tmpDir, 'a');
    const bFile = path.join(tmpDir, 'b.ts');
    fs.mkdirSync(aDir, { recursive: true });
    fs.writeFileSync(bFile, '');
    writeConfig(
      tmpDir,
      'kerith.config.js',
      `export default { aliases: { "@a": "./a", "@b": "./b.ts" } };`,
    );

    const result = await loadKerithConfig(tmpDir);
    expect(result.resolvedAliases.get('@a')).toBe(aDir);
    expect(result.resolvedAliases.get('@b')).toBe(bFile);
  });

  // ── v1.8.0 Config fields parsing and validation ────────────────────────────

  it('parses logLevel correctly when valid', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { logLevel: "debug" };');
    const result = await loadKerithConfig(tmpDir);
    expect(result.logLevel).toBe('debug');
  });

  it('emits warn and falls back to info when logLevel is invalid', async () => {
    const log = vi.fn();
    writeConfig(tmpDir, 'kerith.config.js', 'export default { logLevel: "verbose" };');
    const result = await loadKerithConfig(tmpDir, log);
    expect(result.logLevel).toBe('info');
    expect(log).toHaveBeenCalledWith('warn', expect.stringContaining('Invalid logLevel'), expect.any(Object));
  });

  it('parses moduleLoadTimeoutMs correctly when valid', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { moduleLoadTimeoutMs: 10000 };');
    const result = await loadKerithConfig(tmpDir);
    expect(result.moduleLoadTimeoutMs).toBe(10000);
  });

  it('parses requirePreloader correctly', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { requirePreloader: true };');
    const result = await loadKerithConfig(tmpDir);
    expect(result.requirePreloader).toBe(true);
  });

  it('parses resolveAliases correctly', async () => {
    writeConfig(tmpDir, 'kerith.config.js', 'export default { resolveAliases: false };');
    const result = await loadKerithConfig(tmpDir);
    expect(result.resolveAliases).toBe(false);
  });

  it('parses all new v1.8.0 fields together correctly', async () => {
    writeConfig(
      tmpDir,
      'kerith.config.js',
      `export default { 
        logLevel: "error", 
        logFormat: "json",
        moduleLoadTimeoutMs: 15000, 
        requirePreloader: true, 
        resolveAliases: false 
      };`
    );
    const result = await loadKerithConfig(tmpDir);
    expect(result.logLevel).toBe('error');
    expect(result.logFormat).toBe('json');
    expect(result.moduleLoadTimeoutMs).toBe(15000);
    expect(result.requirePreloader).toBe(true);
    expect(result.resolveAliases).toBe(false);
  });

  it('CFG-008: emits NON_STATIC_CONFIG warning for async/non-deterministic constructs', async () => {
    const log = vi.fn();
    writeConfig(
      tmpDir,
      'kerith.config.js',
      'const seed = Math.random();\nexport default { prefix: `/v${seed}` };\n',
    );
    await loadKerithConfig(tmpDir, log);
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('[NON_STATIC_CONFIG]'),
      expect.any(Object),
    );
  });

  it('CFG-009: emits UNKNOWN_CONFIG_OPTION warning for unrecognized root keys', async () => {
    const log = vi.fn();
    writeConfig(
      tmpDir,
      'kerith.config.js',
      'export default { prefix: "/api", unknownRootKey: 123 };\n',
    );
    await loadKerithConfig(tmpDir, log);
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('[UNKNOWN_CONFIG_OPTION]'),
      expect.objectContaining({ option: 'unknownRootKey' }),
    );
  });

  it('CFG-008 & CFG-009: loadConfig() routes warnings through defaultLogHandler when no custom logger is passed', async () => {
    const warnSpy = vi.fn();
    vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({
      debug: vi.fn(),
      info: vi.fn(),
      warn: warnSpy,
      error: vi.fn(),
    } as any);

    writeConfig(
      tmpDir,
      'kerith.config.js',
      'const r = Math.random();\nexport default { prefix: `/v${r}`, unknownRootKey: true };\n',
    );

    await loadConfig();

    expect(warnSpy).toHaveBeenCalledWith(expect.any(Object), expect.stringContaining('[NON_STATIC_CONFIG]'));
    expect(warnSpy).toHaveBeenCalledWith(expect.any(Object), expect.stringContaining('[UNKNOWN_CONFIG_OPTION]'));
  });

  it('B-04: shutdownTimeoutMs accepts 0 and integers in [1, 2147483647], rejects invalid values with INVALID_CONFIG_VALUE', async () => {
    writeConfig(tmpDir, 'kerith.config.mjs', 'export default { shutdownTimeoutMs: 0 };\n');
    const zeroCfg = await loadKerithConfig(tmpDir);
    expect(zeroCfg.shutdownTimeoutMs).toBe(0);

    const okDir = fs.mkdtempSync(path.join(tmpDir, 'ok-timeout-'));
    writeConfig(okDir, 'kerith.config.mjs', 'export default { shutdownTimeoutMs: 5000 };\n');
    const okCfg = await loadKerithConfig(okDir);
    expect(okCfg.shutdownTimeoutMs).toBe(5000);

    const invalidCases = [
      '-1',
      'NaN',
      '"5000"',
      '10.5',
      'Infinity',
      '2147483648',
    ];
    for (const [idx, expr] of invalidCases.entries()) {
      const subDir = fs.mkdtempSync(path.join(tmpDir, `invalid-timeout-${idx}-`));
      writeConfig(subDir, 'kerith.config.mjs', `export default { shutdownTimeoutMs: ${expr} };\n`);
      await expect(loadKerithConfig(subDir)).rejects.toMatchObject({
        code: 'INVALID_CONFIG_VALUE',
      });
    }
  });

  it('B-05: warns with full dotted path for unknown nested keys like nits.enabledd and rejects wrong primitive types', async () => {
    const log = vi.fn();
    writeConfig(tmpDir, 'kerith.config.mjs', 'export default { nits: { enabledd: false } };\n');
    await loadKerithConfig(tmpDir, log);
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('nits.enabledd'),
      expect.objectContaining({ option: 'nits.enabledd' }),
    );

    const badTypeDir = fs.mkdtempSync(path.join(tmpDir, 'bad-type-'));
    writeConfig(badTypeDir, 'kerith.config.mjs', 'export default { strict: "yes" };\n');
    await expect(loadKerithConfig(badTypeDir)).rejects.toMatchObject({
      code: 'INVALID_CONFIG_VALUE',
    });
  });
});
