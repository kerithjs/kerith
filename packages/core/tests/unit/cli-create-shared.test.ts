import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSharedCommand } from '../../src/cli/commands/create-shared.js';

describe('CLI create-shared (SHG-051 / SHG-052)', () => {
  const tmpDirs: string[] = [];
  let origCwd: string;

  beforeEach(() => {
    origCwd = process.cwd();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(origCwd);
    vi.restoreAllMocks();
    for (const d of tmpDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function makeTmpProject(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-create-shared-'));
    tmpDirs.push(dir);
    return dir;
  }

  it('SHG-051 & SHG-052 (origin): creates global shared inside configured origin and fails if it already exists', async () => {
    const root = makeTmpProject();
    fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');
    fs.writeFileSync(path.join(root, 'kerith.config.mjs'), "export default { origin: './app' };\n");
    process.chdir(root);

    const cmd = createSharedCommand();
    await cmd.parseAsync(['node', 'kerith', '--global']);

    const expectedIndex = path.join(root, 'app', 'shared', 'index.ts');
    expect(fs.existsSync(expectedIndex)).toBe(true);
    expect(fs.existsSync(path.join(root, 'src', 'shared'))).toBe(false);

    const cmd2 = createSharedCommand();
    await expect(cmd2.parseAsync(['node', 'kerith', '--global'])).rejects.toMatchObject({
      code: 'CLI_ERROR',
    });
  });

  it('SHG-051 & SHG-052 (legacy modules glob): creates global shared next to modules base and fails if it already exists', async () => {
    const root = makeTmpProject();
    fs.writeFileSync(path.join(root, 'kerith.config.mjs'), "export default { modules: './legacy/modules/*' };\n");
    process.chdir(root);

    const cmd = createSharedCommand();
    await cmd.parseAsync(['node', 'kerith', '--global']);

    const expectedIndex = path.join(root, 'legacy', 'shared', 'index.js');
    expect(fs.existsSync(expectedIndex)).toBe(true);
    expect(fs.existsSync(path.join(root, 'src', 'shared'))).toBe(false);

    const cmd2 = createSharedCommand();
    await expect(cmd2.parseAsync(['node', 'kerith', '--global'])).rejects.toMatchObject({
      code: 'CLI_ERROR',
    });
  });
});
