import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../src/bootstrap/createApp.js';
import { getAliasRuntime, _resetAliasRuntime } from '../../src/aliases/runtime.js';
import { _resetExtensionStore } from '../../src/extension/store.js';
import { resetGlobalState } from '../../src/core/state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sourceUrl = pathToFileURL(path.resolve(__dirname, '../../src/index.ts')).href;
const extSourceUrl = pathToFileURL(path.resolve(__dirname, '../../src/extension/index.ts')).href;

async function runInTmpApp(
  files: Record<string, string>,
  testFn: (tmpDir: string, app: any) => Promise<void>,
): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-rollback-test-'));

  for (const [name, content] of Object.entries(files)) {
    const fullPath = path.join(tmpDir, name);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(
      fullPath,
      content.replace(/\{\{SOURCE\}\}/g, sourceUrl).replace(/\{\{EXT_SOURCE\}\}/g, extSourceUrl),
    );
  }

  fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));

  const mockApp = { use: vi.fn() };
  vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);

  try {
    await testFn(tmpDir, mockApp);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('Bootstrap Rollback (L-1)', () => {
  beforeEach(() => {
    _resetAliasRuntime();
    _resetExtensionStore();
    resetGlobalState();
  });

  afterEach(() => {
    _resetAliasRuntime();
    _resetExtensionStore();
    resetGlobalState();
    vi.restoreAllMocks();
  });

  // A1: Two eager aliases — one opens a resource with a delay, another fails earlier.
  // Verify that dispose() is called on the slow alias after createApp() rejects.
  it('A1: disposes a slow eager alias when another eager alias fails earlier', async () => {
    const disposed: string[] = [];

    await runInTmpApp(
      {
        'kerith.config.js': `export default { prefix: '/api', strict: false };`,
        'src/modules/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        await expect(
          createApp(app as any, {
            _onDynamicImportsComplete: async () => {
              const runtime = getAliasRuntime();
              runtime.declare({
                prefix: 'client',
                name: 'slow-db',
                filePath: '/slow-db.ts',
                factory: async () => {
                  await new Promise((r) => setTimeout(r, 40));
                  return { connected: true };
                },
                options: {
                  lazy: false,
                  dispose: () => {
                    disposed.push('client/slow-db');
                  },
                },
              });
              runtime.declare({
                prefix: 'client',
                name: 'fast-fail',
                filePath: '/fast-fail.ts',
                factory: async () => {
                  await new Promise((r) => setTimeout(r, 5));
                  throw new Error('fast-fail boom');
                },
                options: { lazy: false },
              });
            },
          }),
        ).rejects.toThrow('fast-fail boom');

        expect(disposed).toEqual(['client/slow-db']);
      },
    );
  });

  // A2: Resolved aliases + failure in bind() -> dispose called in LIFO order.
  it('A2: disposes resolved aliases in LIFO order when a binding provider fails', async () => {
    const disposeOrder: string[] = [];

    await runInTmpApp(
      {
        'kerith.config.js': `export default { prefix: '/api', strict: false };`,
        'src/modules/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          import { registerBindingProvider } from '{{EXT_SOURCE}}';
          Module('users');
          registerBindingProvider({
            name: 'broken-binding',
            filePath: '/broken-binding.ts',
            kind: 'test',
            bind: async () => {
              throw new Error('bind failed');
            },
          });
        `,
      },
      async (_, app) => {
        await expect(
          createApp(app as any, {
            _onDynamicImportsComplete: async () => {
              const runtime = getAliasRuntime();
              runtime.declare({
                prefix: 'config',
                name: 'first',
                filePath: '/first.ts',
                factory: async () => ({ id: 1 }),
                options: {
                  lazy: false,
                  dispose: () => {
                    disposeOrder.push('config/first');
                  },
                },
              });
              runtime.declare({
                prefix: 'client',
                name: 'second',
                filePath: '/second.ts',
                factory: async () => {
                  // Ensure second resolves strictly after first
                  await new Promise((r) => setTimeout(r, 15));
                  return { id: 2 };
                },
                options: {
                  lazy: false,
                  dispose: () => {
                    disposeOrder.push('client/second');
                  },
                },
              });
            },
          }),
        ).rejects.toMatchObject({
          code: 'BINDING_EXECUTION_FAILED',
        });

        expect(disposeOrder).toEqual(['client/second', 'config/first']);
      },
    );
  });

  // A3: Resolved alias + failure in step 07 (runValidations).
  it('A3: disposes resolved aliases when step-07 validations fail', async () => {
    const disposed: string[] = [];

    await runInTmpApp(
      {
        'kerith.config.js': `export default { prefix: '/api', strict: true };`,
        'src/modules/alpha/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('alpha');
        `,
        'src/modules/alpha/service.ts': `
          import { Service } from '{{SOURCE}}';
          export class AlphaService { constructor() { Service('AlphaService'); } }
        `,
        'src/modules/beta/index.ts': `
          import { Module } from '{{SOURCE}}';
          import '../alpha/service.js';
          Module('beta');
        `,
      },
      async (_, app) => {
        await expect(
          createApp(app as any, {
            _onDynamicImportsComplete: async () => {
              const runtime = getAliasRuntime();
              runtime.declare({
                prefix: 'client',
                name: 'db',
                filePath: '/db.ts',
                factory: () => ({ pool: true }),
                options: {
                  lazy: false,
                  dispose: () => {
                    disposed.push('client/db');
                  },
                },
              });
            },
          }),
        ).rejects.toThrow();

        expect(disposed).toEqual(['client/db']);
      },
    );
  });

  // A6 + A7: Rollback error does not mask original error, and a second createApp() works.
  it('A6/A7: rethrows original error even if disposeAll throws, and allows a second createApp in the same process', async () => {
    await runInTmpApp(
      {
        'kerith.config.js': `export default { prefix: '/api', strict: false };`,
        'src/modules/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          import { registerBindingProvider } from '{{EXT_SOURCE}}';
          Module('users');
          registerBindingProvider({
            name: 'fail-once',
            filePath: '/fail-once.ts',
            kind: 'test',
            bind: async () => {
              throw new Error('original bind failure');
            },
          });
        `,
      },
      async (_, app) => {
        const runtime = getAliasRuntime();
        const disposeSpy = vi.spyOn(runtime, 'disposeAll').mockRejectedValueOnce(new Error('dispose crashed'));

        let caughtError: any;
        try {
          await createApp(app as any);
        } catch (err) {
          caughtError = err;
        }

        expect(disposeSpy).toHaveBeenCalledTimes(1);
        expect(caughtError).toBeDefined();
        expect(caughtError.code).toBe('BINDING_EXECUTION_FAILED');
        expect(caughtError.rollbackError).toBeInstanceOf(Error);
        expect(caughtError.rollbackError.message).toBe('dispose crashed');

        disposeSpy.mockRestore();
      },
    );

    // Second createApp in the same process with clean valid app (no manual reset between calls!)
    await runInTmpApp(
      {
        'kerith.config.js': `export default { prefix: '/api', strict: false };`,
        'src/modules/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        const kerithApp = await createApp(app as any);
        expect(kerithApp.modules).toHaveLength(1);
        expect(kerithApp.modules[0].name).toBe('users');
      },
    );
  });

  // A8: bind() does not run when step-07 validations fail.
  it('A8: skips bind() when step-07 validations fail', async () => {
    const bindSpy = vi.fn();

    await runInTmpApp(
      {
        'kerith.config.js': `export default { prefix: '/api', strict: true };`,
        'src/modules/alpha/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('alpha');
        `,
        'src/modules/alpha/service.ts': `
          import { Service } from '{{SOURCE}}';
          export class AlphaService { constructor() { Service('AlphaService'); } }
        `,
        'src/modules/beta/index.ts': `
          import { Module } from '{{SOURCE}}';
          import '../alpha/service.js';
          Module('beta');
        `,
      },
      async (_, app) => {
        await expect(
          createApp(app as any, {
            _onDynamicImportsComplete: async () => {
              const { registerBindingProvider } = await import('../../src/extension/index.js');
              registerBindingProvider({
                name: 'should-not-run',
                filePath: '/should-not-run.ts',
                kind: 'test',
                bind: bindSpy,
              });
            },
          }),
        ).rejects.toThrow();

        expect(bindSpy).not.toHaveBeenCalled();
      },
    );
  });
});
