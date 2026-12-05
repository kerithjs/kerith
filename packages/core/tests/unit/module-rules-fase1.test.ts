import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRegistry, registryContext } from '../../src/core/registry.js';
import { scanFromConfig } from '../../src/bootstrap/scanner.js';
import { getRuntimeSeverity } from '../../src/core/severity-table.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const moduleUrl = pathToFileURL(path.resolve(__dirname, '../../src/index.ts')).href;

describe('Fase 1 — Module declaration & R010 / R049 / R051-R054', () => {
  const tmpDirs: string[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    for (const d of tmpDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  function makeTmpDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-fase1-mod-'));
    tmpDirs.push(dir);
    return dir;
  }

  async function runModuleIndex(folderName: string, body: string, registry = createRegistry()): Promise<void> {
    const root = makeTmpDir();
    const modDir = path.join(root, folderName);
    fs.mkdirSync(modDir, { recursive: true });
    const indexPath = path.join(modDir, 'index.ts');
    fs.writeFileSync(indexPath, `import { Module } from '${moduleUrl}';\n${body}\n`);

    await registryContext.run(registry, async () => {
      await import(`${pathToFileURL(indexPath).href}?t=${Date.now()}-${Math.random()}`);
    });
  }

  it('R049: warns on unknown options in Module() instead of silently ignoring them', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await runModuleIndex('users', "Module('users', { unknownFlag: true });");

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('[UNKNOWN_MODULE_OPTION]');
    expect(warnSpy.mock.calls[0][0]).toContain('unknownFlag');
  });

  it('R051: throws DUPLICATE_MODULE_IMPORT when imports[] has duplicate entries', async () => {
    await expect(
      runModuleIndex('users', "Module('users', { imports: ['auth', 'auth'] });"),
    ).rejects.toMatchObject({ code: 'DUPLICATE_MODULE_IMPORT' });
  });

  it('R052: throws DUPLICATE_MODULE_EXPORT when exports[] has duplicate entries', async () => {
    await expect(
      runModuleIndex('users', "Module('users', { exports: ['UserService', 'UserService'] });"),
    ).rejects.toMatchObject({ code: 'DUPLICATE_MODULE_EXPORT' });
  });

  it('R053: throws DUPLICATE_MODULE_SHARED when shared[] has duplicate entries', async () => {
    await expect(
      runModuleIndex('users', "Module('users', { shared: ['@shared', '@shared'] });"),
    ).rejects.toMatchObject({ code: 'DUPLICATE_MODULE_SHARED' });
  });

  it('R054: throws SELF_IMPORT when a module declares itself in imports[] (bare or alias)', async () => {
    await expect(
      runModuleIndex('users', "Module('users', { imports: ['users'] });"),
    ).rejects.toMatchObject({ code: 'SELF_IMPORT' });

    await expect(
      runModuleIndex('users', "Module('users', { imports: ['@modules/users'] });"),
    ).rejects.toMatchObject({ code: 'SELF_IMPORT' });
  });

  it('R010: throws SUBMODULE_OUTSIDE_FOLDER at runtime when Module() is nested inside another Module()', async () => {
    const root = makeTmpDir();
    const parentMod = path.join(root, 'users');
    const nestedMod = path.join(parentMod, 'billing');
    fs.mkdirSync(nestedMod, { recursive: true });

    const parentIdx = path.join(parentMod, 'index.ts');
    const nestedIdx = path.join(nestedMod, 'index.ts');
    fs.writeFileSync(parentIdx, `import { Module } from '${moduleUrl}';\nModule('users');\n`);
    fs.writeFileSync(nestedIdx, `import { Module } from '${moduleUrl}';\nModule('billing');\n`);

    const registry = createRegistry();
    await registryContext.run(registry, async () => {
      await import(`${pathToFileURL(parentIdx).href}?t=${Date.now()}`);
      await expect(
        import(`${pathToFileURL(nestedIdx).href}?t=${Date.now()}`),
      ).rejects.toMatchObject({ code: 'SUBMODULE_OUTSIDE_FOLDER' });
    });
  });

  it('R010: scanFromConfig throws SUBMODULE_OUTSIDE_FOLDER when a Module() is inside another Module() folder', async () => {
    const root = makeTmpDir();
    const parentMod = path.join(root, 'src', 'modules', 'users');
    const nestedMod = path.join(parentMod, 'billing');
    fs.mkdirSync(nestedMod, { recursive: true });

    fs.writeFileSync(
      path.join(parentMod, 'index.ts'),
      "import { Module } from '@kerith/core';\nModule('users');\n",
    );
    fs.writeFileSync(
      path.join(nestedMod, 'index.ts'),
      "import { Module } from '@kerith/core';\nModule('billing');\n",
    );

    await expect(
      scanFromConfig(
        { origin: './src/modules', modules: 'src/modules/*' } as any,
        root,
      ),
    ).rejects.toMatchObject({ code: 'SUBMODULE_OUTSIDE_FOLDER' });
  });

  it('has severity table entries for all Fase 1 module rules', () => {
    expect(getRuntimeSeverity('SUBMODULE_OUTSIDE_FOLDER', false)).toBe('error');
    expect(getRuntimeSeverity('UNKNOWN_MODULE_OPTION', false)).toBe('warn');
    expect(getRuntimeSeverity('DUPLICATE_MODULE_IMPORT', false)).toBe('error');
    expect(getRuntimeSeverity('DUPLICATE_MODULE_EXPORT', false)).toBe('error');
    expect(getRuntimeSeverity('DUPLICATE_MODULE_SHARED', false)).toBe('error');
    expect(getRuntimeSeverity('SELF_IMPORT', false)).toBe('error');
  });
});
