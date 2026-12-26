import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { pathToFileURL } from 'node:url';
import { generatePathAliases } from '../../src/cli/lib/tsconfig-generator.js';
import { generatePreloadFile } from '../../src/cli/lib/preload-generator.js';
import { detectViolations } from '../../src/cli/lib/violations.js';
import { createAliasMatcher } from '../../src/aliases/matcher.js';

function createTwoDomainProject(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-b-collision-'));

  fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
  fs.writeFileSync(
    path.join(tmpDir, 'kerith.config.js'),
    `export default { origin: './src', prefix: '/api', strict: false };\n`,
  );

  // Domain 1: billing (orders + checkout)
  fs.mkdirSync(path.join(tmpDir, 'src/billing/orders'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'src/billing/checkout'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, 'src/billing/index.ts'),
    `import { Domain } from '@kerith/core';\nDomain('billing');\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, 'src/billing/orders/index.ts'),
    `import { Module } from '@kerith/core';\nModule('orders');\nexport const fromBilling = true;\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, 'src/billing/checkout/index.ts'),
    `import { Module } from '@kerith/core';\nimport '@modules/orders';\nModule('checkout');\n`,
  );

  // Domain 2: shipping (orders + dispatch)
  fs.mkdirSync(path.join(tmpDir, 'src/shipping/orders'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'src/shipping/dispatch'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, 'src/shipping/index.ts'),
    `import { Domain } from '@kerith/core';\nDomain('shipping');\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, 'src/shipping/orders/index.ts'),
    `import { Module } from '@kerith/core';\nModule('orders');\nexport const fromShipping = true;\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, 'src/shipping/dispatch/index.ts'),
    `import { Module } from '@kerith/core';\nimport '@modules/orders';\nModule('dispatch');\n`,
  );

  return tmpDir;
}

