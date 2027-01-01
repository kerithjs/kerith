import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkSharedAccess, buildSharedFileGraph } from '../../src/cli/lib/shared-checker.js';
import { createRegistry } from '../../src/core/registry.js';
import { ViolationType, isErrorViolation } from '../../src/cli/lib/violations.js';
import * as importScanner from '../../src/cli/lib/import-scanner.js';
import fg from 'fast-glob';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('Shared Checker', () => {
  const cwd = '/project';

  function setupRegistry() {
    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: '/project/src/shared' });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: '/project/src/billing/_shared', domain: 'billing' });
    return r;
  }

  beforeEach(() => {
    vi.spyOn(fg, 'sync').mockImplementation((pattern, opts: any) => {
      const dir = opts.cwd || '';
      if (dir.includes('profile')) return ['/project/dummy-sub.ts'];
      return ['/project/dummy.ts'];
    });
    vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Step A — UNDECLARED_SHARED', () => {
    it('reports MODULE_IN_SHARED and SHARED_IN_IMPORTS during check', async () => {
      const r = setupRegistry();
      r.registerModule('orders', { imports: [], shared: [] }, '/project/src/modules/orders', '/project/src/modules/orders/index.ts', 'id_0');
      r.registerModule('users', { imports: ['@shared', 'orders'], shared: ['orders'] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');

      const graph: any = {
        modules: [
          { name: 'orders', dirPath: '/project/src/modules/orders', declaredImports: [], imports: [], files: [] },
          { name: 'users', dirPath: '/project/src/modules/users', declaredImports: ['orders'], imports: [], files: [] },
        ],
        submodules: [],
        domains: [],
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([]);

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations.map((violation) => violation.type)).toEqual(
        expect.arrayContaining([ViolationType.MODULE_IN_SHARED, ViolationType.SHARED_IN_IMPORTS]),
      );
    });

    it('Module imports @shared/utils without shared: ["@shared"] -> violation reported', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: [] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');
      
      const graph: any = {
        modules: [{ name: 'users', dirPath: '/project/src/modules/users', declaredImports: [], imports: [], files: [] }],
        submodules: [],
        domains: []
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([{ specifier: '@shared/utils', line: 1 }] as any);

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations).toHaveLength(1);
      expect(violations[0].type).toBe(ViolationType.UNDECLARED_SHARED);
      expect(violations[0].module).toBe('users');
    });

    it('Module imports @shared with shared: ["@shared"] -> no violation', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: ['@shared'] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');
      
      const graph: any = {
        modules: [{ name: 'users', dirPath: '/project/src/modules/users', declaredImports: ['@shared'], imports: [], files: [] }],
        submodules: [],
        domains: []
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([{ specifier: '@shared', line: 1 }] as any);

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations).toHaveLength(0);
    });

    it('Module imports @shared/utils even with shared: ["@shared"] -> UNDECLARED_SHARED (R269/R271)', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: ['@shared'] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');

      const graph: any = {
        modules: [{ name: 'users', dirPath: '/project/src/modules/users', declaredImports: ['@shared'], imports: [], files: [] }],
        submodules: [],
        domains: []
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([{ specifier: '@shared/utils', line: 1 }] as any);

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations.some(v => v.type === ViolationType.UNDECLARED_SHARED)).toBe(true);
    });

    it('SubModule imports @shared and parent module has shared: ["@shared"] -> no violation', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: ['@shared'] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');
      r.registerSubModule({ name: 'profile', parentModule: 'users', path: '/project/src/modules/users/profile' });

      const graph: any = {
        modules: [{ name: 'users', dirPath: '/project/src/modules/users', declaredImports: ['@shared'], imports: [], files: [] }],
        submodules: [{ name: 'profile', dirPath: '/project/src/modules/users/profile', parentModule: 'users', files: [] }],
        domains: []
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockImplementation((file: string) => {
        if (file.includes('dummy-sub')) return [{ specifier: '@shared', line: 1 }] as any;
        return [];
      });

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations).toHaveLength(0);
    });

    it('SubModule imports @shared/utils and parent module does NOT have @shared -> violation on parent', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: [] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');
      r.registerSubModule({ name: 'profile', parentModule: 'users', path: '/project/src/modules/users/profile' });

      const graph: any = {
        modules: [{ name: 'users', dirPath: '/project/src/modules/users', declaredImports: [], imports: [], files: [] }],
        submodules: [{ name: 'profile', dirPath: '/project/src/modules/users/profile', parentModule: 'users', files: [] }],
        domains: []
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockImplementation((file: string) => {
        if (file.includes('dummy-sub')) return [{ specifier: '@shared/utils', line: 1 }] as any;
        return [];
      });

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations).toHaveLength(1);
      expect(violations[0].type).toBe(ViolationType.UNDECLARED_SHARED);
      expect(violations[0].module).toBe('users'); // Reported on parent
    });
  });

  describe('Step B — UNUSED_SHARED', () => {
    it('Module declares shared: ["@shared"] but no file imports from @shared -> violation', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: ['@shared'] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');
      
      const graph: any = {
        modules: [{ name: 'users', dirPath: '/project/src/modules/users', declaredImports: ['@shared'], imports: [], files: [] }],
        submodules: [],
        domains: []
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([]);

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations).toHaveLength(1);
      expect(violations[0].type).toBe(ViolationType.UNUSED_SHARED);
      expect(violations[0].module).toBe('users');
    });

    it('Module declares shared: ["@shared"] and at least one file imports -> no violation', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: ['@shared'] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');

      const graph: any = {
        modules: [{ name: 'users', dirPath: '/project/src/modules/users', declaredImports: ['@shared'], imports: [], files: [] }],
        submodules: [],
        domains: []
      };

      // At least one file imports from @shared
      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([{ specifier: '@shared', line: 1 }] as any);

      const violations = await checkSharedAccess(graph, r, cwd);
      const unused = violations.filter(v => v.type === ViolationType.UNUSED_SHARED);
      expect(unused).toHaveLength(0);
    });

    it('Module declares shared: ["@shared"] and SubModule imports -> no violation (parent uses shared via child)', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: ['@shared'] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');
      r.registerSubModule({ name: 'profile', parentModule: 'users', path: '/project/src/modules/users/profile' });

      const graph: any = {
        modules: [{ name: 'users', dirPath: '/project/src/modules/users', declaredImports: ['@shared'], imports: [], files: [] }],
        submodules: [{ name: 'profile', dirPath: '/project/src/modules/users/profile', parentModule: 'users', files: [] }],
        domains: []
      };

      // Only the submodule imports @shared, not the parent module itself
      vi.spyOn(importScanner, 'extractModuleImports').mockImplementation((file: string) => {
        if (file.includes('dummy-sub')) return [{ specifier: '@shared', line: 1 }] as any;
        return [];
      });

      const violations = await checkSharedAccess(graph, r, cwd);
      const unused = violations.filter(v => v.type === ViolationType.UNUSED_SHARED && v.module === 'users');
      // SubModule usage counts as parent usage — no UNUSED_SHARED on the parent
      expect(unused).toHaveLength(0);
    });
  });

  describe('Step C — SHARED_SCOPE_VIOLATION', () => {
    it('Workspace module imports @billing/shared -> violation, always error', async () => {
      const r = setupRegistry();
      r.registerModule('orders', { imports: [], shared: [] }, '/project/src/workspace/orders', '/project/src/workspace/orders/index.ts', 'id_1', 'workspace');
      
      const graph: any = {
        modules: [{ name: 'orders', domain: 'workspace', dirPath: '/project/src/workspace/orders', declaredImports: [], imports: [], files: [] }],
        submodules: [],
        domains: [{ name: 'billing' }] // Register billing domain
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([{ specifier: '@billing/shared', line: 1 }] as any);

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations).toHaveLength(1);
      expect(violations[0].type).toBe(ViolationType.SHARED_SCOPE_VIOLATION);
      expect(violations[0].module).toBe('orders');
    });

    it('Billing module imports @billing/shared -> no violation', async () => {
      const r = setupRegistry();
      r.registerModule('payments', { imports: [], shared: [] }, '/project/src/billing/payments', '/project/src/billing/payments/index.ts', 'id_1', 'billing');
      
      const graph: any = {
        modules: [{ name: 'payments', domain: 'billing', dirPath: '/project/src/billing/payments', declaredImports: [], imports: [], files: [] }],
        submodules: [],
        domains: [{ name: 'billing' }]
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([{ specifier: '@billing/shared', line: 1 }] as any);

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations).toHaveLength(0);
    });

    it('Flat module (src/modules/) imports @billing/shared -> violation', async () => {
      const r = setupRegistry();
      r.registerModule('users', { imports: [], shared: [] }, '/project/src/modules/users', '/project/src/modules/users/index.ts', 'id_1');
      
      const graph: any = {
        modules: [{ name: 'users', domain: undefined, dirPath: '/project/src/modules/users', declaredImports: [], imports: [], files: [] }],
        submodules: [],
        domains: [{ name: 'billing' }]
      };

      vi.spyOn(importScanner, 'extractModuleImports').mockReturnValue([{ specifier: '@billing/shared', line: 1 }] as any);

      const violations = await checkSharedAccess(graph, r, cwd);
      expect(violations).toHaveLength(1);
      expect(violations[0].type).toBe(ViolationType.SHARED_SCOPE_VIOLATION);
    });

    it('Flat module imports @shared -> no violation (if declared)', async () => {
       // Done in UNDECLARED_SHARED test 2
    });
  });

  describe('Severity', () => {
    it('isErrorViolation determines if it causes exit 1', () => {
      expect(isErrorViolation({ type: ViolationType.SHARED_SCOPE_VIOLATION, severity: 'error' } as any)).toBe(true);
      expect(isErrorViolation({ type: ViolationType.SHARED_IMPORTS_BUSINESS, severity: 'error' } as any)).toBe(true);
      expect(isErrorViolation({ type: ViolationType.UNDECLARED_SHARED, severity: 'warn' } as any)).toBe(false);
      expect(isErrorViolation({ type: ViolationType.UNUSED_SHARED, severity: 'warn' } as any)).toBe(false);
    });
  });
});

