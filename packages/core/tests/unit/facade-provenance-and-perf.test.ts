import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readIndexExports,
  resolveDomainFacadeProvenance,
} from '../../src/cli/lib/index-exports-reader.js';
import {
  extractAstImports,
  extractAstImportsAsync,
} from '../../src/cli/lib/ast-import-extractor.js';
import {
  clearExtractionCache,
  getExtractionCacheStats,
} from '../../src/cache/extraction-cache.js';
import { detectViolations } from '../../src/cli/lib/violations.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const coreSrcDir = path.resolve(__dirname, '../../src');

describe('DOM-108 & PERF-1..6: Facade symbol provenance and shared extraction cache', () => {
  const dirsToClean: string[] = [];

  beforeEach(() => {
    clearExtractionCache();
  });

  afterEach(() => {
    clearExtractionCache();
    while (dirsToClean.length > 0) {
      fs.rmSync(dirsToClean.pop()!, { recursive: true, force: true });
    }
  });

  it('DOM-108: tracks sourceFile and owningModule for each symbol published by a domain facade', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-dom108-'));
    dirsToClean.push(tmpDir);

    const billingDir = path.join(tmpDir, 'src/billing');
    const ordersDir = path.join(billingDir, 'orders');
    const paymentsDir = path.join(billingDir, 'payments');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(paymentsDir, { recursive: true });

    fs.writeFileSync(
      path.join(ordersDir, 'index.ts'),
      `export const OrderService = { name: 'orders' };\nexport type OrderDto = { id: string };\n`,
    );
    fs.writeFileSync(
      path.join(paymentsDir, 'index.ts'),
      `export function payInvoice() { return true; }\n`,
    );
    const facadeIndex = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      facadeIndex,
      [
        `import { Domain } from '@kerith/core';`,
        `export { OrderService, type OrderDto } from './orders/index.js';`,
        `export * from './payments/index.js';`,
        `export const BILLING_VERSION = '1.0';`,
        `Domain('billing', { exports: ['OrderService', 'OrderDto', 'payInvoice', 'BILLING_VERSION'] });`,
      ].join('\n'),
    );

    const result = readIndexExports(facadeIndex);
    const orderSym = result.symbols.find((s) => s.name === 'OrderService');
    const paySym = result.symbols.find((s) => s.name === 'payInvoice');
    const localSym = result.symbols.find((s) => s.name === 'BILLING_VERSION');

    expect(orderSym?.sourceFile).toBe(path.join(ordersDir, 'index.ts'));
    expect(paySym?.sourceFile).toBe(path.join(paymentsDir, 'index.ts'));
    expect(localSym?.sourceFile).toBe(facadeIndex);

    const provenance = resolveDomainFacadeProvenance(facadeIndex, [
      { name: 'orders', dirPath: ordersDir },
      { name: 'payments', dirPath: paymentsDir },
    ]);

    expect(provenance.get('OrderService')).toMatchObject({
      symbol: 'OrderService',
      owningModule: 'orders',
      sourceFile: path.join(ordersDir, 'index.ts'),
      isTypeOnly: false,
    });
    expect(provenance.get('OrderDto')).toMatchObject({
      symbol: 'OrderDto',
      owningModule: 'orders',
      isTypeOnly: true,
    });
    expect(provenance.get('payInvoice')).toMatchObject({
      symbol: 'payInvoice',
      owningModule: 'payments',
      sourceFile: path.join(paymentsDir, 'index.ts'),
    });
    expect(provenance.get('BILLING_VERSION')).toMatchObject({
      symbol: 'BILLING_VERSION',
      owningModule: undefined,
      sourceFile: facadeIndex,
    });
  });

  it('PERF-1: no rule or validator uses ts.createProgram or getTypeChecker (only sync-types.ts)', () => {
    const offendingFiles: string[] = [];

    function walk(dir: string) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.ts')) {
          const content = fs.readFileSync(full, 'utf8');
          if (content.includes('createProgram(') || content.includes('getTypeChecker(')) {
            offendingFiles.push(path.relative(coreSrcDir, full).replace(/\\/g, '/'));
          }
        }
      }
    }

    walk(coreSrcDir);
    expect(offendingFiles).toEqual(['cli/commands/sync-types.ts']);
  });

  it('PERF-2/PERF-3: shared extraction cache hits across extractAstImports, extractAstImportsAsync, and readIndexExports, and invalidates on file change', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-perf-cache-'));
    dirsToClean.push(tmpDir);

    const fileA = path.join(tmpDir, 'index.ts');
    fs.writeFileSync(fileA, `import { foo } from './foo.js';\nexport const a = foo;\n`);

    clearExtractionCache();
    const firstImports = extractAstImports(fileA);
    expect(firstImports).toHaveLength(1);
    expect(getExtractionCacheStats().misses).toBeGreaterThanOrEqual(1);

    const hitsBefore = getExtractionCacheStats().hits;
    const secondImports = await extractAstImportsAsync(fileA);
    expect(secondImports).toEqual(firstImports);
    expect(getExtractionCacheStats().hits).toBeGreaterThan(hitsBefore);

    const exports1 = readIndexExports(fileA);
    expect(exports1.namedExports).toEqual(['a']);
    const exportsHitsBefore = getExtractionCacheStats().hits;
    const exports2 = readIndexExports(fileA);
    expect(exports2).toEqual(exports1);
    expect(getExtractionCacheStats().hits).toBeGreaterThan(exportsHitsBefore);

    // Mutate file with different size to guarantee cache invalidation
    fs.writeFileSync(
      fileA,
      `import { foo } from './foo.js';\nimport { bar } from './bar.js';\nexport const a = foo;\nexport const b = bar;\n`,
    );
    const updatedImports = extractAstImports(fileA);
    const updatedExports = readIndexExports(fileA);
    expect(updatedImports).toHaveLength(2);
    expect(updatedExports.namedExports).toEqual(['a', 'b']);
  });

  it('PERF-4/PERF-6: synthetic large project (60 modules) runs extraction + detectViolations cleanly with warm cache speedup', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-perf-scale-'));
    dirsToClean.push(tmpDir);

    const modules: any[] = [];
    for (let i = 0; i < 60; i++) {
      const modDir = path.join(tmpDir, `src/mod-${i}`);
      const indexPath = path.join(modDir, 'index.ts');
      fs.mkdirSync(modDir, { recursive: true });
      const depImport = i > 0 ? `import { val${i - 1} } from '@modules/mod-${i - 1}';\n` : '';
      fs.writeFileSync(
        indexPath,
        `${depImport}export const val${i} = ${i};\n`,
      );
      modules.push({
        name: `mod-${i}`,
        dirPath: modDir,
        indexPath,
        declaredImports: i > 0 ? [`mod-${i - 1}`] : [],
        declaredExports: [`val${i}`],
        actualImports: i > 0 ? [{ specifier: `@modules/mod-${i - 1}`, file: indexPath, line: 1 }] : [],
        internalIdentifiers: [],
      });
    }

    clearExtractionCache();
    // Cold pass
    for (const m of modules) {
      extractAstImports(m.indexPath);
      readIndexExports(m.indexPath);
    }
    const coldStats = getExtractionCacheStats();
    expect(coldStats.misses).toBe(120);

    // Warm pass (detectViolations + repeated reads)
    const violations = detectViolations({
      modules,
      shared: [],
      submodules: [],
      domains: [],
    } as any);
    expect(Array.isArray(violations)).toBe(true);

    const warmStats = getExtractionCacheStats();
    expect(warmStats.hits).toBeGreaterThanOrEqual(60);
    expect(warmStats.misses).toBe(120);
  });
});
