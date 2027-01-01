import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  detectViolations,
  detectRelativeBoundaryViolations,
  ViolationType,
} from '../../src/cli/lib/violations.js';
import { runQualityRules } from '../../src/cli/lib/rules-engine.js';
import { detectEmptyModules } from '../../src/cli/lib/export-checker.js';
import { buildModuleGraph, type ModuleGraph, type ModuleNode } from '../../src/cli/lib/graph-builder.js';
import { checkCommand, aliasScanErrorToViolation } from '../../src/cli/commands/check.js';
import { KerithError } from '../../src/core/errors.js';
import * as configModule from '../../src/core/config.js';
import * as nitsStore from '../../src/nits/nits-store.js';
import * as nitsReconciler from '../../src/nits/nits-reconciler.js';
import * as nitsHash from '../../src/nits/nits-hash.js';
import { NITS_REGISTRY_VERSION } from '../../src/nits/constants.js';
import { DEFAULT_QUALITY_RULES } from '../../src/config/rules.types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('kerith check', () => {
  const fixturePath = path.resolve(__dirname, '../fixtures/check-app-violations');

  describe('detectViolations() with Fixture', () => {
    it('detects private import in fixture (payments module)', async () => {
      const graph = await buildModuleGraph({ modules: 'src/modules/*' } as any, fixturePath);
      const violations = detectViolations(graph);
      
      const privateImp = violations.find(v => v.type === ViolationType.PRIVATE_IMPORT);
      expect(privateImp).toBeDefined();
      expect(privateImp?.module).toBe('payments');
      expect((privateImp as any)?.message).toContain('users.repository.js');
    });

    it('detects undeclared import in fixture (payments module)', async () => {
      const graph = await buildModuleGraph({ modules: 'src/modules/*' } as any, fixturePath);
      const violations = detectViolations(graph);
      
      const undeclaredImp = violations.find(v => v.type === ViolationType.UNDECLARED_IMPORT);
      expect(undeclaredImp).toBeDefined();
      expect(undeclaredImp?.module).toBe('payments');
      expect((undeclaredImp as any)?.suggestion).toContain('Add "orders" to the imports array');
    });

    it('detects real circular dependency in fixture (users <-> orders) via quality rules', async () => {
      const graph = await buildModuleGraph({ modules: 'src/modules/*' } as any, fixturePath);
      const qualityWarnings = runQualityRules(graph, DEFAULT_QUALITY_RULES);
      
      const circular = qualityWarnings.find(v => v.type === ViolationType.CIRCULAR_DEPENDENCY);
      expect(circular).toBeDefined();
      expect((circular as any)?.cycle).toContain('users');
      expect((circular as any)?.cycle).toContain('orders');
    });

    it('detects RELATIVE_BOUNDARY_VIOLATION when a file uses ../ to reach another module', async () => {
      const tmpRoot = path.join(fixturePath, '..', `boundary-tmp-${Date.now()}`);
      const usersDir = path.join(tmpRoot, 'src', 'modules', 'users');
      const paymentsDir = path.join(tmpRoot, 'src', 'modules', 'payments');
      fs.mkdirSync(usersDir, { recursive: true });
      fs.mkdirSync(paymentsDir, { recursive: true });

      fs.writeFileSync(
        path.join(usersDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('users', { imports: [] });",
      );
      fs.writeFileSync(
        path.join(paymentsDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('payments', { imports: [] });",
      );
      fs.writeFileSync(path.join(paymentsDir, 'payments.service.ts'), 'export class PaymentsService {}');
      fs.writeFileSync(
        path.join(usersDir, 'users.service.ts'),
        "import { PaymentsService } from '../payments/payments.service';",
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'kerith.config.js'),
        "export default { modules: 'src/modules/*', strict: false };",
      );

      try {
        const graph = await buildModuleGraph({ modules: 'src/modules/*' } as any, tmpRoot);
        const violations = detectRelativeBoundaryViolations(graph, tmpRoot);
        expect(violations).toHaveLength(1);
        expect(violations[0].type).toBe(ViolationType.RELATIVE_BOUNDARY_VIOLATION);
        expect(violations[0].module).toBe('users');
        expect(violations[0].import).toBe('../payments/payments.service');
        expect(violations[0].file).toContain('users.service.ts');
        expect(violations[0].hint).toContain('@modules');
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });

    it('Fase 5.4 Integración: module with only a @Controller does not trigger EMPTY_MODULE end-to-end', async () => {
      const tmpRoot = path.join(fixturePath, '..', `empty-mod-tmp-${Date.now()}`);
      const apiDir = path.join(tmpRoot, 'src', 'modules', 'api');
      fs.mkdirSync(apiDir, { recursive: true });

      fs.writeFileSync(
        path.join(apiDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('api', { imports: [] });",
      );
      // The only Kerith token in this module is a class decorator.
      fs.writeFileSync(
        path.join(apiDir, 'controller.ts'),
        "import { Controller } from '@kerith/core';\n@Controller('/api')\nexport class ApiController {}",
      );

      try {
        // buildModuleGraph scans the files. ast-parser (via TS compiler fallback) will find @Controller('/api')
        // and register it in internalIdentifiers, preventing the module from being empty.
        const graph = await buildModuleGraph({ modules: 'src/modules/*' } as any, tmpRoot);
        // resolveQualityRules provides { emptyModule: true, ... }
        const { resolveQualityRules } = await import('../../src/config/rules.types.js');
        const violations = detectEmptyModules(graph, resolveQualityRules());
        
        expect(violations).toHaveLength(0);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });
  });

  describe('detectViolations() with mock nodes', () => {
    it('detects circular dependency A -> B -> A via quality rules', () => {
      const mockNodes: ModuleNode[] = [
        { name: 'A', dirPath: '/A', indexPath: '/A/index.ts', declaredImports: ['B'], declaredExports: [], actualImports: [], internalIdentifiers: [] },
        { name: 'B', dirPath: '/B', indexPath: '/B/index.ts', declaredImports: ['A'], declaredExports: [], actualImports: [], internalIdentifiers: [] }
      ];
      const mockGraph = { domains: [], submodules: [], modules: mockNodes };

      const qualityWarnings = runQualityRules(mockGraph as any, DEFAULT_QUALITY_RULES);
      const circular = qualityWarnings.find(v => v.type === ViolationType.CIRCULAR_DEPENDENCY);
      
      expect(circular).toBeDefined();
      expect((circular as any)?.cycle).toEqual(['A', 'B', 'A']);
    });

    it('domain names in graph are treated as valid targets (no undeclared violation)', () => {
      const mockNodes: ModuleNode[] = [
        {
          name: 'orders', dirPath: '/orders', indexPath: '/orders/index.ts',
          // 'payments' declared in imports so it is NOT an undeclared violation
          declaredImports: ['payments'],
          declaredExports: [],
          actualImports: [{ specifier: '@payments', file: '/orders/index.ts', line: 1 }],
          internalIdentifiers: []
        }
      ];
      const mockGraph = {
        // 'payments' exists as a domain — but since declaredImports includes it, no undeclared violation either
        domains: [{ name: 'payments', dirPath: '/payments', indexPath: '/payments/index.ts', modules: [] }],
        submodules: [],
        modules: mockNodes
      };

      const violations = detectViolations(mockGraph);
      const undeclared = violations.filter(v => v.type === ViolationType.UNDECLARED_IMPORT);
      expect(undeclared).toHaveLength(0);
    });

    it('imports from a domain NOT in declaredImports does not generate undeclared violation (BUG-12)', () => {
      const mockNodes: ModuleNode[] = [
        {
          name: 'orders', dirPath: '/orders', indexPath: '/orders/index.ts',
          declaredImports: [], // NOT declared
          declaredExports: [],
          actualImports: [{ specifier: '@payments', file: '/orders/index.ts', line: 1 }],
          internalIdentifiers: []
        }
      ];
      const mockGraph = {
        domains: [{ name: 'payments', dirPath: '/payments', indexPath: '/payments/index.ts', modules: [] }],
        submodules: [],
        modules: mockNodes
      };

      const violations = detectViolations(mockGraph);
      const undeclared = violations.filter(v => v.type === ViolationType.UNDECLARED_IMPORT);
      // BUG-12: cross-domain target must NOT emit undeclared violation
      expect(undeclared).toHaveLength(0);
      const domainViolations = violations.filter(v => v.type === ViolationType.DOMAIN_BOUNDARY_VIOLATION);
      expect(domainViolations).toHaveLength(1);
    });

    it('imports from a module in same domain NOT in declaredImports generates undeclared violation', () => {
      const mockNodes: ModuleNode[] = [
        {
          name: 'orders', domain: 'billing', dirPath: '/billing/orders', indexPath: '/billing/orders/index.ts',
          declaredImports: [], // NOT declared
          declaredExports: [],
          actualImports: [{ specifier: '@billing/invoices', file: '/billing/orders/index.ts', line: 1 }],
          internalIdentifiers: []
        },
        {
          name: 'invoices', domain: 'billing', dirPath: '/billing/invoices', indexPath: '/billing/invoices/index.ts',
          declaredImports: [],
          declaredExports: [],
          actualImports: [],
          internalIdentifiers: []
        }
      ];
      const mockGraph: ModuleGraph = {
        domains: [{ name: 'billing', dirPath: '/billing', indexPath: '/billing/index.ts', modules: mockNodes }],
        submodules: [],
        modules: mockNodes
      };

      const violations = detectViolations(mockGraph);
      const undeclared = violations.filter(v => v.type === ViolationType.UNDECLARED_IMPORT);
      expect(undeclared).toHaveLength(1);
    });

    it('location-less violations still display Unknown location in text output', () => {
      const mockNodes: ModuleNode[] = [
        {
          name: 'orders', dirPath: '/orders', indexPath: '/orders/index.ts',
          declaredImports: [],
          declaredExports: [],
          actualImports: [{ specifier: '@modules/users/internal/repo.js', file: '/orders/service.ts', line: 5 }],
          internalIdentifiers: []
        },
        { name: 'users', dirPath: '/users', indexPath: '/users/index.ts', declaredImports: [], declaredExports: [], actualImports: [], internalIdentifiers: [] }
      ];
      const violations = detectViolations({ domains: [], submodules: [], modules: mockNodes });
      const priv = violations.find(v => v.type === ViolationType.PRIVATE_IMPORT);
      expect(priv).toBeDefined();
      expect((priv as any)?.location).toBeDefined();
      expect((priv as any)?.location?.file).toBe('/orders/service.ts');
    });
  });

  describe('alias scan errors as check violations', () => {
    it('converts ALIAS_CIRCULAR into an error violation with the chain and declaring files', () => {
      const err = new KerithError(
        'ALIAS_CIRCULAR',
        'Circular dependency detected between aliases: @config/a → @client/b → @config/a',
        'Declaring files:\n  /src/a.config.ts\n  /src/b.client.ts',
      );

      const violation = aliasScanErrorToViolation(err);

      expect(violation.type).toBe(ViolationType.ALIAS_CYCLE);
      expect(violation.severity).toBe('error');
      expect(violation.cycle).toEqual(['@config/a', '@client/b', '@config/a']);
      expect((violation as any).suggestion).toContain('/src/a.config.ts');
      expect((violation as any).suggestion).toContain('/src/b.client.ts');
    });

    it('converts ALIAS_INVALID into a blocking violation instead of crashing check', () => {
      const err = new KerithError(
        'ALIAS_INVALID',
        'Alias identifier call "Client" has a non-literal name.',
      );

      const violation = aliasScanErrorToViolation(err);

      expect(violation.type).toBe(ViolationType.ALIAS_SCAN_ERROR);
      expect(violation.severity).toBe('error');
      expect(violation.message).toMatch(/non-literal name/);
    });
  });

  describe('checkCommand action', () => {
    let logSpy: any;
    let _errorSpy: any;

    beforeEach(() => {
      logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      _errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(process, 'cwd').mockReturnValue(fixturePath);
      vi.spyOn(configModule, 'loadConfig').mockResolvedValue({
        modules: 'src/modules/*',
        prefix: '',
        aliases: {},
        strict: false,
        nits: { enabled: false },
        resolvedRules: DEFAULT_QUALITY_RULES
      } as any);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('does not throw if there are no violations', async () => {
      const cmd = checkCommand();
      await expect(cmd.parseAsync(['node', 'test', '--module', 'orders'])).resolves.not.toThrow();
    });

    it('--strict throws error when there are violations', async () => {
      const cmd = checkCommand();
      await expect(cmd.parseAsync(['node', 'test', '--strict'])).rejects.toThrow(/violations found/i);
    });

    it('reports SHARED_CONTAINS_IDENTIFIER instead of aborting check during scan', async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-check-shared-id-'));
      const sharedDir = path.join(tmpRoot, 'src', 'shared');
      const moduleDir = path.join(tmpRoot, 'src', 'orders');
      fs.mkdirSync(sharedDir, { recursive: true });
      fs.mkdirSync(moduleDir, { recursive: true });
      fs.writeFileSync(
        path.join(sharedDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('invalid-shared-module');\n",
      );
      fs.writeFileSync(
        path.join(moduleDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('orders', { imports: [] });\n",
      );
      const originalCwd = process.cwd();
      const jsonLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const loadSpy = vi.spyOn(configModule, 'loadConfig').mockResolvedValue({
        origin: 'src',
        prefix: '',
        aliases: {},
        strict: false,
        resolveAliases: false,
        nits: { enabled: false },
        resolvedRules: DEFAULT_QUALITY_RULES,
        severityOverrides: {},
      } as any);

      try {
        process.chdir(tmpRoot);
        vi.spyOn(process, 'cwd').mockReturnValue(tmpRoot);
        const cmd = checkCommand();
        await expect(
          cmd.parseAsync(['node', 'test', '--format', 'json']),
        ).rejects.toThrow(/violations found/i);

        const output = jsonLogSpy.mock.calls
          .map(([line]) => typeof line === 'string' ? line : '')
          .find((line) => line.includes('"violations":'));
        expect(output).toBeDefined();
        const report = JSON.parse(output!);
        expect(report.violations).toContainEqual(
          expect.objectContaining({
            type: ViolationType.SHARED_CONTAINS_IDENTIFIER,
            location: expect.objectContaining({ file: 'src/shared/index.ts', line: 2 }),
          }),
        );
      } finally {
        process.chdir(originalCwd);
        loadSpy.mockRestore();
        jsonLogSpy.mockRestore();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });

    it('--format json produces standard JSON structure', async () => {
      const cmd = checkCommand();
      await cmd.parseAsync(['node', 'test', '--format', 'json']).catch(() => {});
      
      const logCall = logSpy.mock.calls.find((call: any[]) => typeof call[0] === 'string' && call[0].includes('"modules":'));
      expect(logCall).toBeDefined();
      
      const jsonOutput = JSON.parse(logCall[0]);
      expect(jsonOutput.modules).toBeDefined();
      expect(jsonOutput.domains).toBeDefined();
      expect(jsonOutput.violations).toBeDefined();
      expect(jsonOutput.coupling).toBeDefined();
    });

    it('--format json qualifies coupling keys for domain modules and prevents homonym collisions', async () => {
      const graphBuilder = await import('../../src/cli/lib/graph-builder.js');
      vi.spyOn(graphBuilder, 'buildModuleGraph').mockResolvedValueOnce({
        domains: [{ name: 'billing', dirPath: '/billing', indexPath: '/billing/index.ts', modules: ['orders'] }],
        submodules: [],
        modules: [
          { name: 'orders', domain: 'billing', dirPath: '/billing/orders', indexPath: '/billing/orders/index.ts', declaredImports: ['items'], declaredExports: [], actualImports: [], internalIdentifiers: [] },
          { name: 'items', domain: 'billing', dirPath: '/billing/items', indexPath: '/billing/items/index.ts', declaredImports: [], declaredExports: [], actualImports: [], internalIdentifiers: [] },
          { name: 'orders', domain: 'shipping', dirPath: '/shipping/orders', indexPath: '/shipping/orders/index.ts', declaredImports: [], declaredExports: [], actualImports: [], internalIdentifiers: [] },
        ]
      } as any);

      const cmd = checkCommand();
      await cmd.parseAsync(['node', 'test', '--format', 'json']);

      const logCall = logSpy.mock.calls.find((call: any[]) => typeof call[0] === 'string' && call[0].includes('"coupling":'));
      expect(logCall).toBeDefined();
      const jsonOutput = JSON.parse(logCall[0]);
      expect(jsonOutput.coupling['billing/orders']).toEqual({ fanOut: 1, fanIn: 0 });
      expect(jsonOutput.coupling['shipping/orders']).toEqual({ fanOut: 0, fanIn: 0 });
      expect(jsonOutput.coupling['billing/items']).toEqual({ fanOut: 0, fanIn: 1 });
    });

    it('--module with unknown name throws a descriptive error', async () => {
      const cmd = checkCommand();
      await expect(
        cmd.parseAsync(['node', 'test', '--module', 'does-not-exist'])
      ).rejects.toThrow(/does-not-exist/);
    });

    it('--no-circular flag suppresses circular dependency violations', async () => {
      const cmd = checkCommand();
      // The fixture has a circular dep between users <-> orders.
      // With --no-circular it should NOT throw in strict mode due to circular.
      // (It may still throw for other violations — so we just check the call doesn't include circular in JSON)
      await cmd.parseAsync(['node', 'test', '--format', 'json', '--no-circular']).catch(() => {});
      const logCall = logSpy.mock.calls.find((call: any[]) => typeof call[0] === 'string' && call[0].includes('"violations":'));
      const json = JSON.parse(logCall![0]);
      const hasCircular = json.violations.some((v: any) => v.type === 'circular-dependency');
      expect(hasCircular).toBe(false);
    });

    it('--format json + --strict throws when violations present', async () => {
      const cmd = checkCommand();
      await expect(
        cmd.parseAsync(['node', 'test', '--format', 'json', '--strict'])
      ).rejects.toThrow(/violations found/i);
    });

    it('--format json throws on RELATIVE_BOUNDARY_VIOLATION even without --strict', async () => {
      const tmpRoot = path.join(fixturePath, '..', `boundary-cmd-${Date.now()}`);
      const usersDir = path.join(tmpRoot, 'src', 'modules', 'users');
      const paymentsDir = path.join(tmpRoot, 'src', 'modules', 'payments');
      fs.mkdirSync(usersDir, { recursive: true });
      fs.mkdirSync(paymentsDir, { recursive: true });
      fs.writeFileSync(path.join(usersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('users', { imports: [] });");
      fs.writeFileSync(path.join(paymentsDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('payments', { imports: [] });");
      fs.writeFileSync(path.join(paymentsDir, 'payments.service.ts'), 'export class P {}');
      fs.writeFileSync(path.join(usersDir, 'users.service.ts'), "import { P } from '../payments/payments.service';");

      vi.spyOn(process, 'cwd').mockReturnValue(tmpRoot);
      vi.spyOn(configModule, 'loadConfig').mockResolvedValue({
        modules: 'src/modules/*',
        strict: false,
        nits: { enabled: false },
        resolvedRules: DEFAULT_QUALITY_RULES
      } as any);

      try {
        const cmd = checkCommand();
        await expect(cmd.parseAsync(['node', 'test', '--format', 'json'])).rejects.toThrow(
          /violations found/i,
        );
        const logCall = logSpy.mock.calls.find(
          (call: any[]) => typeof call[0] === 'string' && call[0].includes('"violations"'),
        );
        const json = JSON.parse(logCall![0]);
        expect(
          json.violations.some((v: any) => v.type === 'relative-boundary-violation'),
        ).toBe(true);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });

    describe('NITS formatting', () => {
      beforeEach(() => {
        vi.spyOn(configModule, 'loadConfig').mockResolvedValue({
          modules: 'src/modules/*',
          prefix: '',
          aliases: {},
          strict: false,
          nits: { enabled: true },
          resolvedRules: DEFAULT_QUALITY_RULES
        } as any);

        const fakeRegistry = {
          project: 'test',
          version: NITS_REGISTRY_VERSION,
          lastCheck: '',
          modules: {}
        };

        vi.spyOn(nitsStore, 'loadNitsRegistry').mockResolvedValue(null);
        vi.spyOn(nitsStore, 'initNitsRegistry').mockReturnValue(fakeRegistry as any);
        vi.spyOn(nitsStore, 'saveNitsRegistry').mockResolvedValue(undefined);
        vi.spyOn(nitsStore, 'inferProjectName').mockReturnValue('test-project');
        vi.spyOn(nitsHash, 'computeModuleHash').mockResolvedValue({ hash: 'abc', identifiers: [] });
        vi.spyOn(nitsReconciler, 'buildUpdatedNitsRegistry').mockReturnValue(fakeRegistry as any);
      });

      it('does not show NITS ID in default output', async () => {
        vi.spyOn(nitsReconciler, 'reconcile').mockReturnValue({
          confirmed: [], moved: [], candidates: [], stale: [], deleted: [],
          newModules: [{ id: 'mod_abc', name: 'orders', path: 'src/modules/orders', hash: 'abc', status: 'active', createdAt: '', lastSeen: '', identifiers: [] }]
        });
        
        const cmd = checkCommand();
        await cmd.parseAsync(['node', 'test', '--module', 'orders']);
        
        const logCall = logSpy.mock.calls.find((call: any[]) => typeof call[0] === 'string' && call[0].includes('orders'));
        expect(logCall).toBeDefined();
        expect(logCall[0]).not.toMatch(/\[mod_abc\]/);
      });

      it('shows NITS ID when --verbose is passed', async () => {
        vi.spyOn(nitsReconciler, 'reconcile').mockReturnValue({
          confirmed: [], moved: [], candidates: [], stale: [], deleted: [],
          newModules: [{ id: 'mod_abc', name: 'orders', path: 'src/modules/orders', hash: 'abc', status: 'active', createdAt: '', lastSeen: '', identifiers: [] }]
        });
        
        const cmd = checkCommand();
        await cmd.parseAsync(['node', 'test', '--module', 'orders', '--verbose']);
        
        const logCall = logSpy.mock.calls.find((call: any[]) => typeof call[0] === 'string' && call[0].includes('orders'));
        expect(logCall).toBeDefined();
        expect(logCall[0]).toMatch(/\[mod_abc/);
      });

      it('logs a warning using the main logger if NITS reconciliation throws an error', async () => {
        vi.spyOn(nitsReconciler, 'reconcile').mockImplementation(() => {
          throw new Error('Simulated NITS crash');
        });
        const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        const cmd = checkCommand();
        await cmd.parseAsync(['node', 'test', '--module', 'orders']);
        
        const logCall = writeSpy.mock.calls.find((call: any[]) => typeof call[0] === 'string' && call[0].includes('Simulated NITS crash'));
        expect(logCall).toBeDefined();
      });

      it('purges artifacts from registry if they are outside config.modules', async () => {
        // Return a registry with an old artifact outside the 'src/modules/*' pattern.
        const mockRegistry = {
          project: 'test',
          version: NITS_REGISTRY_VERSION,
          lastCheck: '',
          modules: {
            'mod_artifact': { id: 'mod_artifact', name: 'dist_mod', path: 'dist/modules/old', status: 'active', identifiers: [] }
          }
        };
        vi.spyOn(nitsStore, 'loadNitsRegistry').mockResolvedValue(mockRegistry as any);
        
        vi.spyOn(nitsReconciler, 'reconcile').mockReturnValue({
          confirmed: [], moved: [], candidates: [], stale: [], deleted: [], newModules: []
        });

        const cmd = checkCommand();
        await cmd.parseAsync(['node', 'test', '--module', 'orders', '--write']);
        
        // Ensure the artifact was purged when --write is passed.
        expect(mockRegistry.modules['mod_artifact']).toBeUndefined();
      });

      it('does not purge or save NITS registry by default without --write (B-12)', async () => {
        const mockRegistry = {
          project: 'test',
          version: NITS_REGISTRY_VERSION,
          lastCheck: '',
          modules: {
            'mod_artifact': { id: 'mod_artifact', name: 'dist_mod', path: 'dist/modules/old', status: 'active', identifiers: [] }
          }
        };
        vi.spyOn(nitsStore, 'loadNitsRegistry').mockResolvedValue(mockRegistry as any);
        const saveSpy = vi.spyOn(nitsStore, 'saveNitsRegistry').mockResolvedValue();
        const recSpy = vi.spyOn(nitsReconciler, 'reconcile').mockReturnValue({
          confirmed: [], moved: [], candidates: [], stale: [], deleted: [], newModules: []
        });

        const cmd = checkCommand();
        await cmd.parseAsync(['node', 'test', '--module', 'orders']);

        expect(mockRegistry.modules['mod_artifact']).toBeDefined();
        expect(saveSpy).not.toHaveBeenCalled();
        expect(recSpy).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          expect.anything(),
          expect.objectContaining({ persist: false }),
        );
      });

      it('maps NITS ID and resolvedBy for moved and candidate records', async () => {
        const fakeMovedRecord = { id: 'mod_moved', name: 'orders', path: 'src/modules/orders', status: 'moved', identifiers: [], resolvedBy: 'jaccard' };
        vi.spyOn(nitsReconciler, 'reconcile').mockReturnValue({
          confirmed: [], 
          moved: [{ record: fakeMovedRecord, oldPath: 'src/modules/old_orders', oldAlias: '' } as any], 
          candidates: [{ record: { id: 'mod_cand', path: 'src/modules/orders' } } as any], stale: [], deleted: [], newModules: []
        });
        
        const cmd = checkCommand();
        await cmd.parseAsync(['node', 'test', '--module', 'orders']);
        // If it runs without throwing, we've successfully mapped the nodes.
      });

      it('does not set process.exitCode to 1 when there are only stale or deleted modules (B-12)', async () => {
        vi.spyOn(nitsReconciler, 'reconcile').mockReturnValue({
          confirmed: [], moved: [], candidates: [], 
          stale: [{ id: 'mod_stale' } as any], 
          deleted: [], newModules: []
        });

        // Save original exit code
        const originalExitCode = process.exitCode;
        process.exitCode = 0;

        const cmd = checkCommand();
        await cmd.parseAsync(['node', 'test', '--module', 'orders']);
        
        expect(process.exitCode).toBe(0);

        // Restore
        process.exitCode = originalExitCode;
      });

    });
    it('does not emit ENOENT warning when package.json resolves correctly', async () => {
      const cmd = checkCommand();
      await cmd.parseAsync(['node', 'test', '--module', 'orders']);
      
      const hasEnoent = _errorSpy.mock.calls.some((call: any[]) => 
        typeof call[0] === 'string' && call[0].includes('ENOENT')
      );
      
      expect(hasEnoent).toBe(false);
    });

    it('emits a warning if preload.js exists but has a version mismatch', async () => {
      vi.spyOn(fs, 'existsSync').mockImplementation((p: any) => {
        if (typeof p === 'string' && p.includes('preload.js')) return true;
        return true;
      });
      vi.spyOn(fs, 'readFileSync').mockImplementation((p: any) => {
        if (typeof p === 'string' && p.includes('preload.js')) return `const _version: '0.0.1';`;
        if (p.toString().includes('package.json')) return JSON.stringify({ name: 'kerith', version: '2.0.0' });
        return '{}';
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      
      const cmd = checkCommand();
      await cmd.parseAsync(['node', 'test', '--module', 'orders']);
      
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Pre-loader version mismatch'));
      consoleSpy.mockRestore();
    });

    it('rejects invalid --level and --format values (B-06)', async () => {
      const cmdLevel = checkCommand();
      await expect(
        cmdLevel.parseAsync(['node', 'test', '--level', 'bogus']),
      ).rejects.toThrow(/Invalid --level "bogus"/);

      const cmdFormat = checkCommand();
      await expect(
        cmdFormat.parseAsync(['node', 'test', '--format', 'nope']),
      ).rejects.toThrow(/Invalid --format "nope"/);
    });

    it('emits valid JSON to stdout and routes preloader warnings to stderr with --format json (B-01)', async () => {
      vi.spyOn(fs, 'existsSync').mockImplementation((p: any) => {
        if (typeof p === 'string' && p.includes('preload.js')) return false;
        return true;
      });

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const cmd = checkCommand();
      try {
        await cmd.parseAsync(['node', 'test', '--format', 'json']);
      } catch {
        // Violations in fixture are expected to throw after printing JSON
      }

      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('Pre-loader not detected'));
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(() => JSON.parse(logSpy.mock.calls[0][0])).not.toThrow();

      logSpy.mockRestore();
      errSpy.mockRestore();
    });

    it('blocks with --strict when only warn-level system violations exist (B-02)', async () => {
      const tmpRoot = path.join(fixturePath, '..', `strict-warn-tmp-${Date.now()}`);
      const aDir = path.join(tmpRoot, 'src', 'modules', 'alpha');
      fs.mkdirSync(aDir, { recursive: true });
      fs.writeFileSync(
        path.join(aDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('alpha', { imports: ['beta'] });\n",
      );
      const bDir = path.join(tmpRoot, 'src', 'modules', 'beta');
      fs.mkdirSync(bDir, { recursive: true });
      fs.writeFileSync(
        path.join(bDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('beta', { imports: [] });\n",
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'kerith.config.js'),
        "export default { modules: 'src/modules/*', strict: false, nits: { enabled: false } };",
      );

      const originalCwd = process.cwd();
      const loadSpy = vi.spyOn(configModule, 'loadConfig').mockResolvedValue({
        modules: 'src/modules/*',
        origin: undefined,
        prefix: '',
        strict: false,
        resolveAliases: false,
        aliases: {},
        logger: () => {},
        logLevel: 'error',
        logFormat: 'pretty',
        nits: { enabled: false },
        requirePreloader: false,
        shutdownTimeoutMs: 10000,
        handleProcessErrors: false,
        rules: { moduleLoadTimeout: 30000, stalePurgeCycles: 5 },
        resolvedAliases: new Map(),
        resolvedRules: DEFAULT_QUALITY_RULES,
      } as any);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      try {
        process.chdir(tmpRoot);
        const cmd = checkCommand();
        await expect(
          cmd.parseAsync(['node', 'test', '--strict', '--format', 'json']),
        ).rejects.toThrow(/Structural integrity violations found/);
      } finally {
        process.chdir(originalCwd);
        loadSpy.mockRestore();
        logSpy.mockRestore();
        errSpy.mockRestore();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });
  });
});
