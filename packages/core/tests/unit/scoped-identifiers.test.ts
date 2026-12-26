import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../src/bootstrap/createApp.js';
import { createRegistry, registryContext } from '../../src/core/registry.js';
import { Service } from '../../src/identifiers/service.js';
import { Repository } from '../../src/identifiers/repository.js';
import { Schema } from '../../src/identifiers/schema.js';
import { resetGlobalState } from '../../src/core/state.js';
import { _resetAliasRuntime } from '../../src/aliases/runtime.js';
import { _resetExtensionStore } from '../../src/extension/store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sourceUrl = pathToFileURL(path.resolve(__dirname, '../../src/index.ts')).href;

async function runInTmpApp(
  files: Record<string, string>,
  testFn: (tmpDir: string, app: any) => Promise<void>,
): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-scoped-id-'));
  for (const [name, content] of Object.entries(files)) {
    const fullPath = path.join(tmpDir, name);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content.replace(/\{\{SOURCE\}\}/g, sourceUrl));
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

describe('Block C: Scoped Service / Repository / Schema (E1-D1)', () => {
  afterEach(() => {
    _resetAliasRuntime();
    _resetExtensionStore();
    resetGlobalState();
    vi.restoreAllMocks();
  });

  it('C1/C2/C4/C5: allows same Service, Repository, and Schema names across different domains and resolves module by path', async () => {
    await runInTmpApp(
      {
        'kerith.config.js': `export default { origin: './src', prefix: '/api', strict: false };`,
        'src/billing/index.ts': `
          import { Domain } from '{{SOURCE}}';
          Domain('billing');
        `,
        'src/billing/orders/index.ts': `
          import { Module } from '{{SOURCE}}';
          import './services/order.service.js';
          import './order.repository.js';
          import './order.schema.js';
          Module('orders');
        `,
        'src/billing/orders/services/order.service.ts': `
          import { Service } from '{{SOURCE}}';
          Service('OrderService');
        `,
        'src/billing/orders/order.repository.ts': `
          import { Repository } from '{{SOURCE}}';
          Repository('OrderRepository');
        `,
        'src/billing/orders/order.schema.ts': `
          import { Schema } from '{{SOURCE}}';
          Schema('OrderSchema');
        `,
        'src/shipping/index.ts': `
          import { Domain } from '{{SOURCE}}';
          Domain('shipping');
        `,
        'src/shipping/orders/index.ts': `
          import { Module } from '{{SOURCE}}';
          import './services/order.service.js';
          import './order.repository.js';
          import './order.schema.js';
          Module('orders');
        `,
        'src/shipping/orders/services/order.service.ts': `
          import { Service } from '{{SOURCE}}';
          Service('OrderService');
        `,
        'src/shipping/orders/order.repository.ts': `
          import { Repository } from '{{SOURCE}}';
          Repository('OrderRepository');
        `,
        'src/shipping/orders/order.schema.ts': `
          import { Schema } from '{{SOURCE}}';
          Schema('OrderSchema');
        `,
      },
      async (_, app) => {
        const kerithApp = await createApp(app as any);
        const { registry } = kerithApp;

        const services = registry.getAllServices();
        expect(services).toHaveLength(2);
        // C2: inferred from registry module path ('orders'), NOT 'services'
        expect(services.every((s) => s.module === 'orders')).toBe(true);
        expect(services.map((s) => (s as any).domain).sort()).toEqual(['billing', 'shipping']);

        const repos = registry.getAllRepositories();
        expect(repos).toHaveLength(2);
        expect(repos.map((r) => (r as any).domain).sort()).toEqual(['billing', 'shipping']);

        const schemas = registry.getAllSchemas();
        expect(schemas).toHaveLength(2);
        expect(schemas.map((s) => (s as any).domain).sort()).toEqual(['billing', 'shipping']);

        // C5: getService / getRepository / getSchema throw when ambiguous
        expect(() => registry.getService('OrderService')).toThrow(/ambiguous/i);
        expect(() => registry.getRepository('OrderRepository')).toThrow(/ambiguous/i);
        expect(() => registry.getSchema('OrderSchema')).toThrow(/ambiguous/i);

        // C5: scoped lookup succeeds
        const billingSvc = (registry as any).getService('OrderService', { domain: 'billing', module: 'orders' });
        expect(billingSvc?.domain).toBe('billing');
        expect(billingSvc?.module).toBe('orders');

        const shippingRepo = (registry as any).getRepository('OrderRepository', { domain: 'shipping', module: 'orders' });
        expect(shippingRepo?.domain).toBe('shipping');

        const billingSchema = (registry as any).getSchema('OrderSchema', { domain: 'billing', module: 'orders' });
        expect(billingSchema?.domain).toBe('billing');
      },
    );
  });

  it('C1/C6: fails with DUPLICATE_* and includes both file paths when registered twice in the same module', () => {
    const r = createRegistry();
    registryContext.run(r, () => {
      r.registerFileMetadata({
        name: 'OrderService',
        path: '/app/src/billing/orders/a.service.ts',
        type: 'service',
        module: 'orders',
        domain: 'billing',
      } as any);

      let caught: any;
      try {
        r.registerFileMetadata({
          name: 'OrderService',
          path: '/app/src/billing/orders/b.service.ts',
          type: 'service',
          module: 'orders',
          domain: 'billing',
        } as any);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeDefined();
      expect(caught.code).toBe('DUPLICATE_SERVICE');
      const fullText = `${caught.message}\n${caught.details ?? ''}`;
      expect(fullText).toContain('/app/src/billing/orders/a.service.ts');
      expect(fullText).toContain('/app/src/billing/orders/b.service.ts');
    });
  });

  it('C5: works for flat modules (no domain) with existing Service/Repository/Schema API', () => {
    const r = createRegistry();
    registryContext.run(r, () => {
      Service('FlatService', { module: 'users' });
      Repository('FlatRepo', { module: 'users' });
      Schema('FlatSchema', { module: 'users' });

      expect(r.getService('FlatService')?.module).toBe('users');
      expect(r.getRepository('FlatRepo')?.module).toBe('users');
      expect(r.getSchema('FlatSchema')?.module).toBe('users');
    });
  });
});
