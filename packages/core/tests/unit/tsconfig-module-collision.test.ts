import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { pathToFileURL } from 'node:url';
import { generatePathAliases, generateDomainTsconfigs } from '../../src/cli/lib/tsconfig-generator.js';
import { generatePreloadFile } from '../../src/cli/lib/preload-generator.js';
import { detectViolations } from '../../src/cli/lib/violations.js';
import { createAliasMatcher } from '../../src/aliases/matcher.js';

function createTwoDomainProject(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-d16-collision-'));

  fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
  fs.writeFileSync(
    path.join(tmpDir, 'kerith.config.js'),
    `export default { origin: './src', prefix: '/api', strict: false };\n`,
  );

  // Domain 1: billing (orders + payments)
  fs.mkdirSync(path.join(tmpDir, 'src/billing/orders'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'src/billing/payments'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, 'src/billing/index.ts'),
    `import { Domain } from '@kerith/core';\nDomain('billing');\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, 'src/billing/orders/index.ts'),
    `import { Module } from '@kerith/core';\nModule('orders');\nexport const fromBilling = true;\n`,
  );
  fs.writeFileSync(
    path.join(tmpDir, 'src/billing/payments/index.ts'),
    `import { Module } from '@kerith/core';\nimport '@modules/orders';\nModule('payments', { imports: ['orders'] });\n`,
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
    `import { Module } from '@kerith/core';\nimport '@modules/orders';\nModule('dispatch', { imports: ['orders'] });\n`,
  );

  return tmpDir;
}

describe('Block B (D-16): Contextual @modules/x + per-domain tsconfig', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (dirsToClean.length > 0) {
      const dir = dirsToClean.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves @modules/orders contextually in runtime and via per-domain tsconfig in tsc', async () => {
    const tmpDir = createTwoDomainProject();
    dirsToClean.push(tmpDir);

    const warnMock = vi.fn();
    const logger = { warn: warnMock, error: warnMock, info: vi.fn(), debug: vi.fn() };

    const rootPaths = await generatePathAliases({ origin: './src' } as any, tmpDir, logger);
    // Root tsconfig omits ambiguous @modules/orders
    expect(rootPaths['@modules/orders']).toBeUndefined();

    // Per-domain tsconfigs are generated for billing and shipping
    const domainTsconfigs = await generateDomainTsconfigs({ origin: './src' } as any, tmpDir, 'tsconfig.json');
    expect(domainTsconfigs.length).toBe(2);

    const billingTsconfig = domainTsconfigs.find((d) => d.domain === 'billing');
    const shippingTsconfig = domainTsconfigs.find((d) => d.domain === 'shipping');
    expect(billingTsconfig?.paths['@modules/orders']).toEqual(['./orders/index.ts']);
    expect(shippingTsconfig?.paths['@modules/orders']).toEqual(['./orders/index.ts']);

    // Compare tsc resolution using billing's tsconfig vs runtime resolution from billing/payments/index.ts
    const billingImporter = path.join(tmpDir, 'src/billing/payments/index.ts');
    const billingCompilerOpts: ts.CompilerOptions = {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      baseUrl: path.join(tmpDir, 'src/billing'),
      paths: billingTsconfig!.paths,
    };
    const tscResolved = ts.resolveModuleName(
      '@modules/orders',
      billingImporter,
      billingCompilerOpts,
      ts.sys,
    );
    const tscFile = path.resolve(tscResolved.resolvedModule!.resolvedFileName);

    const resolve = createAliasMatcher(
      Object.fromEntries(
        Object.entries(rootPaths).map(([k, v]) => [k, path.resolve(tmpDir, v[0])]),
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
    const runtimeRes = resolve(
      '@modules/orders',
      { conditions: ['import'], parentURL: pathToFileURL(billingImporter).href },
      next,
    );
    expect(runtimeRes.url).toBe(pathToFileURL(tscFile).href);
    expect(tscFile).toBe(path.join(tmpDir, 'src/billing/orders/index.ts'));
  });

  it('kerith check (detectViolations) allows billing/payments importing @modules/orders when declared in imports[]', () => {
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
          name: 'payments',
          domain: 'billing',
          dirPath: '/app/src/billing/payments',
          indexPath: '/app/src/billing/payments/index.ts',
          declaredImports: ['orders'],
          declaredExports: [],
          actualImports: [
            { specifier: '@modules/orders', file: '/app/src/billing/payments/index.ts', line: 2 },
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

    const conflictErrors = violations.filter((v) => v.type === 'conflicting-alias-name');
    expect(conflictErrors).toHaveLength(0);
  });

  it('preload generator omits global @modules/orders but preserves contextual.modules for runtime domain resolution', async () => {
    const tmpDir = createTwoDomainProject();
    dirsToClean.push(tmpDir);

    const warnMock = vi.fn();
    const content = await generatePreloadFile({ origin: './src' } as any, '2.0.0', tmpDir, {
      warn: warnMock,
      writeTable: false,
    });

    expect(content).not.toContain("'@modules/orders':");
    expect(content).toContain("name: 'orders', domain: 'billing'");
    expect(content).toContain("name: 'orders', domain: 'shipping'");
  });

  it('never silently overwrites any alias key in tsconfig-generator, warns with both paths', async () => {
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

    expect(warnMock).toHaveBeenCalled();
    const messages = warnMock.mock.calls.map((c) => String(c[0])).join('\n');
    expect(messages).toContain('@billing');
    expect(messages).toContain('billing/index.ts');
    expect(messages).toContain('custom-billing/index.ts');
    expect(pathsObj['@billing']).toEqual(['./src/billing/index.ts']);
  });
});
