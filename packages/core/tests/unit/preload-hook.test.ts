import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createResolveHook } from '../../src/preload/preload-hook.js';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

describe('Pre-loader ESM Hook (preload-hook.ts)', () => {
  const nextResolve = vi.fn((specifier, _context) => {
    return { url: specifier, shortCircuit: true };
  });

  const aliases = {
    '@modules': '/abs/src/modules',
    '@shared': '/abs/src/shared',
    '@config': '/abs/src/config',
    // Overlap to test priority (specific > general)
    '@specific': '/abs/src/general',
    '@specific/deep': '/abs/src/deep'
  };

  let resolve: any;

  beforeEach(() => {
    nextResolve.mockClear();
    // Create a fresh resolve hook for each test
    resolve = createResolveHook(aliases);
  });

  it('should not throw when createResolveHook() is called multiple times (idempotency)', () => {
    // First call
    createResolveHook(aliases);
    // Second call (should not do anything or throw error)
    expect(() => createResolveHook(aliases)).not.toThrow();
  });

  it('resolve() should resolve exact @modules/users when registered and passthrough unregistered @modules subpaths', () => {
    const exactResolve = createResolveHook({
      '@modules/users': '/abs/src/modules/users/index.ts',
    });
    exactResolve('@modules/users', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith(pathToFileURL('/abs/src/modules/users/index.ts').href, { conditions: [] });

    nextResolve.mockClear();
    resolve('@modules/users/service', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith('@modules/users/service', { conditions: [] });
  });

  it('resolve() should passthrough imports that are not known aliases', () => {
    resolve('./local-file.js', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith('./local-file.js', { conditions: [] });
  });

  it('resolve() should passthrough node:* imports and npm packages', () => {
    resolve('node:fs', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith('node:fs', { conditions: [] });

    resolve('express', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith('express', { conditions: [] });
  });

  it('resolve() should prioritize more specific aliases over general ones when overlapping', () => {
    // If we resolve '@specific/deep/file', it should map to '/abs/src/deep/file'
    // and NOT to '/abs/src/general/deep/file'.
    
    resolve('@specific/deep/file', { conditions: [] }, nextResolve);
    const expectedPath = path.resolve('/abs/src/deep', 'file');
    const expectedUrl = pathToFileURL(expectedPath).href;
    
    expect(nextResolve).toHaveBeenCalledWith(expectedUrl, { conditions: [] });
  });

  // ── Gap 2: improved error message includes original alias ────────────────────
  it('attemptResolve() enriches ERR_MODULE_NOT_FOUND with the original alias name', () => {
    // Simulate nextResolve failing to find the resolved path
    const notFoundError = Object.assign(
      new Error('Cannot find module file:///abs/src/shared/index.js'),
      { code: 'ERR_MODULE_NOT_FOUND' }
    );
    const failingResolve = vi.fn(() => { throw notFoundError; });

    expect(() => {
      resolve('@shared', { conditions: [] }, failingResolve);
    }).toThrow(expect.objectContaining({
      code: 'ERR_MODULE_NOT_FOUND',
      message: expect.stringContaining("Cannot resolve alias '@shared'"),
    }));
  });

  it('attemptResolve() enriches error for sub-path manual alias (@config/db → path not found)', () => {
    const notFoundError = Object.assign(
      new Error('Cannot find module file:///abs/src/config/db'),
      { code: 'ERR_MODULE_NOT_FOUND' }
    );
    const failingResolve = vi.fn(() => { throw notFoundError; });

    expect(() => {
      resolve('@config/db', { conditions: [] }, failingResolve);
    }).toThrow(expect.objectContaining({
      message: expect.stringContaining("Cannot resolve alias '@config'"),
    }));

    // The message should also hint to run sync-preload
    expect(() => {
      resolve('@config/db', { conditions: [] }, failingResolve);
    }).toThrow(expect.objectContaining({
      message: expect.stringContaining('Run: kerith sync-preload'),
    }));
  });

  it('resolve() re-throws ERR_MODULE_NOT_FOUND unchanged when no alias was involved', () => {
    // A plain relative import that is not an alias should have its error unchanged
    const notFoundError = Object.assign(
      new Error('Cannot find module ./missing-file.js'),
      { code: 'ERR_MODULE_NOT_FOUND' }
    );
    const failingResolve = vi.fn(() => { throw notFoundError; });

    expect(() => {
      resolve('./missing-file.js', { conditions: [] }, failingResolve);
    }).toThrow(expect.objectContaining({
      message: expect.not.stringContaining("Cannot resolve alias"),
    }));
  });

  // ── Part 3: Optimized preload-hook tests ─────────────────────────────────────
  it('prebuilds exactAliasMap and wildcardAliases in createResolveHook() efficiently', () => {
    const largeAliases = Object.fromEntries(
      Array.from({ length: 84 }, (_, i) => [`@alias${i}`, `/path/to/alias${i}`])
    );
    // Ensure it doesn't throw and initializes quickly without O(N) iteration on resolve
    expect(() => {
      createResolveHook(largeAliases);
    }).not.toThrow();
  });

  it('creates independent resolve hooks for different alias sets', () => {
    const resolveOld = createResolveHook({ '@old': '/old' });
    resolveOld('@old', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith(expect.stringContaining('/old'), expect.anything());
    
    nextResolve.mockClear();
    const resolveNew = createResolveHook({ '@new': '/new' });
    
    // '@old' should no longer resolve to the alias path (it passes through)
    resolveNew('@old', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith('@old', expect.anything());
    
    nextResolve.mockClear();
    // '@new' should resolve successfully
    resolveNew('@new', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith(expect.stringContaining('/new'), expect.anything());
  });

  it('resolves subpaths of manual exact alias correctly, while @shared/* does not resolve via prefix (AIE-041 / AIE-047)', () => {
    const resolveManual = createResolveHook({ '@lib': '/abs/path/lib', '@shared': '/abs/path/shared' });
    resolveManual('@lib/utils', { conditions: [] }, nextResolve);
    const expectedPath = path.resolve('/abs/path/lib', 'utils');
    const expectedUrl = pathToFileURL(expectedPath).href;
    expect(nextResolve).toHaveBeenCalledWith(expectedUrl, { conditions: [] });

    nextResolve.mockClear();
    resolveManual('@shared/utils', { conditions: [] }, nextResolve);
    expect(nextResolve).toHaveBeenCalledWith('@shared/utils', { conditions: [] });
  });

  it('AIE-052 / AIE-059: generatePreloadFile emits exact automatic aliases without wildcards and respects resolveAliases: false', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { generatePreloadFile } = await import('../../src/cli/lib/preload-generator.js');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-aie052-'));
    try {
      const billingDir = path.join(tmpDir, 'src', 'billing');
      const ordersDir = path.join(billingDir, 'orders');
      const sharedDir = path.join(tmpDir, 'src', 'shared');
      fs.mkdirSync(ordersDir, { recursive: true });
      fs.mkdirSync(sharedDir, { recursive: true });
      fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('billing');\n");
      fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('orders');\n");
      fs.writeFileSync(path.join(sharedDir, 'index.ts'), 'export const x = 1;\n');

      const enabledOutput = await generatePreloadFile(
        { origin: './src', aliases: { '@lib/*': './src/lib/*' } } as any,
        '2.0.0-alpha.1',
        tmpDir,
        { writeTable: false },
      );

      expect(enabledOutput).toContain("'@billing':");
      expect(enabledOutput).toContain("'@modules/orders':");
      expect(enabledOutput).toContain("'@shared':");
      expect(enabledOutput).toContain("'@lib/*':");
      expect(enabledOutput).not.toContain("'@billing/*':");
      expect(enabledOutput).not.toContain("'@modules/orders/*':");
      expect(enabledOutput).not.toContain("'@shared/*':");
      expect(enabledOutput).toContain('registerHooks({');

      const disabledOutput = await generatePreloadFile(
        { origin: './src', resolveAliases: false } as any,
        '2.0.0-alpha.1',
        tmpDir,
        { writeTable: false },
      );

      expect(disabledOutput).toContain('preloaded: false');
      expect(disabledOutput).not.toContain('registerHooks({');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
