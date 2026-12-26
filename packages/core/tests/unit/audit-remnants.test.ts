import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../src/bootstrap/createApp.js';
import { getAliases } from '../../src/aliases/getAliases.js';
import { createAliasMatcher } from '../../src/aliases/matcher.js';
import { generatePathAliases } from '../../src/cli/lib/tsconfig-generator.js';
import { ESLINT_RULE_TO_SEVERITY_CODE, getLintSeverity } from '../../src/core/severity-table.js';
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-audit-e-'));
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

describe('Block E: Audit remnants (E1-D5)', () => {
  afterEach(() => {
    _resetAliasRuntime();
    _resetExtensionStore();
    resetGlobalState();
    vi.restoreAllMocks();
  });

  it('E1: getAliases({ includeConfigAliases: false }) preserves domain and shared aliases and excludes only config aliases', async () => {
    await runInTmpApp(
      {
        'kerith.config.js': `
          export default {
            origin: './src',
            prefix: '/api',
            strict: false,
            aliases: { '@custom': './src/custom' },
          };
        `,
        'src/custom/index.ts': `export const x = 1;`,
        'src/shared/index.ts': `export const sharedVal = 42;`,
        'src/billing/index.ts': `
          import { Domain } from '{{SOURCE}}';
          Domain('billing');
        `,
        'src/billing/orders/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('orders');
        `,
      },
      async (_, app) => {
        const kerithApp = await createApp(app as any);
        const { registryContext } = await import('../../src/core/registry.js');

        await registryContext.run(kerithApp.registry, async () => {
          const withoutConfig = await getAliases({ includeConfigAliases: false });
          expect(withoutConfig).toHaveProperty('@billing');
          expect(withoutConfig).toHaveProperty('@shared');
          expect(withoutConfig).toHaveProperty('@modules/orders');
          expect(withoutConfig).not.toHaveProperty('@custom');
          expect(withoutConfig).not.toHaveProperty('@custom/*');
        });
      },
    );
  });

  it('E2: bare @modules is not registered in registry or getAliases because it does not resolve in runtime', async () => {
    await runInTmpApp(
      {
        'kerith.config.js': `export default { origin: './src', prefix: '/api', strict: false };`,
        'src/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        const kerithApp = await createApp(app as any);
        const { registryContext } = await import('../../src/core/registry.js');

        // Bare '@modules' cannot be imported in Node ESM
        await expect(import('@modules' as string)).rejects.toThrow();

        await registryContext.run(kerithApp.registry, async () => {
          const aliases = await getAliases();
          expect(aliases).not.toHaveProperty('@modules');
        });
      },
    );
  });

  it('E3 (#4): infrastructure virtual alias (@client/stripe) detects conflict with user @client alias pointing to an existing file', async () => {
    await runInTmpApp(
      {
        'kerith.config.js': `
          export default {
            origin: './src',
            prefix: '/api',
            strict: true,
            aliases: { '@client': './src/client' },
          };
        `,
        'src/client/stripe.ts': `export const fake = true;`,
        'src/infra/stripe.client.ts': `
          import { Client } from '@kerith/identifiers';
          Client('stripe', () => ({ sdk: 'stripe-live' }));
        `,
        'src/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        await expect(createApp(app as any)).rejects.toMatchObject({
          code: 'ALIAS_CONFLICT',
        });
      },
    );
  });

  it('E3 (#5): infrastructure alias (@client/stripe) executes resolve() and returns the instance via virtual hooks + runtime', async () => {
    await runInTmpApp(
      {
        'kerith.config.js': `export default { origin: './src', prefix: '/api', strict: false };`,
        'src/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        const { registerAliasProvider } = await import('../../src/extension/index.js');
        const { createVirtualAliasHooks } = await import('../../src/aliases/virtual-hooks.js');
        const { getAliasRuntime } = await import('../../src/aliases/runtime.js');

        await createApp(app as any, {
          _onDynamicImportsComplete: async () => {
            registerAliasProvider({
              prefix: 'client',
              name: 'stripe',
              filePath: '/infra/stripe.ts',
              resolve: () => ({ sdk: 'stripe-instance', ok: true }),
            });
          },
        });

        const hooks = createVirtualAliasHooks();
        const resolved = hooks.resolve('@client/stripe', {}, (s) => ({ url: s }));
        expect(resolved.url).toBe('kerith-alias:client/stripe');

        const loaded = hooks.load('kerith-alias:client/stripe', { conditions: [] }, (u) => ({ format: 'module', source: u }));
        expect(loaded.source).toContain('client/stripe');

        const instance = await getAliasRuntime().get('client/stripe');
        expect(instance).toEqual({ sdk: 'stripe-instance', ok: true });
      },
    );
  });

  it('E3 (B3): domain and shared aliases resolve to index.ts in both tsconfig-generator and runtime matcher', async () => {
    await runInTmpApp(
      {
        'kerith.config.js': `export default { origin: './src', prefix: '/api', strict: false };`,
        'src/shared/index.ts': `export const shared = true;`,
        'src/billing/index.ts': `
          import { Domain } from '{{SOURCE}}';
          Domain('billing');
        `,
        'src/billing/orders/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('orders');
        `,
      },
      async (tmpDir, app) => {
        const kerithApp = await createApp(app as any);
        const pathsObj = await generatePathAliases({ origin: './src' } as any, tmpDir);

        expect(pathsObj['@billing']).toEqual(['./src/billing/index.ts']);
        expect(pathsObj['@shared']).toEqual(['./src/shared/index.ts']);

        const runtimeAliases = kerithApp.registry.getAllAliases();
        const matcher = createAliasMatcher(runtimeAliases);
        const next = vi.fn((url: string) => ({ shortCircuit: true, url }));

        const resBilling = matcher('@billing', { conditions: ['import'] }, next);
        const resShared = matcher('@shared', { conditions: ['import'] }, next);

        expect(resBilling.url).toBe(pathToFileURL(path.join(tmpDir, 'src/billing/index.ts')).href);
        expect(resShared.url).toBe(pathToFileURL(path.join(tmpDir, 'src/shared/index.ts')).href);
      },
    );
  });

  it('E4: kerith/no-deep-imports has its own severity code distinct from MODULE_DEPTH_EXCEEDED', () => {
    expect(ESLINT_RULE_TO_SEVERITY_CODE['kerith/no-deep-imports']).not.toBe('MODULE_DEPTH_EXCEEDED');
    expect(getLintSeverity('kerith/no-deep-imports')).toBe('warn');
  });
});