describe('Block B: @modules/x collision between domains', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (dirsToClean.length > 0) {
      const dir = dirsToClean.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('B1/B2: tsc and runtime never resolve @modules/orders to different files, and ambiguous key is omitted with both paths reported', async () => {
    const tmpDir = createTwoDomainProject();
    dirsToClean.push(tmpDir);

    const warnMock = vi.fn();
    const logger = { warn: warnMock, error: warnMock, info: vi.fn(), debug: vi.fn() };

    const pathsObj = await generatePathAliases({ origin: './src' } as any, tmpDir, logger);

    // 1. Ambiguous @modules/orders must NOT be emitted in tsconfig paths
    expect(pathsObj['@modules/orders']).toBeUndefined();

    // 2. A warning/error mentioning both colliding paths must be emitted
    expect(warnMock).toHaveBeenCalled();
    const allMessages = warnMock.mock.calls.map((c) => String(c[0])).join('\n');
    expect(allMessages).toContain('@modules/orders');
    expect(allMessages).toContain('billing/orders');
    expect(allMessages).toContain('shipping/orders');

    // 3. Compare tsc resolution vs runtime resolution from billing/checkout/index.ts
    const tsconfig = {
      compilerOptions: {
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        baseUrl: tmpDir,
        paths: pathsObj,
      },
    };
    const billingImporter = path.join(tmpDir, 'src/billing/checkout/index.ts');
    const tscResolved = ts.resolveModuleName(
      '@modules/orders',
      billingImporter,
      tsconfig.compilerOptions,
      ts.sys,
    );
    const tscFile = tscResolved.resolvedModule?.resolvedFileName
      ? path.resolve(tscResolved.resolvedModule.resolvedFileName)
      : undefined;

    // Runtime matcher with contextual domains/modules
    const resolve = createAliasMatcher(
      Object.fromEntries(
        Object.entries(pathsObj).map(([k, v]) => [k, path.resolve(tmpDir, v[0])]),
      ),
      {
        domains: [
          { name: 'billing', path: path.join(tmpDir, 'src/billing') },
          { name: 'shipping', path: path.join(tmpDir, 'src/shipping') },
        ],
        modules: [
          {
            name: 'orders',
            domain: 'billing',
            indexPath: path.join(tmpDir, 'src/billing/orders/index.ts'),
            dirPath: path.join(tmpDir, 'src/billing/orders'),
          },
          {
            name: 'orders',
            domain: 'shipping',
            indexPath: path.join(tmpDir, 'src/shipping/orders/index.ts'),
            dirPath: path.join(tmpDir, 'src/shipping/orders'),
          },
        ],
      },
    );

    const next = vi.fn((u: string) => ({ shortCircuit: true, url: u }));
    let runtimeFile: string | undefined;
    let runtimeThrew = false;
    try {
      const res = resolve('@modules/orders', { conditions: ['import'], parentURL: pathToFileURL(billingImporter).href }, next);
      runtimeFile = res?.url;
    } catch {
      runtimeThrew = true;
    }

    // Neither tsc nor runtime should resolve @modules/orders to different files:
    // tscFile is undefined (unresolved) and runtime must throw (not silently resolve to billing while tsc would resolve to shipping)
    expect(tscFile).toBeUndefined();
    expect(runtimeThrew).toBe(true);
    expect(runtimeFile).toBeUndefined();
  });

  it('B3: preload generator omits ambiguous @modules/orders and does not silently overwrite', async () => {
    const tmpDir = createTwoDomainProject();
    dirsToClean.push(tmpDir);

    const warnMock = vi.fn();
    const content = await generatePreloadFile({ origin: './src' } as any, '2.0.0', tmpDir, {
      warn: warnMock,
      writeTable: false,
    });

    expect(content).not.toContain("'@modules/orders':");
    expect(warnMock).toHaveBeenCalled();
    const warnOutput = warnMock.mock.calls.map((c) => String(c[0])).join('\n');
    expect(warnOutput).toContain('@modules/orders');
    expect(warnOutput).toContain('billing/orders');
    expect(warnOutput).toContain('shipping/orders');
  });

  it('B3: check (detectViolations) reports an error when importing ambiguous @modules/orders', () => {
    const violations = detectViolations({
      modules: [
        {
          name: 'orders',
          domain: 'billing',
          dirPath: '/app/src/billing/orders',
          indexPath: '/app/src/billing/orders/index.ts',
          declaredImports: [],
          declaredExports: [],
          actualImports: [],
          internalIdentifiers: [],
        },
        {
          name: 'orders',
          domain: 'shipping',
          dirPath: '/app/src/shipping/orders',
          indexPath: '/app/src/shipping/orders/index.ts',
          declaredImports: [],
          declaredExports: [],
          actualImports: [],
          internalIdentifiers: [],
        },
        {
          name: 'checkout',
          domain: 'billing',
          dirPath: '/app/src/billing/checkout',
          indexPath: '/app/src/billing/checkout/index.ts',
          declaredImports: ['orders'],
          declaredExports: [],
          actualImports: [
            { specifier: '@modules/orders', file: '/app/src/billing/checkout/index.ts', line: 2 },
          ],
          internalIdentifiers: [],
        },
      ],
      shared: [],
      submodules: [],
      domains: [
        { name: 'billing', dirPath: '/app/src/billing', indexPath: '/app/src/billing/index.ts' },
        { name: 'shipping', dirPath: '/app/src/shipping', indexPath: '/app/src/shipping/index.ts' },
      ],
    } as any);

    const collisionViolation = violations.find((v) =>
      v.message.includes('@modules/orders') &&
      v.message.includes('billing/orders') &&
      v.message.includes('shipping/orders'),
    );
    expect(collisionViolation).toBeDefined();
    expect(collisionViolation?.severity).toBe('error');
  });

  it('B4: never silently overwrites any alias key in tsconfig-generator, warns with both paths', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-b4-overwrite-'));
    dirsToClean.push(tmpDir);
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
    fs.mkdirSync(path.join(tmpDir, 'src/billing'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src/custom-billing'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'src/billing/index.ts'),
      `import { Domain } from '@kerith/core';\nDomain('billing');\n`,
    );
    fs.writeFileSync(path.join(tmpDir, 'src/custom-billing/index.ts'), `export const custom = true;\n`);

    const warnMock = vi.fn();
    const logger = { warn: warnMock, error: warnMock, info: vi.fn(), debug: vi.fn() };

    const pathsObj = await generatePathAliases(
      {
        origin: './src',
        aliases: { '@billing': './src/custom-billing' },
      } as any,
      tmpDir,
      logger,
    );

    // Must not silently overwrite @billing without warning with both paths
    expect(warnMock).toHaveBeenCalled();
    const messages = warnMock.mock.calls.map((c) => String(c[0])).join('\n');
    expect(messages).toContain('@billing');
    expect(messages).toContain('billing/index.ts');
    expect(messages).toContain('custom-billing/index.ts');
    expect(pathsObj['@billing']).toEqual(['./src/billing/index.ts']);
  });
});