describe('Shared Checker — Fase 6 real filesystem (R276, R284, R285)', () => {
  const tmpDirs: string[] = [];

  function makeTmpProject(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-shared-checker-'));
    tmpDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('R276: reports UNDECLARED_SHARED when shared[] contains anything other than exact @shared', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(usersDir, 'index.ts'), "export const u = 1;\n");

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });
    r.registerModule('users', { imports: [], shared: ['@billing/shared'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_1');

    const graph: any = {
      modules: [{ name: 'users', dirPath: usersDir, declaredImports: [], imports: [], files: [] }],
      submodules: [],
      domains: [{ name: 'billing', dirPath: path.join(root, 'src', 'billing') }],
    };

    const violations = await checkSharedAccess(graph, r, root);
    expect(violations.some(v => v.type === ViolationType.UNDECLARED_SHARED && v.module === 'users')).toBe(true);
  });

  it('R284: blocks @shared/* subpaths and relative imports into global shared from non-module files', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    const billingDir = path.join(root, 'src', 'billing');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(billingDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(sharedDir, 'utils.ts'), 'export const b = 2;\n');
    fs.writeFileSync(
      path.join(billingDir, 'index.ts'),
      "import { b } from '@shared/utils';\nimport { a } from '../shared/utils.js';\nexport const out = a + b;\n",
    );

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });

    const graph: any = {
      modules: [],
      submodules: [],
      domains: [{ name: 'billing', dirPath: billingDir }],
    };

    const violations = await checkSharedAccess(graph, r, root);
    const undeclared = violations.filter(v => v.type === ViolationType.UNDECLARED_SHARED);
    expect(undeclared).toHaveLength(2);
  });

  it('R285: reports SHARED_IMPORTS_BUSINESS for static, dynamic, require, alias, and relative imports from @shared to modules', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    const billingDir = path.join(root, 'src', 'billing');
    const invoicesDir = path.join(billingDir, 'invoices');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    fs.mkdirSync(invoicesDir, { recursive: true });
    fs.writeFileSync(path.join(usersDir, 'index.ts'), 'export const User = 1;\n');
    fs.writeFileSync(path.join(invoicesDir, 'index.ts'), 'export const Invoice = 1;\n');
    fs.writeFileSync(
      path.join(sharedDir, 'index.ts'),
      [
        "import { User } from '@modules/users';",
        "import { Invoice } from '@billing/invoices';",
        "import { BillingThing } from '@billing';",
        "import { RelUser } from '../modules/users/index.js';",
        "export async function loadDyn() { return import('@modules/users'); }",
        "export const reqMod = require('@usersAlias');",
        'export { User, Invoice, BillingThing, RelUser };',
      ].join('\n'),
    );

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });
    r.registerModule('users', { imports: [], shared: [] }, usersDir, path.join(usersDir, 'index.ts'), 'id_u');
    r.registerModule('invoices', { imports: [], shared: [] }, invoicesDir, path.join(invoicesDir, 'index.ts'), 'id_i', 'billing');

    const graph: any = {
      modules: [
        { name: 'users', dirPath: usersDir, declaredImports: [], imports: [], files: [] },
        { name: 'invoices', domain: 'billing', dirPath: invoicesDir, declaredImports: [], imports: [], files: [] },
      ],
      submodules: [],
      domains: [{ name: 'billing', dirPath: billingDir }],
    };

    const violations = await checkSharedAccess(graph, r, root, {
      '@usersAlias': './src/modules/users',
    });
    const biz = violations.filter(v => v.type === ViolationType.SHARED_IMPORTS_BUSINESS);
    expect(biz).toHaveLength(6);
    expect(biz.every(v => v.severity === 'error')).toBe(true);
  });

  it('R302: reports PRIVATE_IMPORT when non-module files access @<domain>/shared/<subpath> or _shared internals via relative path', async () => {
    const root = makeTmpProject();
    const billingDir = path.join(root, 'src', 'billing');
    const sharedDir = path.join(billingDir, '_shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), "export { db } from './db.js';\n");
    fs.writeFileSync(path.join(sharedDir, 'db.ts'), 'export const db = {};\n');
    fs.writeFileSync(
      path.join(billingDir, 'index.ts'),
      "import { db } from '@billing/shared/db';\nimport { db as relDb } from './_shared/db.js';\nexport { db, relDb };\n",
    );

    const r = createRegistry();
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: sharedDir, domain: 'billing' });

    const graph: any = {
      modules: [],
      submodules: [],
      domains: [{ name: 'billing', dirPath: billingDir }],
    };

    const violations = await checkSharedAccess(graph, r, root);
    const priv = violations.filter(v => v.type === ViolationType.PRIVATE_IMPORT);
    expect(priv).toHaveLength(2);
  });

  it('R305: reports SHARED_IMPORTS_BUSINESS when domain _shared imports from any business module (own or foreign domain) while allowing @shared', async () => {
    const root = makeTmpProject();
    const globalSharedDir = path.join(root, 'src', 'shared');
    const billingDir = path.join(root, 'src', 'billing');
    const billingSharedDir = path.join(billingDir, '_shared');
    const ordersDir = path.join(billingDir, 'orders');
    const shippingDir = path.join(root, 'src', 'shipping');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    const shippingSharedDir = path.join(shippingDir, '_shared');
    fs.mkdirSync(globalSharedDir, { recursive: true });
    fs.mkdirSync(billingSharedDir, { recursive: true });
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    fs.mkdirSync(shippingSharedDir, { recursive: true });
    fs.writeFileSync(path.join(globalSharedDir, 'index.ts'), 'export const ok = 1;\n');
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), 'export const Order = 1;\n');
    fs.writeFileSync(path.join(dispatchDir, 'index.ts'), 'export const Dispatch = 1;\n');
    fs.writeFileSync(path.join(shippingSharedDir, 'index.ts'), 'export const ShipShared = 1;\n');
    fs.writeFileSync(
      path.join(billingSharedDir, 'index.ts'),
      [
        "import { ok } from '@shared';",
        "import { Order } from '@billing/orders';",
        "import { BillingFacade } from '@billing';",
        "import { Dispatch } from '@modules/dispatch';",
        "import { ShipShared } from '@shipping/shared';",
        "import { RelOrder } from '../orders/index.js';",
        "export async function dyn() { return import('@shipping/dispatch'); }",
        'export { ok, Order, BillingFacade, Dispatch, ShipShared, RelOrder };',
      ].join('\n'),
    );

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: globalSharedDir });
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerDomain({ name: 'shipping', path: shippingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: billingSharedDir, domain: 'billing' });
    r.registerShared({ type: 'domain-scoped', alias: '@shipping/shared', path: shippingSharedDir, domain: 'shipping' });
    r.registerModule('orders', { imports: [], shared: [] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_o', 'billing');
    r.registerModule('dispatch', { imports: [], shared: [] }, dispatchDir, path.join(dispatchDir, 'index.ts'), 'id_d', 'shipping');

    const graph: any = {
      modules: [
        { name: 'orders', domain: 'billing', dirPath: ordersDir, declaredImports: [], imports: [], files: [] },
        { name: 'dispatch', domain: 'shipping', dirPath: dispatchDir, declaredImports: [], imports: [], files: [] },
      ],
      submodules: [],
      domains: [
        { name: 'billing', dirPath: billingDir },
        { name: 'shipping', dirPath: shippingDir },
      ],
    };

    const violations = await checkSharedAccess(graph, r, root);
    const biz = violations.filter(v => v.type === ViolationType.SHARED_IMPORTS_BUSINESS);
    expect(biz).toHaveLength(6);
    expect(biz.every(v => v.module === '@billing/shared' && v.severity === 'error')).toBe(true);
  });

  it('SHG-018b: reports SHARED_MISSING_INDEX in check when global shared directory has no index file', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'helper.ts'), 'export const h = 1;\n');

    const r = createRegistry();
    const graph: any = { modules: [], submodules: [], domains: [] };

    const violations = await checkSharedAccess(graph, r, root);
    const missing = violations.filter(v => v.type === ViolationType.SHARED_MISSING_INDEX);
    expect(missing).toHaveLength(1);
    expect(missing[0].module).toBe('@shared');
    expect(missing[0].severity).toBe('error');
  });

  it('SHG-041: builds a separate shared file analysis graph (type: shared) and detects internal shared cycles without polluting ModuleGraph', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), "export * from './a.js';\n");
    fs.writeFileSync(path.join(sharedDir, 'a.ts'), "import { b } from './b.js';\nexport const a = b;\n");
    fs.writeFileSync(path.join(sharedDir, 'b.ts'), "import { a } from './a.js';\nexport const b = a;\n");

    const sharedGraph = buildSharedFileGraph(sharedDir, root);
    expect(sharedGraph.nodes).toHaveLength(3);
    expect(sharedGraph.nodes.every(n => n.type === 'shared')).toBe(true);

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });
    const moduleGraph: any = { modules: [], submodules: [], domains: [] };

    const violations = await checkSharedAccess(moduleGraph, r, root);
    const cycles = violations.filter(v => v.type === ViolationType.CIRCULAR_DEPENDENCY);
    expect(cycles).toHaveLength(1);
    expect(cycles[0].module).toBe('@shared');
    expect(moduleGraph.modules).toEqual([]);
  });

  it('SHG-043: reports SHARED_SCOPE_VIOLATION when global shared imports @<domain>/shared', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    const billingDir = path.join(root, 'src', 'billing');
    const billingSharedDir = path.join(billingDir, '_shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(billingSharedDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), "import { x } from '@billing/shared';\nexport { x };\n");
    fs.writeFileSync(path.join(billingSharedDir, 'index.ts'), 'export const x = 1;\n');

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: billingSharedDir, domain: 'billing' });

    const graph: any = {
      modules: [],
      submodules: [],
      domains: [{ name: 'billing', dirPath: billingDir }],
    };

    const violations = await checkSharedAccess(graph, r, root);
    const scope = violations.filter(v => v.type === ViolationType.SHARED_SCOPE_VIOLATION);
    expect(scope).toHaveLength(1);
    expect(scope[0].module).toBe('@shared');
    expect(scope[0].severity).toBe('error');
  });

  it('SHG-045: blocks configured aliases targeting global shared internals or bypassing @shared index', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(sharedDir, 'secret.ts'), 'export const s = 2;\n');
    fs.writeFileSync(path.join(usersDir, 'index.ts'), "import { s } from '@sharedSecret';\nexport const u = s;\n");

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });
    r.registerModule('users', { imports: [], shared: ['@shared'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_u');

    const graph: any = {
      modules: [{ name: 'users', dirPath: usersDir, declaredImports: [], imports: [], files: [] }],
      submodules: [],
      domains: [],
    };

    const violations = await checkSharedAccess(graph, r, root, {
      '@sharedSecret': './src/shared/secret.ts',
    });
    const undeclared = violations.filter(v => v.type === ViolationType.UNDECLARED_SHARED);
    expect(undeclared).toHaveLength(1);
    expect(undeclared[0].module).toBe('users');
  });

  it('SHG-047: reports non-literal dynamic imports inside shared as a warning in check', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(
      path.join(sharedDir, 'index.ts'),
      "export async function load(name: string) { return import(`@modules/${name}`); }\n",
    );

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });
    const graph: any = { modules: [], submodules: [], domains: [] };

    const violations = await checkSharedAccess(graph, r, root);
    const dynWarns = violations.filter(v => v.severity === 'warn' && v.module === '@shared');
    expect(dynWarns).toHaveLength(1);
    expect(dynWarns[0].message).toContain('non-literal dynamic import');
  });

  it('SHG-069: code outside modules can consume @shared without declaring it, cannot use @<domain>/shared, and adds no module dependency', async () => {
    const root = makeTmpProject();
    const sharedDir = path.join(root, 'src', 'shared');
    const billingDir = path.join(root, 'src', 'billing');
    const billingSharedDir = path.join(billingDir, '_shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(billingSharedDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), 'export const ok = 1;\n');
    fs.writeFileSync(path.join(billingSharedDir, 'index.ts'), 'export const priv = 2;\n');
    fs.writeFileSync(
      path.join(root, 'src', 'server.ts'),
      "import { ok } from '@shared';\nimport { priv } from '@billing/shared';\nexport { ok, priv };\n",
    );

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: billingSharedDir, domain: 'billing' });

    const graph: any = {
      modules: [],
      submodules: [],
      domains: [{ name: 'billing', dirPath: billingDir }],
    };

    const violations = await checkSharedAccess(graph, r, root);
    expect(violations.filter(v => v.type === ViolationType.UNDECLARED_SHARED)).toHaveLength(0);
    const scope = violations.filter(v => v.type === ViolationType.SHARED_SCOPE_VIOLATION);
    expect(scope).toHaveLength(1);
    expect(scope[0].message).toContain('@billing/shared');
    expect(graph.modules).toEqual([]);
  });

  it('SHD-023 / SHD-026: reports SHARED_SCOPE_VIOLATION (always error) when another domain accesses _shared via @<domain>/shared, relative path, or configured alias', async () => {
    const root = makeTmpProject();
    const billingDir = path.join(root, 'src', 'billing');
    const billingSharedDir = path.join(billingDir, '_shared');
    const shippingDir = path.join(root, 'src', 'shipping');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    fs.mkdirSync(billingSharedDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    fs.writeFileSync(path.join(billingSharedDir, 'index.ts'), 'export const tax = 1;\n');
    fs.writeFileSync(path.join(billingSharedDir, 'internal.ts'), 'export const secret = 2;\n');
    fs.writeFileSync(
      path.join(dispatchDir, 'index.ts'),
      [
        "import { tax } from '@billing/shared';",
        "import { secret } from '../../billing/_shared/internal.js';",
        "import { secret as aliasSecret } from '@billingSecret';",
        'export const out = tax + secret + aliasSecret;',
      ].join('\n'),
    );

    const r = createRegistry();
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerDomain({ name: 'shipping', path: shippingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: billingSharedDir, domain: 'billing' });
    r.registerModule('dispatch', { imports: [], shared: [] }, dispatchDir, path.join(dispatchDir, 'index.ts'), 'id_d', 'shipping');

    const graph: any = {
      modules: [
        { name: 'dispatch', domain: 'shipping', dirPath: dispatchDir, declaredImports: [], imports: [], files: [] },
      ],
      submodules: [],
      domains: [
        { name: 'billing', dirPath: billingDir },
        { name: 'shipping', dirPath: shippingDir },
      ],
    };

    const violations = await checkSharedAccess(graph, r, root, {
      '@billingSecret': './src/billing/_shared/internal.ts',
    });
    const scope = violations.filter(v => v.type === ViolationType.SHARED_SCOPE_VIOLATION);
    expect(scope).toHaveLength(3);
    expect(scope.every(v => v.severity === 'error' && isErrorViolation(v))).toBe(true);
  });

  it('SHD-034: builds shared file analysis graph (type: shared) for domain _shared and detects internal cycles without polluting ModuleGraph', async () => {
    const root = makeTmpProject();
    const billingDir = path.join(root, 'src', 'billing');
    const billingSharedDir = path.join(billingDir, '_shared');
    fs.mkdirSync(billingSharedDir, { recursive: true });
    fs.writeFileSync(path.join(billingSharedDir, 'index.ts'), "export * from './a.js';\n");
    fs.writeFileSync(path.join(billingSharedDir, 'a.ts'), "import { b } from './b.js';\nexport const a = b;\n");
    fs.writeFileSync(path.join(billingSharedDir, 'b.ts'), "import { a } from './a.js';\nexport const b = a;\n");

    const sharedGraph = buildSharedFileGraph(billingSharedDir, root);
    expect(sharedGraph.nodes).toHaveLength(3);
    expect(sharedGraph.nodes.every(n => n.type === 'shared')).toBe(true);

    const r = createRegistry();
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: billingSharedDir, domain: 'billing' });
    const moduleGraph: any = { modules: [], submodules: [], domains: [{ name: 'billing', dirPath: billingDir }] };

    const violations = await checkSharedAccess(moduleGraph, r, root);
    const cycles = violations.filter(v => v.type === ViolationType.CIRCULAR_DEPENDENCY);
    expect(cycles).toHaveLength(1);
    expect(cycles[0].module).toBe('@billing/shared');
    expect(cycles[0].domain).toBe('billing');
    expect(moduleGraph.modules).toEqual([]);
  });

  it('SHD-049 / SHD-050: blocks same-domain configured alias into _shared internals and warns on non-literal dynamic import in _shared', async () => {
    const root = makeTmpProject();
    const billingDir = path.join(root, 'src', 'billing');
    const billingSharedDir = path.join(billingDir, '_shared');
    const ordersDir = path.join(billingDir, 'orders');
    fs.mkdirSync(billingSharedDir, { recursive: true });
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.writeFileSync(
      path.join(billingSharedDir, 'index.ts'),
      "export async function loadDyn(m: string) { return import(`@billing/${m}`); }\n",
    );
    fs.writeFileSync(path.join(billingSharedDir, 'secret.ts'), 'export const s = 1;\n');
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { s } from '@billingSecret';\nexport const o = s;\n");

    const r = createRegistry();
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: billingSharedDir, domain: 'billing' });
    r.registerModule('orders', { imports: [], shared: [] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_o', 'billing');

    const graph: any = {
      modules: [{ name: 'orders', domain: 'billing', dirPath: ordersDir, declaredImports: [], imports: [], files: [] }],
      submodules: [],
      domains: [{ name: 'billing', dirPath: billingDir }],
    };

    const violations = await checkSharedAccess(graph, r, root, {
      '@billingSecret': './src/billing/_shared/secret.ts',
    });
    expect(violations.some(v => v.type === ViolationType.PRIVATE_IMPORT && v.module === 'orders')).toBe(true);
    expect(violations.some(v => v.severity === 'warn' && v.module === '@billing/shared' && v.message.includes('non-literal dynamic import'))).toBe(true);
  });
});
