import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRegistry, registryContext } from '../../src/core/registry.js';
import { scanFromConfig } from '../../src/bootstrap/scanner.js';
import { registerSharedFromScan } from '../../src/bootstrap/register-from-scan.js';
import { getRuntimeSeverity } from '../../src/core/severity-table.js';
import { loadKerithConfig } from '../../src/config/kerith-config.js';
import { runValidations } from '../../src/bootstrap/steps/step-07-validations.js';
import { runAliasActivation } from '../../src/bootstrap/steps/step-05-aliases.js';
import { runDynamicImports } from '../../src/bootstrap/steps/step-06-imports.js';
import { createAliasMatcher } from '../../src/aliases/matcher.js';
import { runQualityRules } from '../../src/cli/lib/rules-engine.js';
import * as pinoModule from '../../src/core/pino-instance.js';
import { DEFAULT_QUALITY_RULES } from '../../src/config/rules.types.js';
import { detectViolations, detectIndexHygieneViolations } from '../../src/cli/lib/violations.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const moduleUrl = pathToFileURL(path.resolve(__dirname, '../../src/index.ts')).href;

describe('Fase 1 — Module declaration & R010 / R049 / R051-R054', () => {
  const tmpDirs: string[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    for (const d of tmpDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  function makeTmpDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-fase1-mod-'));
    tmpDirs.push(dir);
    return dir;
  }

  async function runModuleIndex(folderName: string, body: string, registry = createRegistry()): Promise<void> {
    const root = makeTmpDir();
    const modDir = path.join(root, folderName);
    fs.mkdirSync(modDir, { recursive: true });
    const indexPath = path.join(modDir, 'index.ts');
    fs.writeFileSync(indexPath, `import { Module } from '${moduleUrl}';\n${body}\n`);

    await registryContext.run(registry, async () => {
      await import(`${pathToFileURL(indexPath).href}?t=${Date.now()}-${Math.random()}`);
    });
  }

  it('R049: warns on unknown options in Module() instead of silently ignoring them', async () => {
    const warnSpy = vi.fn();
    vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({ warn: warnSpy } as any);
    await runModuleIndex('users', "Module('users', { unknownFlag: true });");

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toMatchObject({ module: 'module' });
    expect(warnSpy.mock.calls[0][1]).toContain('[UNKNOWN_MODULE_OPTION]');
    expect(warnSpy.mock.calls[0][1]).toContain('unknownFlag');
  });

  it('collects all runtime validation errors before aborting bootstrap', async () => {
    const root = makeTmpDir();
    const moduleDir = path.join(root, 'orders');
    fs.mkdirSync(moduleDir, { recursive: true });
    const registry = createRegistry();
    registry.registerModule(
      'orders',
      { imports: ['missing-users', 'missing-billing'] },
      moduleDir,
      path.join(moduleDir, 'index.ts'),
      'id_orders',
    );

    const ctx = {
      cwd: root,
      config: { strict: false, origin: 'src', resolvedAliases: new Map() },
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      allModules: registry.getAllModules(),
      allProjectFiles: [],
    } as any;
    const error = await runValidations(ctx).catch((err: unknown) => err);
    expect(error).toMatchObject({
      code: 'MISSING_IMPORT',
      message: expect.stringContaining('Found 2 validation errors.'),
      details: expect.stringContaining('missing-users'),
    });
    expect(error).toMatchObject({
      details: expect.stringContaining('missing-billing'),
    });
  });

  it('R051 & AIE-074: throws DUPLICATE_MODULE_IMPORT when imports[] has duplicate entries', async () => {
    await expect(
      runModuleIndex('users', "Module('users', { imports: ['auth', 'auth'] });"),
    ).rejects.toMatchObject({ code: 'DUPLICATE_MODULE_IMPORT' });
  });

  it('R052 & AIE-138: throws DUPLICATE_MODULE_EXPORT when exports[] has duplicate entries', async () => {
    await expect(
      runModuleIndex('users', "Module('users', { exports: ['UserService', 'UserService'] });"),
    ).rejects.toMatchObject({ code: 'DUPLICATE_MODULE_EXPORT' });
  });

  it('R053: throws DUPLICATE_MODULE_SHARED when shared[] has duplicate entries', async () => {
    await expect(
      runModuleIndex('users', "Module('users', { shared: ['@shared', '@shared'] });"),
    ).rejects.toMatchObject({ code: 'DUPLICATE_MODULE_SHARED' });
  });

  it('R054 & AIE-069: throws SELF_IMPORT when a module declares itself in imports[] (bare or alias)', async () => {
    await expect(
      runModuleIndex('users', "Module('users', { imports: ['users'] });"),
    ).rejects.toMatchObject({ code: 'SELF_IMPORT' });

    await expect(
      runModuleIndex('users', "Module('users', { imports: ['@modules/users'] });"),
    ).rejects.toMatchObject({ code: 'SELF_IMPORT' });
  });

  it('R137: rejects module aliases and domain-module aliases in imports[]', async () => {
    for (const invalidImport of ['@modules/payments', '@billing/payments', '@unknown/module']) {
      await expect(
        runModuleIndex('users', `Module('users', { imports: ['${invalidImport}'] });`),
      ).rejects.toMatchObject({ code: 'INVALID_MODULE_IMPORT' });
    }

    await expect(
      runModuleIndex('users', "Module('users', { imports: ['payments'] });"),
    ).resolves.toBeUndefined();
  });

  it('R137: accepts a domain facade but rejects facade subpaths', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'billing');
    const usersDir = path.join(root, 'modules', 'users');
    fs.mkdirSync(billingDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    const usersIndex = path.join(usersDir, 'index.ts');
    fs.writeFileSync(
      usersIndex,
      `import { Module } from '${moduleUrl}';\nModule('users', { imports: ['@billing'] });\n`,
    );

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });
    registry.registerAlias('@billing', billingDir);

    await registryContext.run(registry, async () => {
      await expect(import(`${pathToFileURL(usersIndex).href}?t=${Date.now()}-${Math.random()}`)).resolves.toBeDefined();
    });

    fs.writeFileSync(
      usersIndex,
      `import { Module } from '${moduleUrl}';\nModule('users', { imports: ['@billing/payments'] });\n`,
    );
    const subpathRegistry = createRegistry();
    subpathRegistry.registerDomain({ name: 'billing', path: billingDir });
    await registryContext.run(subpathRegistry, async () => {
      await expect(import(`${pathToFileURL(usersIndex).href}?t=${Date.now()}-${Math.random()}`))
        .rejects.toMatchObject({ code: 'INVALID_MODULE_IMPORT' });
    });
  });

  it('R010: throws SUBMODULE_OUTSIDE_FOLDER at runtime when Module() is nested inside another Module()', async () => {
    const root = makeTmpDir();
    const parentMod = path.join(root, 'users');
    const nestedMod = path.join(parentMod, 'billing');
    fs.mkdirSync(nestedMod, { recursive: true });

    const parentIdx = path.join(parentMod, 'index.ts');
    const nestedIdx = path.join(nestedMod, 'index.ts');
    fs.writeFileSync(parentIdx, `import { Module } from '${moduleUrl}';\nModule('users');\n`);
    fs.writeFileSync(nestedIdx, `import { Module } from '${moduleUrl}';\nModule('billing');\n`);

    const registry = createRegistry();
    await registryContext.run(registry, async () => {
      await import(`${pathToFileURL(parentIdx).href}?t=${Date.now()}`);
      await expect(
        import(`${pathToFileURL(nestedIdx).href}?t=${Date.now()}`),
      ).rejects.toMatchObject({ code: 'SUBMODULE_OUTSIDE_FOLDER' });
    });
  });

  it('R010: scanFromConfig throws SUBMODULE_OUTSIDE_FOLDER when a Module() is inside another Module() folder', async () => {
    const root = makeTmpDir();
    const parentMod = path.join(root, 'src', 'modules', 'users');
    const nestedMod = path.join(parentMod, 'billing');
    fs.mkdirSync(nestedMod, { recursive: true });

    fs.writeFileSync(
      path.join(parentMod, 'index.ts'),
      "import { Module } from '@kerith/core';\nModule('users');\n",
    );
    fs.writeFileSync(
      path.join(nestedMod, 'index.ts'),
      "import { Module } from '@kerith/core';\nModule('billing');\n",
    );

    await expect(
      scanFromConfig(
        { origin: './src/modules', modules: 'src/modules/*' } as any,
        root,
      ),
    ).rejects.toMatchObject({ code: 'SUBMODULE_OUTSIDE_FOLDER' });
  });

  it('has severity table entries for all Fase 1 module rules', () => {
    expect(getRuntimeSeverity('SUBMODULE_OUTSIDE_FOLDER', false)).toBe('error');
    expect(getRuntimeSeverity('UNKNOWN_MODULE_OPTION', false)).toBe('warn');
    expect(getRuntimeSeverity('DUPLICATE_MODULE_IMPORT', false)).toBe('error');
    expect(getRuntimeSeverity('DUPLICATE_MODULE_EXPORT', false)).toBe('error');
    expect(getRuntimeSeverity('DUPLICATE_MODULE_SHARED', false)).toBe('error');
    expect(getRuntimeSeverity('SELF_IMPORT', false)).toBe('error');
    expect(getRuntimeSeverity('INVALID_MODULE_IMPORT', false)).toBe('error');
    expect(getRuntimeSeverity('INVALID_MODULE_IMPORT', true)).toBe('error');
    expect(getRuntimeSeverity('RESERVED_NAME', false)).toBe('error');
    expect(getRuntimeSeverity('MODULE_SHARED_FOLDER', false)).toBe('warn');
    expect(getRuntimeSeverity('MODULE_SHARED_FOLDER', true)).toBe('error');
    expect(getRuntimeSeverity('INVALID_MODULE_NAME', false)).toBe('error');
    expect(getRuntimeSeverity('DUPLICATE_ALIAS', false)).toBe('error');
  });

  it('R080 & R088: throws RESERVED_NAME for reserved module names and reserved aliases', async () => {
    for (const reserved of ['shared', '_shared', 'modules', 'submodules', '.kerith-tmp']) {
      await expect(
        runModuleIndex(reserved, `Module('${reserved}');`),
      ).rejects.toMatchObject({ code: 'RESERVED_NAME' });
    }
  });

  it('R081: warns when a module has its own _shared folder', async () => {
    const warnSpy = vi.fn();
    vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({ warn: warnSpy } as any);
    const root = makeTmpDir();
    const modDir = path.join(root, 'users');
    fs.mkdirSync(path.join(modDir, '_shared'), { recursive: true });
    const indexPath = path.join(modDir, 'index.ts');
    fs.writeFileSync(indexPath, `import { Module } from '${moduleUrl}';\nModule('users');\n`);

    const registry = createRegistry();
    await registryContext.run(registry, async () => {
      await import(`${pathToFileURL(indexPath).href}?t=${Date.now()}`);
    });

    expect(warnSpy).toHaveBeenCalledWith(expect.objectContaining({ module: 'module' }), expect.stringContaining('[MODULE_SHARED_FOLDER]'));
  });

  it('R085: throws INVALID_MODULE_NAME when Module() name does not match /^[a-z0-9-]+$/', async () => {
    await expect(
      runModuleIndex('UsersModule', "Module('UsersModule');"),
    ).rejects.toMatchObject({ code: 'INVALID_MODULE_NAME' });

    await expect(
      runModuleIndex('user_profile', "Module('user_profile');"),
    ).rejects.toMatchObject({ code: 'INVALID_MODULE_NAME' });
  });

  it('R087: throws RESERVED_NAME when module name matches an existing domain name', async () => {
    const root = makeTmpDir();
    const domainDir = path.join(root, 'billing');
    const modDir = path.join(root, 'modules', 'billing');
    fs.mkdirSync(domainDir, { recursive: true });
    fs.mkdirSync(modDir, { recursive: true });
    const modIndex = path.join(modDir, 'index.ts');
    fs.writeFileSync(modIndex, `import { Module } from '${moduleUrl}';\nModule('billing');\n`);

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: domainDir });

    await registryContext.run(registry, async () => {
      await expect(
        import(`${pathToFileURL(modIndex).href}?t=${Date.now()}`),
      ).rejects.toMatchObject({ code: 'RESERVED_NAME' });
    });
  });

  it('R201 & AIE-028: loadKerithConfig throws DUPLICATE_ALIAS when kerith.config repeats an alias key', async () => {
    const root = makeTmpDir();
    fs.writeFileSync(
      path.join(root, 'kerith.config.js'),
      "export default {\n  aliases: {\n    '@utils': './src/a',\n    '@utils': './src/b',\n  },\n};\n",
    );

    await expect(loadKerithConfig(root)).rejects.toMatchObject({
      code: 'DUPLICATE_ALIAS',
    });
  });

  it('AIE-066: throws DOMAIN_IN_IMPORTS when Module() declares a bare domain name in imports[]', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'billing');
    const usersDir = path.join(root, 'modules', 'users');
    fs.mkdirSync(billingDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    const usersIndex = path.join(usersDir, 'index.ts');
    fs.writeFileSync(
      usersIndex,
      `import { Module } from '${moduleUrl}';\nModule('users', { imports: ['billing'] });\n`,
    );

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });
    registry.registerAlias('@billing', billingDir);

    await registryContext.run(registry, async () => {
      await expect(
        import(`${pathToFileURL(usersIndex).href}?t=${Date.now()}`),
      ).rejects.toMatchObject({ code: 'DOMAIN_IN_IMPORTS' });
    });
  });

  it('AIE-066: accepts @<domain> facade in imports[] in strict mode without MISSING_IMPORT', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(root, 'src', 'billing', 'orders');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    const usersFile = path.join(usersDir, 'service.ts');
    fs.writeFileSync(usersFile, "import { OrderService } from '@billing';\nexport class UsersService {}\n");

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir, exports: ['OrderService'], registeredAt: new Date().toISOString() });
    registry.registerAlias('@billing', billingDir);
    registry.registerModule('orders', { exports: ['OrderService'] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders', 'billing');
    registry.registerModule('users', { imports: ['@billing'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');

    const ctx: any = {
      cwd: root,
      config: { strict: true, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [usersFile],
    };

    await expect(runValidations(ctx)).resolves.toBeUndefined();
  });

  it('R124: warns but does not fail or create a dependency for the own domain facade', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const sourceFile = path.join(ordersDir, 'orders.service.ts');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.writeFileSync(sourceFile, "import '@billing';\n");

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });
    registry.registerAlias('@billing', billingDir);
    registry.registerModule(
      'orders',
      { imports: [] },
      ordersDir,
      path.join(ordersDir, 'index.ts'),
      'id_orders',
      'billing',
    );

    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const ctx: any = {
      cwd: root,
      config: { strict: true, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log,
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [sourceFile],
    };

    await expect(runValidations(ctx)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0][0]).toContain('own domain facade "@billing"');
    expect(registry.getDependencyGraph().get('billing/orders')).toEqual([]);
    expect(registry.findCircularDependencies()).toEqual([]);
  });

  it('R124: warns when imports[] declares the module own-domain facade without using it', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    fs.mkdirSync(ordersDir, { recursive: true });

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });
    registry.registerModule(
      'orders',
      { imports: ['@billing'] },
      ordersDir,
      path.join(ordersDir, 'index.ts'),
      'id_orders',
      'billing',
    );

    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const ctx: any = {
      cwd: root,
      config: { strict: true, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log,
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [],
    };

    await expect(runValidations(ctx)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0][0]).toContain('own domain facade "@billing"');
    expect(registry.getDependencyGraph().get('billing/orders')).toEqual([]);
  });

  it('R123: rejects relative paths, file paths, subpaths, and symbol expressions in imports[]', async () => {
    for (const invalidImport of ['./foo', '../bar', 'users/service', 'service.ts', '{ UserService }', 'users:service']) {
      await expect(
        runModuleIndex('users', `Module('users', { imports: ['${invalidImport}'] });`),
      ).rejects.toMatchObject({ code: 'INVALID_MODULE_IMPORT' });
    }
  });

  it('R124: domain module resolves flat modules and other-domain facades in strict mode and dependency graph', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const authDir = path.join(root, 'src', 'auth');
    const ordersDir = path.join(billingDir, 'orders');
    const loggerDir = path.join(root, 'src', 'modules', 'logger');
    const sourceFile = path.join(ordersDir, 'orders.service.ts');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(authDir, { recursive: true });
    fs.mkdirSync(loggerDir, { recursive: true });
    fs.writeFileSync(
      sourceFile,
      "import { LoggerService } from '@modules/logger';\nimport { AuthService } from '@auth';\nexport class OrdersService {}\n",
    );

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir, registeredAt: new Date().toISOString() });
    registry.registerDomain({ name: 'auth', path: authDir, exports: ['AuthService'], registeredAt: new Date().toISOString() });
    registry.registerAlias('@billing', billingDir);
    registry.registerAlias('@auth', authDir);
    registry.registerAlias('@modules', path.join(root, 'src', 'modules'));
    registry.registerModule('auth-core', { exports: ['AuthService'] }, path.join(authDir, 'core'), path.join(authDir, 'core', 'index.ts'), 'id_auth_core', 'auth');
    registry.registerModule('logger', { exports: ['LoggerService'] }, loggerDir, path.join(loggerDir, 'index.ts'), 'id_logger');
    registry.registerModule(
      'orders',
      { imports: ['logger', '@auth'] },
      ordersDir,
      path.join(ordersDir, 'index.ts'),
      'id_orders',
      'billing',
    );

    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const ctx: any = {
      cwd: root,
      config: { strict: true, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log,
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [sourceFile],
    };

    await expect(runValidations(ctx)).resolves.toBeUndefined();
    expect(registry.hasModule('logger', 'billing')).toBe(true);
    expect(registry.getDependencyGraph().get('billing/orders')).toEqual(['logger', '@auth']);
    expect(registry.findCircularDependencies()).toEqual([]);
  });

  it('R140 & R164: throws UNDECLARED_IMPORT in normal mode when a module uses another module without declaring it', async () => {
    const root = makeTmpDir();
    const usersDir = path.join(root, 'src', 'modules', 'users');
    const authDir = path.join(root, 'src', 'modules', 'auth');
    const sourceFile = path.join(usersDir, 'users.service.ts');
    fs.mkdirSync(usersDir, { recursive: true });
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(sourceFile, "import { AuthService } from '@modules/auth';\nexport class UsersService {}\n");

    const registry = createRegistry();
    registry.registerAlias('@modules', path.join(root, 'src', 'modules'));
    registry.registerModule('auth', { exports: ['AuthService'] }, authDir, path.join(authDir, 'index.ts'), 'id_auth');
    registry.registerModule('users', { imports: [] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');

    const ctx: any = {
      cwd: root,
      config: { strict: false, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [sourceFile],
    };

    await expect(runValidations(ctx)).rejects.toMatchObject({ code: 'UNDECLARED_IMPORT' });
  });

  it('R144: warns with UNUSED_IMPORT in normal mode when a declared import is not used', async () => {
    const root = makeTmpDir();
    const usersDir = path.join(root, 'src', 'modules', 'users');
    const authDir = path.join(root, 'src', 'modules', 'auth');
    fs.mkdirSync(usersDir, { recursive: true });
    fs.mkdirSync(authDir, { recursive: true });

    const registry = createRegistry();
    registry.registerModule('auth', {}, authDir, path.join(authDir, 'index.ts'), 'id_auth');
    registry.registerModule('users', { imports: ['auth'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');

    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const ctx: any = {
      cwd: root,
      config: { strict: false, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log,
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [],
    };

    await expect(runValidations(ctx)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('declares import "auth" but never uses it'),
      expect.objectContaining({ code: 'UNUSED_IMPORT' }),
    );
  });

  it('R146: counts module index.ts when deciding whether a declared import is used', async () => {
    const root = makeTmpDir();
    const usersDir = path.join(root, 'src', 'modules', 'users');
    const authDir = path.join(root, 'src', 'modules', 'auth');
    const usersIndex = path.join(usersDir, 'index.ts');
    fs.mkdirSync(usersDir, { recursive: true });
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(usersIndex, "import { AuthService } from '@modules/auth';\nexport const ref = AuthService;\n");

    const registry = createRegistry();
    registry.registerAlias('@modules', path.join(root, 'src', 'modules'));
    registry.registerModule('auth', { exports: ['AuthService'] }, authDir, path.join(authDir, 'index.ts'), 'id_auth');
    registry.registerModule('users', { imports: ['auth'] }, usersDir, usersIndex, 'id_users');

    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const ctx: any = {
      cwd: root,
      config: { strict: true, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log,
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [usersIndex],
    };

    await expect(runValidations(ctx)).resolves.toBeUndefined();
  });

  it('R186: throws CIRCULAR_DEPENDENCY in normal mode when two modules have a cycle', async () => {
    const root = makeTmpDir();
    const aDir = path.join(root, 'src', 'modules', 'alpha');
    const bDir = path.join(root, 'src', 'modules', 'beta');
    fs.mkdirSync(aDir, { recursive: true });
    fs.mkdirSync(bDir, { recursive: true });

    const registry = createRegistry();
    registry.registerModule('alpha', { imports: ['beta'] }, aDir, path.join(aDir, 'index.ts'), 'id_a');
    registry.registerModule('beta', { imports: ['alpha'] }, bDir, path.join(bDir, 'index.ts'), 'id_b');

    const ctx: any = {
      cwd: root,
      config: { strict: false, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [],
    };

    await expect(runValidations(ctx)).rejects.toMatchObject({ code: 'CIRCULAR_DEPENDENCY' });
  });

  it('R451: detects domain facade cycles in both runtime (normal/strict) and check rules engine', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const shippingDir = path.join(root, 'src', 'shipping');
    const ordersDir = path.join(billingDir, 'orders');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });
    registry.registerDomain({ name: 'shipping', path: shippingDir });
    registry.registerModule('orders', { imports: ['@shipping'] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders', 'billing');
    registry.registerModule('dispatch', { imports: ['@billing'] }, dispatchDir, path.join(dispatchDir, 'index.ts'), 'id_dispatch', 'shipping');

    const ctx: any = {
      cwd: root,
      config: { strict: false, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [],
    };

    await expect(runValidations(ctx)).rejects.toMatchObject({ code: 'CIRCULAR_DEPENDENCY' });

    const qualityViolations = runQualityRules(
      {
        domains: [
          { name: 'billing', dirPath: billingDir, indexPath: path.join(billingDir, 'index.ts'), declaredExports: [] },
          { name: 'shipping', dirPath: shippingDir, indexPath: path.join(shippingDir, 'index.ts'), declaredExports: [] },
        ],
        modules: [
          { name: 'orders', domain: 'billing', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredImports: ['@shipping'], declaredExports: [], actualImports: [], internalIdentifiers: [] },
          { name: 'dispatch', domain: 'shipping', dirPath: dispatchDir, indexPath: path.join(dispatchDir, 'index.ts'), declaredImports: ['@billing'], declaredExports: [], actualImports: [], internalIdentifiers: [] },
        ],
        submodules: [],
      } as any,
      DEFAULT_QUALITY_RULES,
    );
    expect(qualityViolations.some((v) => v.type === 'circular-dependency' && v.severity === 'error')).toBe(true);
  });

  it('R225 & R229: allows submodule relative imports to parent files (excluding parent index) and rejects escaping via import or require', async () => {
    const root = makeTmpDir();
    const usersDir = path.join(root, 'src', 'modules', 'users');
    const subDir = path.join(usersDir, 'submodules', 'profile');
    const otherDir = path.join(root, 'src', 'modules', 'auth');
    const parentHelper = path.join(usersDir, 'users.helper.ts');
    const subValidFile = path.join(subDir, 'profile.service.ts');
    const subIndexEscape = path.join(subDir, 'profile.bad-index.ts');
    const subRequireEscape = path.join(subDir, 'profile.bad-require.ts');

    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(otherDir, { recursive: true });
    fs.writeFileSync(parentHelper, 'export const helper = 1;\n');
    fs.writeFileSync(subValidFile, "import { helper } from '../../users.helper.js';\nexport const x = helper;\n");
    fs.writeFileSync(subIndexEscape, "import '../../index.js';\n");
    fs.writeFileSync(subRequireEscape, "const auth = require('../../../auth/service.js');\n");

    const buildCtx = (files: string[]) => {
      const registry = createRegistry();
      registry.registerModule('users', {}, usersDir, path.join(usersDir, 'index.ts'), 'id_users');
      registry.registerModule('auth', {}, otherDir, path.join(otherDir, 'index.ts'), 'id_auth');
      registry.registerSubModule({ name: 'profile', path: subDir, parentModule: 'users' });
      return {
        cwd: root,
        config: { strict: false, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        allModules: registry.getAllModules(),
        allProjectFiles: files,
      } as any;
    };

    await expect(runValidations(buildCtx([parentHelper, subValidFile]))).resolves.toBeUndefined();
    await expect(runValidations(buildCtx([subIndexEscape]))).rejects.toMatchObject({ code: 'RELATIVE_BOUNDARY_VIOLATION' });
    await expect(runValidations(buildCtx([subRequireEscape]))).rejects.toMatchObject({ code: 'RELATIVE_BOUNDARY_VIOLATION' });
  });

  it('R252 & R388: rejects config alias targeting another domain in non-strict runtime and check', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const shippingDir = path.join(root, 'src', 'shipping');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    const dispatchFile = path.join(dispatchDir, 'dispatch.service.ts');

    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    fs.writeFileSync(dispatchFile, "import { OrderService } from '@billing-secret';\nexport class DispatchService {}\n");

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });
    registry.registerDomain({ name: 'shipping', path: shippingDir });
    registry.registerAlias('@billing-secret', ordersDir);
    registry.registerModule('orders', {}, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders', 'billing');
    registry.registerModule('dispatch', {}, dispatchDir, path.join(dispatchDir, 'index.ts'), 'id_dispatch', 'shipping');

    const ctx: any = {
      cwd: root,
      config: {
        strict: false,
        origin: 'src',
        resolvedAliases: new Map([['@billing-secret', ordersDir]]),
        resolvedRules: {},
      },
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [dispatchFile],
    };

    await expect(runValidations(ctx)).rejects.toMatchObject({ code: 'DOMAIN_BOUNDARY_VIOLATION' });

    const checkViolations = detectViolations(
      {
        domains: [
          { name: 'billing', dirPath: billingDir, indexPath: path.join(billingDir, 'index.ts'), declaredExports: [] },
          { name: 'shipping', dirPath: shippingDir, indexPath: path.join(shippingDir, 'index.ts'), declaredExports: [] },
        ],
        modules: [
          {
            name: 'orders',
            domain: 'billing',
            dirPath: ordersDir,
            indexPath: path.join(ordersDir, 'index.ts'),
            declaredImports: [],
            declaredExports: [],
            actualImports: [],
            internalIdentifiers: [],
          },
          {
            name: 'dispatch',
            domain: 'shipping',
            dirPath: dispatchDir,
            indexPath: path.join(dispatchDir, 'index.ts'),
            declaredImports: [],
            declaredExports: [],
            actualImports: [{ specifier: '@billing-secret', file: dispatchFile, line: 1, symbols: [] }],
            internalIdentifiers: [],
          },
        ],
        submodules: [],
      } as any,
      root,
      { '@billing-secret': './src/billing/orders' },
    );
    expect(checkViolations.some((v) => v.type === 'domain-boundary-violation' && v.severity === 'error')).toBe(true);
  });

  it('R300: throws SHARED_SCOPE_VIOLATION at runtime in normal and strict mode when importing another domain shared', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const shippingDir = path.join(root, 'src', 'shipping');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    const dispatchFile = path.join(dispatchDir, 'dispatch.service.ts');

    fs.mkdirSync(billingDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    fs.writeFileSync(dispatchFile, "import { helper } from '@billing/shared';\nexport const x = helper;\n");

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });
    registry.registerDomain({ name: 'shipping', path: shippingDir });
    registry.registerAlias('@billing', billingDir);
    registry.registerModule('dispatch', {}, dispatchDir, path.join(dispatchDir, 'index.ts'), 'id_dispatch', 'shipping');

    for (const strict of [false, true]) {
      const ctx: any = {
        cwd: root,
        config: { strict, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        allModules: registry.getAllModules(),
        allProjectFiles: [dispatchFile],
      };

      await expect(runValidations(ctx)).rejects.toMatchObject({ code: 'SHARED_SCOPE_VIOLATION' });
    }
  });

  it('R443, R444 & R447: domain facade selects subset of module exports without affecting internal module consumers', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const invoicesDir = path.join(billingDir, 'invoices');
    const shippingDir = path.join(root, 'src', 'shipping');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    const invoicesFile = path.join(invoicesDir, 'invoices.service.ts');
    const dispatchGoodFile = path.join(dispatchDir, 'dispatch.service.ts');
    const dispatchBadFile = path.join(dispatchDir, 'dispatch.bad.ts');

    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(invoicesDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    fs.writeFileSync(invoicesFile, "import { InternalOrderHelper } from '@modules/orders';\nexport const h = InternalOrderHelper;\n");
    fs.writeFileSync(dispatchGoodFile, "import { OrderService } from '@billing';\nexport const s = OrderService;\n");
    fs.writeFileSync(dispatchBadFile, "import { InternalOrderHelper } from '@billing';\nexport const s = InternalOrderHelper;\n");

    const buildCtx = (files: string[]) => {
      const registry = createRegistry();
      registry.registerDomain({ name: 'billing', path: billingDir, exports: ['OrderService'] });
      registry.registerDomain({ name: 'shipping', path: shippingDir });
      registry.registerAlias('@billing', billingDir);
      registry.registerAlias('@modules', path.join(root, 'src', 'modules'));
      registry.registerModule('orders', { exports: ['OrderService', 'InternalOrderHelper'] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders', 'billing');
      registry.registerModule('invoices', { imports: ['orders'] }, invoicesDir, path.join(invoicesDir, 'index.ts'), 'id_invoices', 'billing');
      registry.registerModule('dispatch', { imports: ['@billing'] }, dispatchDir, path.join(dispatchDir, 'index.ts'), 'id_dispatch', 'shipping');
      return {
        cwd: root,
        config: { strict: false, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        allModules: registry.getAllModules(),
        allProjectFiles: files,
      } as any;
    };

    // R443 & R447: OrderService via @billing and InternalOrderHelper via sibling module both pass
    await expect(runValidations(buildCtx([invoicesFile, dispatchGoodFile]))).resolves.toBeUndefined();
    // R444: InternalOrderHelper is in orders.exports[] but NOT in billing facade exports[]
    await expect(runValidations(buildCtx([dispatchBadFile]))).rejects.toMatchObject({ code: 'UNDECLARED_IMPORT' });
  });

  it('R445, R446 & R449: throws FACADE_EXPORT_MISMATCH in runtime (normal/strict) and check when facade symbol is missing, renamed, or from another domain/flat module', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const shippingDir = path.join(root, 'src', 'shipping');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    const flatLoggerDir = path.join(root, 'src', 'modules', 'logger');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    fs.mkdirSync(flatLoggerDir, { recursive: true });

    for (const badExport of ['MissingSymbol', 'DispatchService', 'LoggerService']) {
      for (const strict of [false, true]) {
        const registry = createRegistry();
        registry.registerDomain({ name: 'billing', path: billingDir, exports: [badExport] });
        registry.registerDomain({ name: 'shipping', path: shippingDir });
        registry.registerModule('orders', { exports: ['OrderService'] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders', 'billing');
        registry.registerModule('dispatch', { exports: ['DispatchService'] }, dispatchDir, path.join(dispatchDir, 'index.ts'), 'id_dispatch', 'shipping');
        registry.registerModule('logger', { exports: ['LoggerService'] }, flatLoggerDir, path.join(flatLoggerDir, 'index.ts'), 'id_logger');

        const ctx: any = {
          cwd: root,
          config: { strict, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
          registry,
          log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
          scanResult: { domains: [], modules: [], submodules: [], shared: [] },
          allModules: registry.getAllModules(),
          allProjectFiles: [],
        };

        await expect(runValidations(ctx)).rejects.toMatchObject({ code: 'FACADE_EXPORT_MISMATCH' });
      }

      const checkViolations = detectViolations(
        {
          domains: [
            { name: 'billing', dirPath: billingDir, indexPath: path.join(billingDir, 'index.ts'), declaredExports: [badExport] },
            { name: 'shipping', dirPath: shippingDir, indexPath: path.join(shippingDir, 'index.ts'), declaredExports: [] },
          ],
          modules: [
            { name: 'orders', domain: 'billing', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredImports: [], declaredExports: ['OrderService'], actualImports: [], internalIdentifiers: [] },
            { name: 'dispatch', domain: 'shipping', dirPath: dispatchDir, indexPath: path.join(dispatchDir, 'index.ts'), declaredImports: [], declaredExports: ['DispatchService'], actualImports: [], internalIdentifiers: [] },
            { name: 'logger', dirPath: flatLoggerDir, indexPath: path.join(flatLoggerDir, 'index.ts'), declaredImports: [], declaredExports: ['LoggerService'], actualImports: [], internalIdentifiers: [] },
          ],
          submodules: [],
        } as any,
        root,
      );
      expect(checkViolations.some((v) => v.type === 'facade-export-mismatch' && v.severity === 'error')).toBe(true);
    }
  });

  it('R246: does not register @<domain>/<module> as a module alias, only @<domain> facade and @modules/<module>', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const ordersIndex = path.join(ordersDir, 'index.ts');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.writeFileSync(ordersIndex, '');

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });

    await runAliasActivation({
      cwd: root,
      config: { origin: 'src', resolvedAliases: new Map(), resolvedRules: {} } as any,
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      resolvedModules: [
        { name: 'orders', domain: 'billing', dirPath: ordersDir, indexPath: ordersIndex, relativePath: 'billing/orders' },
      ],
    } as any);

    expect(registry.resolveAlias('@billing')).toBe(billingDir);
    expect(registry.resolveAlias('@modules/orders')).toBe(ordersIndex);
    expect(registry.resolveAlias('@billing/orders')).toBeUndefined();
    expect(registry.resolveAlias('@billing/orders/*')).toBeUndefined();
    expect(registry.resolveAlias('@billing/*')).toBeUndefined();
  });

  it('R260 & R261: domain module resolves @modules/<name> in own domain first, then flat modules (and rejects undeclared flat import in check)', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const billingLoggerDir = path.join(billingDir, 'logger');
    const flatLoggerDir = path.join(root, 'src', 'modules', 'logger');
    const ordersFile = path.join(ordersDir, 'orders.service.ts');

    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(billingLoggerDir, { recursive: true });
    fs.mkdirSync(flatLoggerDir, { recursive: true });
    fs.writeFileSync(ordersFile, "import { BillingLogger } from '@modules/logger';\nexport const l = BillingLogger;\n");

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });
    registry.registerAlias('@modules', path.join(root, 'src', 'modules'));
    registry.registerModule('logger', { exports: ['BillingLogger'] }, billingLoggerDir, path.join(billingLoggerDir, 'index.ts'), 'id_blog', 'billing');
    registry.registerModule('logger', { exports: ['FlatLogger'] }, flatLoggerDir, path.join(flatLoggerDir, 'index.ts'), 'id_flog');
    registry.registerModule('orders', { imports: ['logger'] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders', 'billing');

    const ctx: any = {
      cwd: root,
      config: { strict: false, origin: 'src', resolvedAliases: new Map(), resolvedRules: {} },
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: registry.getAllModules(),
      allProjectFiles: [ordersFile],
    };

    // Own-domain logger wins over flat logger (BillingLogger is in billing/logger, not flat logger)
    await expect(runValidations(ctx)).resolves.toBeUndefined();

    // And in check, importing a flat module without declaring it in imports[] triggers UNDECLARED_IMPORT
    const flatOnlyViolations = detectViolations(
      {
        domains: [{ name: 'billing', dirPath: billingDir, indexPath: path.join(billingDir, 'index.ts'), declaredExports: [] }],
        modules: [
          {
            name: 'orders',
            domain: 'billing',
            dirPath: ordersDir,
            indexPath: path.join(ordersDir, 'index.ts'),
            declaredImports: [],
            declaredExports: [],
            actualImports: [{ specifier: '@modules/logger', file: ordersFile, line: 1, symbols: [] }],
            internalIdentifiers: [],
          },
          {
            name: 'logger',
            dirPath: flatLoggerDir,
            indexPath: path.join(flatLoggerDir, 'index.ts'),
            declaredImports: [],
            declaredExports: ['FlatLogger'],
            actualImports: [],
            internalIdentifiers: [],
          },
        ],
        submodules: [],
      } as any,
      root,
    );
    expect(flatOnlyViolations.some((v) => v.type === 'undeclared-import' && v.severity === 'error')).toBe(true);
  });

  it('DOM-006: resolves @<domain> alias to the domain index file across valid extensions (.ts, .js, .mts, .mjs)', async () => {
    for (const ext of ['ts', 'js', 'mts', 'mjs'] as const) {
      const root = makeTmpDir();
      const billingDir = path.join(root, 'src', 'billing');
      const billingIndex = path.join(billingDir, `index.${ext}`);
      fs.mkdirSync(billingDir, { recursive: true });
      fs.writeFileSync(billingIndex, '');

      const registry = createRegistry();
      registry.registerDomain({ name: 'billing', path: billingDir });

      await runAliasActivation({
        cwd: root,
        config: { origin: 'src', resolvedAliases: new Map(), resolvedRules: {} } as any,
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        resolvedModules: [],
      } as any);

      expect(registry.resolveAlias('@billing')).toBe(billingIndex);
    }
  });

  it('DOM-027 & DOM-028: validates domain name format (/^[a-z0-9-]+$/) and reserved names (RESERVED_NAME)', async () => {
    const runDomainIndex = async (folderName: string, body: string) => {
      const root = makeTmpDir();
      const domDir = path.join(root, folderName);
      fs.mkdirSync(domDir, { recursive: true });
      const indexPath = path.join(domDir, 'index.ts');
      fs.writeFileSync(indexPath, `import { Domain } from '${moduleUrl}';\n${body}\n`);
      const registry = createRegistry();
      await registryContext.run(registry, async () => {
        await import(`${pathToFileURL(indexPath).href}?t=${Date.now()}-${Math.random()}`);
      });
    };

    for (const invalid of ['BillingDomain', 'user_billing']) {
      await expect(runDomainIndex(invalid, `Domain('${invalid}');`)).rejects.toMatchObject({
        code: 'INVALID_DOMAIN_DECLARATION',
      });
    }

    for (const reserved of ['shared', '_shared', 'modules', 'submodules', '.kerith-tmp']) {
      await expect(runDomainIndex(reserved, `Domain('${reserved}');`)).rejects.toMatchObject({
        code: 'RESERVED_NAME',
      });
    }
  });

  it('DOM-029: throws CONFLICTING_ALIAS_NAME when a domain name matches a configured alias', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'app', 'billing');
    fs.mkdirSync(billingDir, { recursive: true });

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });

    await expect(
      runAliasActivation({
        cwd: root,
        config: {
          origin: 'app',
          resolvedAliases: new Map([['@billing', path.join(root, 'app', 'other')]]),
          resolvedRules: {},
        } as any,
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        resolvedModules: [],
      } as any),
    ).rejects.toMatchObject({ code: 'CONFLICTING_ALIAS_NAME' });

    const ctx: any = {
      cwd: root,
      config: {
        strict: false,
        origin: 'app',
        resolvedAliases: new Map([['@billing', path.join(root, 'app', 'other')]]),
        resolvedRules: {},
      },
      registry,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      allModules: [],
      allProjectFiles: [],
    };
    await expect(runValidations(ctx)).rejects.toMatchObject({ code: 'CONFLICTING_ALIAS_NAME' });
  });

  it('DOM-034: throws DOMAIN_NESTED when a domain is nested inside another domain folder (runtime & scanner)', async () => {
    const root = makeTmpDir();
    const outerDir = path.join(root, 'src', 'billing');
    const innerDir = path.join(outerDir, 'nested');
    fs.mkdirSync(innerDir, { recursive: true });
    const outerIdx = path.join(outerDir, 'index.ts');
    const innerIdx = path.join(innerDir, 'index.ts');
    fs.writeFileSync(outerIdx, `import { Domain } from '${moduleUrl}';\nDomain('billing');\n`);
    fs.writeFileSync(innerIdx, `import { Domain } from '${moduleUrl}';\nDomain('nested');\n`);

    const registry = createRegistry();
    await registryContext.run(registry, async () => {
      await import(`${pathToFileURL(outerIdx).href}?t=${Date.now()}`);
      await expect(import(`${pathToFileURL(innerIdx).href}?t=${Date.now()}`)).rejects.toMatchObject({
        code: 'DOMAIN_NESTED',
      });
    });

    await expect(
      scanFromConfig({ origin: './src' } as any, root),
    ).rejects.toMatchObject({ code: 'DOMAIN_NESTED' });
  });

  it('DOM-036b: resolves @modules/<name> contextually to the importer domain before other domains or flat map', () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const shippingDir = path.join(root, 'src', 'shipping');
    const billingOrdersIdx = path.join(billingDir, 'orders', 'index.ts');
    const shippingOrdersIdx = path.join(shippingDir, 'orders', 'index.ts');
    const flatOrdersIdx = path.join(root, 'src', 'modules', 'orders', 'index.ts');

    const resolve = createAliasMatcher(
      {
        '@modules/orders': shippingOrdersIdx,
      },
      {
        domains: [
          { name: 'billing', path: billingDir },
          { name: 'shipping', path: shippingDir },
        ],
        modules: [
          { name: 'orders', domain: 'billing', indexPath: billingOrdersIdx, dirPath: path.dirname(billingOrdersIdx) },
          { name: 'orders', domain: 'shipping', indexPath: shippingOrdersIdx, dirPath: path.dirname(shippingOrdersIdx) },
          { name: 'orders', indexPath: flatOrdersIdx, dirPath: path.dirname(flatOrdersIdx) },
        ],
      },
    );

    const next = (url: string) => ({ shortCircuit: true, url });
    const fromBilling = resolve(
      '@modules/orders',
      { conditions: ['node'], parentURL: pathToFileURL(path.join(billingDir, 'invoices', 'service.ts')).href },
      next,
    );
    const fromShipping = resolve(
      '@modules/orders',
      { conditions: ['node'], parentURL: pathToFileURL(path.join(shippingDir, 'dispatch', 'service.ts')).href },
      next,
    );
    const fromFlat = resolve(
      '@modules/orders',
      { conditions: ['node'], parentURL: pathToFileURL(path.join(root, 'src', 'modules', 'users', 'service.ts')).href },
      next,
    );

    expect(fromBilling.url).toBe(pathToFileURL(billingOrdersIdx).href);
    expect(fromShipping.url).toBe(pathToFileURL(shippingOrdersIdx).href);
    expect(fromFlat.url).toBe(pathToFileURL(flatOrdersIdx).href);
  });

  it('DOM-043: resolves @<domain>/shared to <domain>/_shared/index.{ts,js,mts,mjs} in runtime', async () => {
    for (const ext of ['ts', 'js', 'mts', 'mjs'] as const) {
      const root = makeTmpDir();
      const billingDir = path.join(root, 'src', 'billing');
      const sharedDir = path.join(billingDir, '_shared');
      const sharedIndex = path.join(sharedDir, `index.${ext}`);
      fs.mkdirSync(sharedDir, { recursive: true });
      fs.writeFileSync(sharedIndex, '');

      const registry = createRegistry();
      registry.registerDomain({ name: 'billing', path: billingDir });
      registry.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: sharedDir, domain: 'billing' });

      await runAliasActivation({
        cwd: root,
        config: { origin: 'src', resolvedAliases: new Map(), resolvedRules: {} } as any,
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        resolvedModules: [],
      } as any);

      expect(registry.resolveAlias('@billing/shared')).toBe(sharedIndex);
    }
  });

  it('DOM-051, DOM-052 & DOM-053: allows declared @<domain> facade in check and blocks direct @modules/<name> across domains', () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const shippingDir = path.join(root, 'src', 'shipping');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    const dispatchFile = path.join(dispatchDir, 'dispatch.service.ts');

    const baseGraph = (actualImports: any[], declaredImports: string[]) => ({
      domains: [
        { name: 'billing', dirPath: billingDir, indexPath: path.join(billingDir, 'index.ts'), declaredExports: ['OrderService'] },
        { name: 'shipping', dirPath: shippingDir, indexPath: path.join(shippingDir, 'index.ts'), declaredExports: [] },
      ],
      modules: [
        { name: 'orders', domain: 'billing', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredImports: [], declaredExports: ['OrderService'], actualImports: [], internalIdentifiers: [] },
        { name: 'dispatch', domain: 'shipping', dirPath: dispatchDir, indexPath: path.join(dispatchDir, 'index.ts'), declaredImports, declaredExports: [], actualImports, internalIdentifiers: [] },
      ],
      submodules: [],
    }) as any;

    const facadeViolations = detectViolations(
      baseGraph([{ specifier: '@billing', file: dispatchFile, line: 1, symbols: [{ name: 'OrderService' }] }], ['@billing']),
      root,
    );
    expect(facadeViolations).toEqual([]);

    const directViolations = detectViolations(
      baseGraph([{ specifier: '@modules/orders', file: dispatchFile, line: 1, symbols: [{ name: 'OrderService' }] }], []),
      root,
    );
    expect(directViolations.some((v) => v.type === 'domain-boundary-violation' && v.severity === 'error')).toBe(true);
  });

  it('DOM-061: throws DOMAIN_MISSING_FACADE at runtime when a registered domain has no index facade file', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    fs.mkdirSync(billingDir, { recursive: true });

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir });

    await expect(
      runDynamicImports({
        cwd: root,
        config: { origin: 'src', strict: false, logLevel: 'silent', rules: { moduleLoadTimeout: 5000 } } as any,
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
      } as any),
    ).rejects.toMatchObject({ code: 'DOMAIN_MISSING_FACADE' });
  });

  it('DOM-066: throws SHARED_CONTAINS_IDENTIFIER when Module(), Domain(), or SubModule() is inside _shared', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const sharedDir = path.join(billingDir, '_shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('billing');\n");
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('sneaky');\n");

    await expect(scanFromConfig({ origin: './src' } as any, root)).rejects.toMatchObject({
      code: 'SHARED_CONTAINS_IDENTIFIER',
    });
  });

  it('DOM-074: throws SHARED_MISSING_INDEX in strict mode and warns without registering alias in non-strict mode', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const sharedDir = path.join(billingDir, '_shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('billing');\n");
    fs.writeFileSync(path.join(sharedDir, 'helper.ts'), 'export const h = 1;\n');

    await expect(scanFromConfig({ origin: './src', strict: true } as any, root)).rejects.toMatchObject({
      code: 'SHARED_MISSING_INDEX',
    });

    const logSpy = vi.fn();
    const scanResult = await scanFromConfig({ origin: './src', strict: false } as any, root, logSpy);
    expect(scanResult.shared).toEqual([]);
    expect(logSpy).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('[SHARED_MISSING_INDEX]'),
      expect.objectContaining({ code: 'SHARED_MISSING_INDEX' }),
    );
  });

  it('DOM-099: check enforces static literal exports[] and undeclared exports on Domain() index', () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    fs.mkdirSync(billingDir, { recursive: true });
    const domainIndexPath = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      domainIndexPath,
      "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['InvoiceService'] });\nexport { InvoiceService, HiddenHelper } from '@modules/invoices';\n",
    );

    const violations = detectIndexHygieneViolations(
      {
        modules: [],
        submodules: [],
        domains: [
          {
            name: 'billing',
            dirPath: billingDir,
            indexPath: domainIndexPath,
            declaredExports: ['InvoiceService'],
          },
        ],
        dependencies: [],
        shared: [],
      } as any,
      root,
    );

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'undeclared-export',
          module: 'billing',
          domain: 'billing',
          message: expect.stringContaining('HiddenHelper'),
        }),
      ]),
    );

    const dynRoot = makeTmpDir();
    const dynBillingDir = path.join(dynRoot, 'src', 'billing');
    fs.mkdirSync(dynBillingDir, { recursive: true });
    const dynIndexPath = path.join(dynBillingDir, 'index.ts');
    fs.writeFileSync(
      dynIndexPath,
      "import { Domain } from '@kerith/core';\nconst list = ['InvoiceService'];\nDomain('billing', { exports: list });\n",
    );

    const dynViolations = detectIndexHygieneViolations(
      {
        modules: [],
        submodules: [],
        domains: [
          {
            name: 'billing',
            dirPath: dynBillingDir,
            indexPath: dynIndexPath,
            declaredExports: [],
          },
        ],
        dependencies: [],
        shared: [],
      } as any,
      dynRoot,
    );

    expect(dynViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'module-non-literal-options',
          module: 'billing',
          domain: 'billing',
        }),
      ]),
    );
  });

  it('DOM-102: rejects domain facade exposing symbol from foreign domain or flat module with FACADE_EXPORT_MISMATCH in runtime and check', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(root, 'src', 'orders');
    const billingModDir = path.join(billingDir, 'invoices');
    const ordersModDir = path.join(ordersDir, 'cart');
    const flatModDir = path.join(root, 'src', 'modules', 'auth');
    fs.mkdirSync(billingModDir, { recursive: true });
    fs.mkdirSync(ordersModDir, { recursive: true });
    fs.mkdirSync(flatModDir, { recursive: true });

    const billingIndex = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      billingIndex,
      "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['CartService', 'AuthService'] });\nexport { CartService } from '../orders/cart/index.js';\nexport { AuthService } from '@modules/auth';\n",
    );
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "export {};\n");
    fs.writeFileSync(path.join(billingModDir, 'index.ts'), "export const InvoiceService = {};\n");
    fs.writeFileSync(path.join(ordersModDir, 'index.ts'), "export const CartService = {};\n");
    fs.writeFileSync(path.join(flatModDir, 'index.ts'), "export const AuthService = {};\n");

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir, exports: ['CartService', 'AuthService'], registeredAt: new Date().toISOString() });
    registry.registerDomain({ name: 'orders', path: ordersDir, exports: [], registeredAt: new Date().toISOString() });
    registry.registerModule('invoices', { imports: [], exports: ['InvoiceService'], shared: [] }, billingModDir, path.join(billingModDir, 'index.ts'), 'id_invoices', 'billing');
    registry.registerModule('cart', { imports: [], exports: ['CartService'], shared: [] }, ordersModDir, path.join(ordersModDir, 'index.ts'), 'id_cart', 'orders');
    registry.registerModule('auth', { imports: [], exports: ['AuthService'], shared: [] }, flatModDir, path.join(flatModDir, 'index.ts'), 'id_auth');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: false, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: registry.getAllModules(),
        allProjectFiles: [],
      } as any),
    ).rejects.toMatchObject({ code: 'FACADE_EXPORT_MISMATCH' });

    const checkViolations = detectViolations(
      {
        modules: [
          { name: 'invoices', domain: 'billing', dirPath: billingModDir, indexPath: path.join(billingModDir, 'index.ts'), declaredImports: [], declaredExports: ['InvoiceService'], actualImports: [] },
          { name: 'cart', domain: 'orders', dirPath: ordersModDir, indexPath: path.join(ordersModDir, 'index.ts'), declaredImports: [], declaredExports: ['CartService'], actualImports: [] },
          { name: 'auth', dirPath: flatModDir, indexPath: path.join(flatModDir, 'index.ts'), declaredImports: [], declaredExports: ['AuthService'], actualImports: [] },
        ],
        submodules: [],
        domains: [
          { name: 'billing', dirPath: billingDir, indexPath: billingIndex, declaredExports: ['CartService', 'AuthService'] },
          { name: 'orders', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredExports: [] },
        ],
        dependencies: [],
        shared: [],
      } as any,
      root,
    );

    expect(checkViolations.filter(v => v.type === 'facade-export-mismatch')).toHaveLength(2);
  });

  it('DOM-103 / DOM-104: domain facade combines symbols from multiple internal modules for external consumers via @<domain>', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const invoicesDir = path.join(billingDir, 'invoices');
    const paymentsDir = path.join(billingDir, 'payments');
    const ordersDir = path.join(root, 'src', 'orders');
    const checkoutDir = path.join(ordersDir, 'checkout');
    fs.mkdirSync(invoicesDir, { recursive: true });
    fs.mkdirSync(paymentsDir, { recursive: true });
    fs.mkdirSync(checkoutDir, { recursive: true });

    const billingIndex = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      billingIndex,
      "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['InvoiceService', 'PaymentService'] });\nexport { InvoiceService } from '@modules/invoices';\nexport { PaymentService } from '@modules/payments';\n",
    );
    fs.writeFileSync(path.join(invoicesDir, 'invoices.service.ts'), "export const InvoiceService = {};\n");
    fs.writeFileSync(path.join(invoicesDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('invoices', { exports: ['InvoiceService'] });\nexport { InvoiceService } from './invoices.service.js';\n");
    fs.writeFileSync(path.join(paymentsDir, 'payments.service.ts'), "export const PaymentService = {};\n");
    fs.writeFileSync(path.join(paymentsDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('payments', { exports: ['PaymentService'] });\nexport { PaymentService } from './payments.service.js';\n");
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('orders');\n");
    const checkoutIndex = path.join(checkoutDir, 'index.ts');
    const checkoutService = path.join(checkoutDir, 'checkout.service.ts');
    fs.writeFileSync(
      checkoutService,
      "import { InvoiceService, PaymentService } from '@billing';\nexport const useBoth = () => [InvoiceService, PaymentService];\n",
    );
    fs.writeFileSync(
      checkoutIndex,
      "import { Module } from '@kerith/core';\nModule('checkout', { imports: ['@billing'] });\n",
    );

    const checkViolations = detectViolations(
      {
        modules: [
          { name: 'invoices', domain: 'billing', dirPath: invoicesDir, indexPath: path.join(invoicesDir, 'index.ts'), declaredImports: [], declaredExports: ['InvoiceService'], actualImports: [] },
          { name: 'payments', domain: 'billing', dirPath: paymentsDir, indexPath: path.join(paymentsDir, 'index.ts'), declaredImports: [], declaredExports: ['PaymentService'], actualImports: [] },
          {
            name: 'checkout',
            domain: 'orders',
            dirPath: checkoutDir,
            indexPath: checkoutIndex,
            declaredImports: ['@billing'],
            declaredExports: [],
            actualImports: [{ specifier: '@billing', file: checkoutService, line: 1, symbols: [{ name: 'InvoiceService' }, { name: 'PaymentService' }] }],
          },
        ],
        submodules: [],
        domains: [
          { name: 'billing', dirPath: billingDir, indexPath: billingIndex, declaredExports: ['InvoiceService', 'PaymentService'] },
          { name: 'orders', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredExports: [] },
        ],
        dependencies: [],
        shared: [],
      } as any,
      root,
    );

    expect(checkViolations).toEqual([]);
  });

  it('DOM-105: blocks external consumption via @<domain> of symbols not selected in Domain() exports[] even when re-exported by index and even when Domain exports[] is empty', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const invoicesDir = path.join(billingDir, 'invoices');
    const ordersDir = path.join(root, 'src', 'orders');
    const checkoutDir = path.join(ordersDir, 'checkout');
    fs.mkdirSync(invoicesDir, { recursive: true });
    fs.mkdirSync(checkoutDir, { recursive: true });

    const billingIndex = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      billingIndex,
      "import { Domain } from '@kerith/core';\nDomain('billing');\nexport { SecretHelper } from '@modules/invoices';\n",
    );
    fs.writeFileSync(path.join(invoicesDir, 'index.ts'), "export const SecretHelper = {};\n");
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "export {};\n");
    const checkoutIndex = path.join(checkoutDir, 'index.ts');
    fs.writeFileSync(
      checkoutIndex,
      "import { SecretHelper } from '@billing';\nexport const useSecret = () => SecretHelper;\n",
    );

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir, exports: [], registeredAt: new Date().toISOString() });
    registry.registerDomain({ name: 'orders', path: ordersDir, exports: [], registeredAt: new Date().toISOString() });
    registry.registerAlias('@billing', billingDir);
    registry.registerAlias('@orders', ordersDir);
    registry.registerModule('invoices', { imports: [], exports: ['SecretHelper'], shared: [] }, invoicesDir, path.join(invoicesDir, 'index.ts'), 'id_invoices', 'billing');
    registry.registerModule('checkout', { imports: ['@billing'], exports: [], shared: [] }, checkoutDir, checkoutIndex, 'id_checkout', 'orders');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: true, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: registry.getAllModules(),
        allProjectFiles: [checkoutIndex],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_IMPORT' });

    const checkViolations = detectViolations(
      {
        modules: [
          { name: 'invoices', domain: 'billing', dirPath: invoicesDir, indexPath: path.join(invoicesDir, 'index.ts'), declaredImports: [], declaredExports: ['SecretHelper'], actualImports: [] },
          {
            name: 'checkout',
            domain: 'orders',
            dirPath: checkoutDir,
            indexPath: checkoutIndex,
            declaredImports: ['@billing'],
            declaredExports: [],
            actualImports: [{ specifier: '@billing', file: checkoutIndex, line: 1, symbols: [{ name: 'SecretHelper' }] }],
          },
        ],
        submodules: [],
        domains: [
          { name: 'billing', dirPath: billingDir, indexPath: billingIndex, declaredExports: [] },
          { name: 'orders', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredExports: [] },
        ],
        dependencies: [],
        shared: [],
      } as any,
      root,
    );

    expect(checkViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'undeclared-import',
          module: 'checkout',
          message: expect.stringContaining('SecretHelper'),
        }),
      ]),
    );
  });

  it('DOM-106: exposing one symbol from a module does not expose other symbols from that module contract', () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const invoicesDir = path.join(billingDir, 'invoices');
    const ordersDir = path.join(root, 'src', 'orders');
    const checkoutDir = path.join(ordersDir, 'checkout');
    fs.mkdirSync(invoicesDir, { recursive: true });
    fs.mkdirSync(checkoutDir, { recursive: true });

    const billingIndex = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      billingIndex,
      "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['InvoiceService'] });\nexport { InvoiceService } from '@modules/invoices';\n",
    );
    fs.writeFileSync(path.join(invoicesDir, 'invoices.service.ts'), 'export const InvoiceService = {};\nexport const InternalHelper = {};\n');
    fs.writeFileSync(path.join(invoicesDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('invoices', { exports: ['InvoiceService', 'InternalHelper'] });\nexport { InvoiceService, InternalHelper } from './invoices.service.js';\n");
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('orders');\n");
    const checkoutService = path.join(checkoutDir, 'checkout.service.ts');
    fs.writeFileSync(checkoutService, "import { InternalHelper } from '@billing';\nexport const x = InternalHelper;\n");
    fs.writeFileSync(path.join(checkoutDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('checkout', { imports: ['@billing'] });\n");

    const checkViolations = detectViolations(
      {
        modules: [
          { name: 'invoices', domain: 'billing', dirPath: invoicesDir, indexPath: path.join(invoicesDir, 'index.ts'), declaredImports: [], declaredExports: ['InvoiceService', 'InternalHelper'], actualImports: [] },
          {
            name: 'checkout',
            domain: 'orders',
            dirPath: checkoutDir,
            indexPath: path.join(checkoutDir, 'index.ts'),
            declaredImports: ['@billing'],
            declaredExports: [],
            actualImports: [{ specifier: '@billing', file: checkoutService, line: 1, symbols: [{ name: 'InternalHelper' }] }],
          },
        ],
        submodules: [],
        domains: [
          { name: 'billing', dirPath: billingDir, indexPath: billingIndex, declaredExports: ['InvoiceService'] },
          { name: 'orders', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredExports: [] },
        ],
        dependencies: [],
        shared: [],
      } as any,
      root,
    );

    expect(checkViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'undeclared-import',
          module: 'checkout',
          message: expect.stringContaining('InternalHelper'),
        }),
      ]),
    );
  });

  it('DOM-109b: check forbids export *, export * as ns, export default, and export { x as default } in Domain() facade index', () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    fs.mkdirSync(billingDir, { recursive: true });
    const billingIndex = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      billingIndex,
      [
        "import { Domain } from '@kerith/core';",
        "Domain('billing');",
        "export * from './invoices/index.js';",
        "export * as ns from './payments/index.js';",
        "export { Foo as default } from './invoices/index.js';",
        'export default {};',
      ].join('\n'),
    );

    const violations = detectIndexHygieneViolations(
      {
        modules: [],
        submodules: [],
        domains: [{ name: 'billing', dirPath: billingDir, indexPath: billingIndex, declaredExports: [] }],
        dependencies: [],
        shared: [],
      } as any,
      root,
    );

    expect(violations.filter(v => v.type === 'export-star-forbidden')).toHaveLength(2);
    expect(violations.filter(v => v.type === 'export-default-forbidden')).toHaveLength(2);
  });

  it('DOM-109c: runtime and check union runtime keys with static export type on Domain() facade index', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const invoicesDir = path.join(billingDir, 'invoices');
    fs.mkdirSync(invoicesDir, { recursive: true });

    fs.writeFileSync(
      path.join(invoicesDir, 'index.ts'),
      "export interface InvoiceDTO { id: string; }\nexport const InvoiceService = {};\n",
    );
    const billingIndex = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      billingIndex,
      "export type { InvoiceDTO } from './invoices/index.js';\nexport { InvoiceService } from './invoices/index.js';\n",
    );

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir, exports: ['InvoiceDTO', 'InvoiceService'], registeredAt: new Date().toISOString() });

    await expect(
      runDynamicImports({
        cwd: root,
        config: { strict: true, rules: { moduleLoadTimeout: 5000 } },
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        registry,
        scanResult: {
          domains: [{ name: 'billing', dirPath: billingDir, indexPath: billingIndex }],
          modules: [],
          submodules: [],
          shared: [],
        },
        resolvedModules: [],
      } as any),
    ).resolves.toBeUndefined();

    const registryMissing = createRegistry();
    registryMissing.registerDomain({ name: 'billing', path: billingDir, exports: ['InvoiceDTO', 'MissingType'], registeredAt: new Date().toISOString() });

    await expect(
      runDynamicImports({
        cwd: root,
        config: { strict: true, rules: { moduleLoadTimeout: 5000 } },
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        registry: registryMissing,
        scanResult: {
          domains: [{ name: 'billing', dirPath: billingDir, indexPath: billingIndex }],
          modules: [],
          submodules: [],
          shared: [],
        },
        resolvedModules: [],
      } as any),
    ).rejects.toMatchObject({ code: 'FACADE_EXPORT_MISMATCH' });
  });

  it('DOM-112 to DOM-115: external domain consumption requires @<domain> in imports[] and remains scoped to facade exports[]', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const invoicesDir = path.join(billingDir, 'invoices');
    const ordersDir = path.join(root, 'src', 'orders');
    const unauthorizedDir = path.join(ordersDir, 'unauthorized');
    const authorizedDir = path.join(ordersDir, 'authorized');
    fs.mkdirSync(invoicesDir, { recursive: true });
    fs.mkdirSync(unauthorizedDir, { recursive: true });
    fs.mkdirSync(authorizedDir, { recursive: true });

    const billingIndex = path.join(billingDir, 'index.ts');
    fs.writeFileSync(
      billingIndex,
      "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['InvoiceService'] });\nexport { InvoiceService } from '@modules/invoices';\n",
    );
    fs.writeFileSync(path.join(invoicesDir, 'invoices.service.ts'), 'export const InvoiceService = {};\nexport const SecretHelper = {};\n');
    fs.writeFileSync(path.join(invoicesDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('invoices', { exports: ['InvoiceService', 'SecretHelper'] });\nexport { InvoiceService, SecretHelper } from './invoices.service.js';\n");
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('orders');\n");

    const unauthorizedFile = path.join(unauthorizedDir, 'service.ts');
    fs.writeFileSync(unauthorizedFile, "import { InvoiceService } from '@billing';\nexport const a = InvoiceService;\n");
    fs.writeFileSync(path.join(unauthorizedDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('unauthorized', { imports: [] });\n");

    const authorizedFile = path.join(authorizedDir, 'service.ts');
    fs.writeFileSync(authorizedFile, "import { InvoiceService } from '@billing';\nimport { SecretHelper } from '@modules/invoices';\nexport const b = [InvoiceService, SecretHelper];\n");
    fs.writeFileSync(path.join(authorizedDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('authorized', { imports: ['@billing'] });\n");

    // DOM-112 / DOM-115: unauthorized module importing @billing fails in runtime even in non-strict mode
    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: billingDir, exports: ['InvoiceService'], registeredAt: new Date().toISOString() });
    registry.registerDomain({ name: 'orders', path: ordersDir, exports: [], registeredAt: new Date().toISOString() });
    registry.registerAlias('@billing', billingDir);
    registry.registerAlias('@orders', ordersDir);
    registry.registerModule('invoices', { imports: [], exports: ['InvoiceService', 'SecretHelper'], shared: [] }, invoicesDir, path.join(invoicesDir, 'index.ts'), 'id_invoices', 'billing');
    registry.registerModule('unauthorized', { imports: [], exports: [], shared: [] }, unauthorizedDir, path.join(unauthorizedDir, 'index.ts'), 'id_unauthorized', 'orders');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: false, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: registry.getAllModules(),
        allProjectFiles: [unauthorizedFile],
      } as any),
    ).rejects.toMatchObject({ code: 'DOMAIN_BOUNDARY_VIOLATION' });

    // DOM-113 / DOM-114: authorized module can consume InvoiceService via @billing, but not @modules/invoices
    const checkViolations = detectViolations(
      {
        modules: [
          { name: 'invoices', domain: 'billing', dirPath: invoicesDir, indexPath: path.join(invoicesDir, 'index.ts'), declaredImports: [], declaredExports: ['InvoiceService', 'SecretHelper'], actualImports: [] },
          {
            name: 'authorized',
            domain: 'orders',
            dirPath: authorizedDir,
            indexPath: path.join(authorizedDir, 'index.ts'),
            declaredImports: ['@billing'],
            declaredExports: [],
            actualImports: [
              { specifier: '@billing', file: authorizedFile, line: 1, symbols: [{ name: 'InvoiceService' }] },
              { specifier: '@modules/invoices', file: authorizedFile, line: 2, symbols: [{ name: 'SecretHelper' }] },
            ],
          },
        ],
        submodules: [],
        domains: [
          { name: 'billing', dirPath: billingDir, indexPath: billingIndex, declaredExports: ['InvoiceService'] },
          { name: 'orders', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredExports: [] },
        ],
        dependencies: [],
        shared: [],
      } as any,
      root,
    );

    expect(checkViolations).toHaveLength(1);
    expect(checkViolations[0]).toMatchObject({
      type: 'domain-boundary-violation',
      module: 'authorized',
      message: expect.stringContaining('@modules/invoices'),
    });
  });

  it('R267 / R269 / R270 / R271: shared[] only accepts single exact @shared; subpaths, wildcards, and duplicates fail with UNDECLARED_SHARED', async () => {
    const root = makeTmpDir();
    const sharedDir = path.join(root, 'src', 'shared');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    const sharedIndex = path.join(sharedDir, 'index.ts');
    fs.writeFileSync(sharedIndex, 'export const helper = 1;\n');
    const usersFile = path.join(usersDir, 'service.ts');
    fs.writeFileSync(usersFile, "import { helper } from '@shared/utils';\nexport const h = helper;\n");

    const registrySubpathDecl = createRegistry();
    registrySubpathDecl.registerShared({ type: 'global', alias: '@shared', path: sharedDir, indexPath: sharedIndex });
    registrySubpathDecl.registerModule('users', { imports: [], shared: ['@shared/utils'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: true, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: registrySubpathDecl,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: registrySubpathDecl.getAllModules(),
        allProjectFiles: [],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_SHARED' });

    const registryDuplicateDecl = createRegistry();
    registryDuplicateDecl.registerShared({ type: 'global', alias: '@shared', path: sharedDir, indexPath: sharedIndex });
    registryDuplicateDecl.registerModule('users', { imports: [], shared: ['@shared', '@shared'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: true, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: registryDuplicateDecl,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: registryDuplicateDecl.getAllModules(),
        allProjectFiles: [],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_SHARED' });

    const registrySubpathImport = createRegistry();
    registrySubpathImport.registerShared({ type: 'global', alias: '@shared', path: sharedDir, indexPath: sharedIndex });
    registrySubpathImport.registerAlias('@shared', sharedDir);
    registrySubpathImport.registerModule('users', { imports: [], shared: ['@shared'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: true, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: registrySubpathImport,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: registrySubpathImport.getAllModules(),
        allProjectFiles: [usersFile],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_SHARED' });
  });

  it('R276: rejects non-@shared entries such as domain-shared or arbitrary names in shared[] with UNDECLARED_SHARED', async () => {
    const root = makeTmpDir();
    const sharedDir = path.join(root, 'src', 'shared');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir });
    r.registerModule('users', { imports: [], shared: ['@billing/shared'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: true, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: r,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: r.getAllModules(),
        allProjectFiles: [],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_SHARED' });
  });

  it('R285: throws SHARED_IMPORTS_BUSINESS in runtime when global shared imports from a business module', async () => {
    const root = makeTmpDir();
    const sharedDir = path.join(root, 'src', 'shared');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    const sharedIndex = path.join(sharedDir, 'index.ts');
    const sharedHelper = path.join(sharedDir, 'helper.ts');
    fs.writeFileSync(sharedIndex, "export { wrapUser } from './helper.js';\n");
    fs.writeFileSync(sharedHelper, "import { UserService } from '@modules/users';\nexport const wrapUser = () => UserService;\n");
    fs.writeFileSync(path.join(usersDir, 'index.ts'), 'export class UserService {}\n');

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir, indexPath: sharedIndex });
    r.registerModule('users', { imports: [], exports: ['UserService'], shared: [] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: false, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: r,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: r.getAllModules(),
        allProjectFiles: [sharedIndex, sharedHelper],
      } as any),
    ).rejects.toMatchObject({ code: 'SHARED_IMPORTS_BUSINESS' });

    // Also catches relative bypass and dynamic import()
    fs.writeFileSync(sharedHelper, "export async function sneaky() { return import('../modules/users/index.js'); }\n");
    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: true, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: r,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: r.getAllModules(),
        allProjectFiles: [sharedIndex, sharedHelper],
      } as any),
    ).rejects.toMatchObject({ code: 'SHARED_IMPORTS_BUSINESS' });
  });

  it('R302: @<domain>/shared registers only exact index (no wildcard subpath) and rejects same-domain @<domain>/shared/<subpath>', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const sharedDir = path.join(billingDir, '_shared');
    const sharedIndex = path.join(sharedDir, 'index.ts');
    const ordersDir = path.join(billingDir, 'orders');
    const ordersService = path.join(ordersDir, 'service.ts');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.writeFileSync(sharedIndex, "export { db } from './db.js';\n");
    fs.writeFileSync(path.join(sharedDir, 'db.ts'), 'export const db = {};\n');
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), 'export const o = 1;\n');
    fs.writeFileSync(ordersService, "import { db } from '@billing/shared/db';\nexport const x = db;\n");

    const r = createRegistry();
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: sharedDir, domain: 'billing', indexPath: sharedIndex });
    r.registerModule('orders', { imports: [], exports: [], shared: [] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders', 'billing');

    await runAliasActivation({
      cwd: root,
      config: { origin: 'src', resolvedAliases: new Map(), resolvedRules: {} } as any,
      registry: r,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      resolvedModules: [],
    } as any);

    expect(r.resolveAlias('@billing/shared')).toBe(sharedIndex);
    expect(r.getAllAliases()['@billing/shared/*']).toBeUndefined();

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: true, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: r,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: r.getAllModules(),
        allProjectFiles: [ordersService],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_SHARED' });
  });

  it('R305: throws SHARED_IMPORTS_BUSINESS in runtime when domain _shared imports from a business module of any domain', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const sharedDir = path.join(billingDir, '_shared');
    const sharedIndex = path.join(sharedDir, 'index.ts');
    const ordersDir = path.join(billingDir, 'orders');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.writeFileSync(sharedIndex, "import { Order } from '@billing/orders';\nexport const x = Order;\n");
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), 'export const Order = 1;\n');

    const r = createRegistry();
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: sharedDir, domain: 'billing', indexPath: sharedIndex });
    r.registerModule('orders', { imports: [], exports: ['Order'], shared: [] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders', 'billing');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: false, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: r,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: r.getAllModules(),
        allProjectFiles: [sharedIndex],
      } as any),
    ).rejects.toMatchObject({ code: 'SHARED_IMPORTS_BUSINESS' });
  });

  it('SHG-012 / SHG-015 / SHG-017: registers only exact @shared pointing to index (origin and legacy) without wildcard', async () => {
    const rootOrigin = makeTmpDir();
    const sharedOrigin = path.join(rootOrigin, 'src', 'shared');
    const sharedOriginIndex = path.join(sharedOrigin, 'index.mts');
    fs.mkdirSync(sharedOrigin, { recursive: true });
    fs.writeFileSync(sharedOriginIndex, 'export const a = 1;\n');

    const scanOriginRes = await scanFromConfig({ origin: './src', strict: true } as any, rootOrigin);
    expect(scanOriginRes.shared).toHaveLength(1);
    expect(scanOriginRes.shared[0]).toMatchObject({
      type: 'global',
      alias: '@shared',
      path: sharedOrigin,
      indexPath: sharedOriginIndex,
    });

    const regOrigin = createRegistry();
    registerSharedFromScan(regOrigin, scanOriginRes.shared);
    expect(regOrigin.resolveAlias('@shared')).toBe(sharedOriginIndex);
    expect(regOrigin.resolveAlias('@shared/*')).toBeUndefined();

    const rootLegacy = makeTmpDir();
    const modulesLegacy = path.join(rootLegacy, 'app', 'modules');
    const sharedLegacy = path.join(rootLegacy, 'app', 'shared');
    const sharedLegacyIndex = path.join(sharedLegacy, 'index.js');
    fs.mkdirSync(modulesLegacy, { recursive: true });
    fs.mkdirSync(sharedLegacy, { recursive: true });
    fs.writeFileSync(sharedLegacyIndex, 'export const b = 2;\n');

    const scanLegacyRes = await scanFromConfig({ modules: './app/modules/*', strict: false } as any, rootLegacy);
    expect(scanLegacyRes.shared).toHaveLength(1);
    expect(scanLegacyRes.shared[0]).toMatchObject({
      type: 'global',
      alias: '@shared',
      path: sharedLegacy,
      indexPath: sharedLegacyIndex,
    });

    const regLegacy = createRegistry();
    registerSharedFromScan(regLegacy, scanLegacyRes.shared);
    expect(regLegacy.resolveAlias('@shared')).toBe(sharedLegacyIndex);
    expect(regLegacy.resolveAlias('@shared/*')).toBeUndefined();
  });

  it('SHG-018: second registration of @shared warns and does not overwrite existing alias', () => {
    const r = createRegistry();
    const warnings: string[] = [];
    const log = (level: string, msg: string) => {
      if (level === 'warn') warnings.push(msg);
    };

    registerSharedFromScan(
      r,
      [
        { type: 'global', alias: '@shared', path: '/first/shared', indexPath: '/first/shared/index.ts' },
        { type: 'global', alias: '@shared', path: '/second/shared', indexPath: '/second/shared/index.ts' },
      ],
      log,
    );

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('already registered');
    expect(r.getShared('@shared')?.path).toBe('/first/shared');
    expect(r.resolveAlias('@shared')).toBe('/first/shared/index.ts');
    expect(r.resolveAlias('@shared/*')).toBeUndefined();
  });

  it('SHG-018b: global shared without index throws SHARED_MISSING_INDEX in strict mode, warns and skips alias in non-strict (UNDECLARED_SHARED)', async () => {
    const root = makeTmpDir();
    const sharedDir = path.join(root, 'src', 'shared');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'helper.ts'), 'export const h = 1;\n');
    const usersIndex = path.join(usersDir, 'index.ts');
    fs.writeFileSync(usersIndex, "import { Module } from '@kerith/core';\nModule('users', { shared: ['@shared'] });\n");

    await expect(scanFromConfig({ origin: './src', strict: true } as any, root)).rejects.toMatchObject({
      code: 'SHARED_MISSING_INDEX',
    });

    const logSpy = vi.fn();
    const scanResult = await scanFromConfig({ origin: './src', strict: false } as any, root, logSpy);
    expect(scanResult.shared).toEqual([]);
    expect(logSpy).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('[SHARED_MISSING_INDEX]'),
      expect.objectContaining({ code: 'SHARED_MISSING_INDEX' }),
    );

    const r = createRegistry();
    registerSharedFromScan(r, scanResult.shared, logSpy);
    expect(r.resolveAlias('@shared')).toBeUndefined();
    r.registerModule('users', { imports: [], exports: [], shared: ['@shared'] }, usersDir, usersIndex, 'id_users');

    const validationLogs: string[] = [];
    await runValidations({
      cwd: root,
      config: { origin: './src', strict: false, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
      registry: r,
      log: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: (msg: string) => validationLogs.push(msg),
        error: vi.fn(),
      },
      scanResult,
      resolvedModules: [],
      allModules: r.getAllModules(),
      allProjectFiles: [usersIndex],
    } as any);

    expect(validationLogs.some(m => m.includes('@shared is not registered'))).toBe(true);
  });

  it('SHG-028: declaring @shared when global shared does not exist throws UNDECLARED_SHARED in strict mode and warns in non-strict mode', async () => {
    const root = makeTmpDir();
    const usersDir = path.join(root, 'src', 'modules', 'users');
    const usersIndex = path.join(usersDir, 'index.ts');
    fs.mkdirSync(usersDir, { recursive: true });
    fs.writeFileSync(usersIndex, "import { Module } from '@kerith/core';\nModule('users', { shared: ['@shared'] });\n");

    const r = createRegistry();
    r.registerModule('users', { imports: [], exports: [], shared: ['@shared'] }, usersDir, usersIndex, 'id_users');

    await expect(
      runValidations({
        cwd: root,
        config: { origin: './src', strict: true, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
        registry: r,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: r.getAllModules(),
        allProjectFiles: [usersIndex],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_SHARED' });

    const warnLogs: string[] = [];
    await runValidations({
      cwd: root,
      config: { origin: './src', strict: false, rules: {}, resolvedAliases: new Map(), resolvedRules: {} },
      registry: r,
      log: { debug: vi.fn(), info: vi.fn(), warn: (msg: string) => warnLogs.push(msg), error: vi.fn() },
      scanResult: { domains: [], modules: [], submodules: [], shared: [] },
      resolvedModules: [],
      allModules: r.getAllModules(),
      allProjectFiles: [usersIndex],
    } as any);

    expect(warnLogs.some(m => m.includes('@shared is not registered'))).toBe(true);
  });

  it('SHG-034 / SHG-039: global shared allows arbitrary internal subfolders, and throws SHARED_CONTAINS_IDENTIFIER on Module(), Domain(), or SubModule()', async () => {
    const rootOk = makeTmpDir();
    const sharedOk = path.join(rootOk, 'src', 'shared');
    fs.mkdirSync(path.join(sharedOk, 'utils', 'dates'), { recursive: true });
    fs.writeFileSync(path.join(sharedOk, 'index.ts'), "export * from './utils/dates/format.js';\n");
    fs.writeFileSync(path.join(sharedOk, 'utils', 'dates', 'format.ts'), 'export const fmt = (d: Date) => d.toISOString();\n');

    const scanOk = await scanFromConfig({ origin: './src', strict: true } as any, rootOk);
    expect(scanOk.modules).toEqual([]);
    expect(scanOk.domains).toEqual([]);
    expect(scanOk.shared).toHaveLength(1);

    for (const identCall of ["Module('bad')", "Domain('bad')", "SubModule('bad', { parent: 'p' })"]) {
      const rootBad = makeTmpDir();
      const sharedBad = path.join(rootBad, 'src', 'shared');
      fs.mkdirSync(path.join(sharedBad, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(sharedBad, 'index.ts'), 'export const ok = 1;\n');
      fs.writeFileSync(
        path.join(sharedBad, 'nested', 'bad.ts'),
        `import { Module, Domain, SubModule } from '@kerith/core';\n${identCall};\n`,
      );

      await expect(scanFromConfig({ origin: './src', strict: false } as any, rootBad)).rejects.toMatchObject({
        code: 'SHARED_CONTAINS_IDENTIFIER',
      });
    }
  });

  it('SHG-045: rejects configured alias bypassing @shared index at runtime', async () => {
    const root = makeTmpDir();
    const sharedDir = path.join(root, 'src', 'shared');
    const sharedSecret = path.join(sharedDir, 'secret.ts');
    const usersDir = path.join(root, 'src', 'modules', 'users');
    const usersIndex = path.join(usersDir, 'index.ts');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), 'export const a = 1;\n');
    fs.writeFileSync(sharedSecret, 'export const secret = 42;\n');
    fs.writeFileSync(usersIndex, "import { secret } from '@sharedSecret';\nexport const u = secret;\n");

    const r = createRegistry();
    r.registerShared({ type: 'global', alias: '@shared', path: sharedDir, indexPath: path.join(sharedDir, 'index.ts') });
    r.registerAlias('@sharedSecret', sharedSecret);
    r.registerModule('users', { imports: [], exports: [], shared: ['@shared'] }, usersDir, usersIndex, 'id_users');

    await expect(
      runValidations({
        cwd: root,
        config: {
          origin: './src',
          strict: true,
          rules: {},
          resolvedAliases: new Map([['@sharedSecret', sharedSecret]]),
          resolvedRules: {},
        },
        registry: r,
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [],
        allModules: r.getAllModules(),
        allProjectFiles: [usersIndex],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_SHARED' });
  });

  it('SHD-012 / SHD-016 / SHD-017: registers only exact @<domain>/shared pointing to _shared/index.{ts,js,mts,mjs} before loading modules', async () => {
    for (const ext of ['ts', 'js', 'mts', 'mjs'] as const) {
      const root = makeTmpDir();
      const billingDir = path.join(root, 'src', 'billing');
      const sharedDir = path.join(billingDir, '_shared');
      const sharedIndex = path.join(sharedDir, `index.${ext}`);
      fs.mkdirSync(sharedDir, { recursive: true });
      fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('billing');\n");
      fs.writeFileSync(sharedIndex, 'export const tax = 0.21;\n');

      const scanResult = await scanFromConfig({ origin: './src', strict: true } as any, root);
      expect(scanResult.shared).toHaveLength(1);
      expect(scanResult.shared[0]).toMatchObject({
        type: 'domain-scoped',
        alias: '@billing/shared',
        path: sharedDir,
        indexPath: sharedIndex,
        domain: 'billing',
      });

      const r = createRegistry();
      registerSharedFromScan(r, scanResult.shared);
      expect(r.resolveAlias('@billing/shared')).toBe(sharedIndex);
      expect(r.resolveAlias('@billing/shared/*')).toBeUndefined();
    }
  });

  it('SHD-023 / SHD-026: throws SHARED_SCOPE_VIOLATION at runtime in both normal and strict mode when another domain accesses _shared via configured alias', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const billingSharedDir = path.join(billingDir, '_shared');
    const billingSharedSecret = path.join(billingSharedDir, 'secret.ts');
    const shippingDir = path.join(root, 'src', 'shipping');
    const dispatchDir = path.join(shippingDir, 'dispatch');
    const dispatchIndex = path.join(dispatchDir, 'index.ts');
    fs.mkdirSync(billingSharedDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    fs.writeFileSync(path.join(billingSharedDir, 'index.ts'), 'export const tax = 1;\n');
    fs.writeFileSync(billingSharedSecret, 'export const secret = 2;\n');
    fs.writeFileSync(dispatchIndex, "import { secret } from '@billingSecret';\nexport const out = secret;\n");

    const r = createRegistry();
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerDomain({ name: 'shipping', path: shippingDir });
    r.registerShared({ type: 'domain-scoped', alias: '@billing/shared', path: billingSharedDir, domain: 'billing', indexPath: path.join(billingSharedDir, 'index.ts') });
    r.registerAlias('@billingSecret', billingSharedSecret);
    r.registerModule('dispatch', { imports: [], exports: [], shared: [] }, dispatchDir, dispatchIndex, 'id_d', 'shipping');

    for (const strict of [false, true]) {
      await expect(
        runValidations({
          cwd: root,
          config: {
            origin: './src',
            strict,
            rules: {},
            resolvedAliases: new Map([['@billingSecret', billingSharedSecret]]),
            resolvedRules: {},
          },
          registry: r,
          log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
          scanResult: { domains: [], modules: [], submodules: [], shared: [] },
          resolvedModules: [],
          allModules: r.getAllModules(),
          allProjectFiles: [dispatchIndex],
        } as any),
      ).rejects.toMatchObject({ code: 'SHARED_SCOPE_VIOLATION' });
    }
  });

  it('SHD-062 / SHD-063: excludes _shared files from NITS module hash, file count, and depth even when sharing domain directory', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const sharedDir = path.join(billingDir, '_shared', 'deep', 'nested', 'folder');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain, Module } from '@kerith/core';\nDomain('billing');\nModule('billing');\n");
    fs.writeFileSync(path.join(billingDir, '_shared', 'index.ts'), 'export const t = 1;\n');
    fs.writeFileSync(
      path.join(sharedDir, 'extra.ts'),
      "import { Service } from '@kerith/core';\nService('HiddenSharedSvc');\nexport const x = 1;\n",
    );

    const { computeModuleHash } = await import('../../src/nits/nits-hash.js');
    const { getModuleFileCount } = await import('../../src/cli/lib/size-checker.js');
    const { getModuleDepth } = await import('../../src/cli/lib/depth-checker.js');

    const hashBefore = await computeModuleHash(billingDir);
    expect(hashBefore.identifiers).toEqual([]);
    expect(getModuleFileCount(billingDir)).toBe(1);
    expect(getModuleDepth(billingDir)).toBe(0);

    // Mutate _shared content -> hash remains identical
    fs.writeFileSync(path.join(sharedDir, 'extra2.ts'), 'export const y = 2;\n');
    const hashAfter = await computeModuleHash(billingDir);
    expect(hashAfter.hash).toBe(hashBefore.hash);
    expect(getModuleFileCount(billingDir)).toBe(1);
    expect(getModuleDepth(billingDir)).toBe(0);
  });

  it('R195 / R197 / R205: registers exact @<domain> and @modules/<name> pointing to index without @modules/<name>/* wildcards or subpaths', async () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const billingIndex = path.join(billingDir, 'index.mts');
    const ordersIndex = path.join(ordersDir, 'index.ts');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.writeFileSync(billingIndex, "import { Domain } from '@kerith/core';\nDomain('billing');\n");
    fs.writeFileSync(ordersIndex, "import { Module } from '@kerith/core';\nModule('orders');\n");
    fs.writeFileSync(path.join(ordersDir, 'secret.ts'), 'export const s = 1;\n');

    const r = createRegistry();
    r.registerDomain({ name: 'billing', path: billingDir });
    r.registerModule('orders', { imports: [], exports: [] }, ordersDir, ordersIndex, 'id_orders', 'billing');

    await runAliasActivation({
      cwd: root,
      options: {},
      config: {
        resolveAliases: true,
        resolvedAliases: new Map(),
        modules: 'src/modules/*',
      } as any,
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any,
      registry: r,
      resolvedModules: [
        { name: 'orders', dirPath: ordersDir, indexPath: ordersIndex, domain: 'billing' },
      ],
    });

    expect(r.resolveAlias('@billing')).toBe(billingIndex);
    expect(r.resolveAlias('@modules/orders')).toBe(ordersIndex);
    expect(r.resolveAlias('@modules/orders/*')).toBeUndefined();

    const matcher = createAliasMatcher(
      { '@modules/orders': ordersIndex },
      {
        domains: [{ name: 'billing', path: billingDir }],
        modules: [{ name: 'orders', domain: 'billing', dirPath: ordersDir, indexPath: ordersIndex }],
      },
    );
    const parentURL = pathToFileURL(path.join(billingDir, 'other', 'index.ts')).href;
    const nextResolve = vi.fn((specifier: string) => ({ url: specifier, shortCircuit: false }));
    const resExact = await matcher('@modules/orders', { parentURL } as any, nextResolve as any);
    expect(resExact.url).toBe(pathToFileURL(ordersIndex).href);
    const resSubpath = await matcher('@modules/orders/secret', { parentURL } as any, nextResolve as any);
    expect(resSubpath.url).toBe('@modules/orders/secret');
    expect(nextResolve).toHaveBeenCalledWith('@modules/orders/secret', { parentURL });
  });

  it('AIE-023: @modules bare alias does not grant prefix access to modules or subpaths', async () => {
    const root = makeTmpDir();
    const modulesDir = path.join(root, 'src', 'modules');
    fs.mkdirSync(path.join(modulesDir, 'users'), { recursive: true });
    fs.writeFileSync(path.join(modulesDir, 'users', 'secret.ts'), 'export const s = 1;\n');

    const matcher = createAliasMatcher({ '@modules': modulesDir });
    const nextResolve = vi.fn((specifier: string) => ({ url: specifier, shortCircuit: false }));
    const res = await matcher('@modules/users/secret', { parentURL: pathToFileURL(path.join(root, 'src', 'server.ts')).href } as any, nextResolve as any);
    expect(res.url).toBe('@modules/users/secret');
    expect(nextResolve).toHaveBeenCalled();
  });

  it('AIE-033 / AIE-034 / AIE-035: check detects ALIAS_INTO_MODULE, CONFLICTING_ALIAS_NAME, and node_modules collision warnings', () => {
    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const sharedDir = path.join(root, 'src', 'shared');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules', '@acme'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@pkg-conflict': '^1.0.0' } }));
    fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('billing');\n");
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('orders');\n");
    fs.writeFileSync(path.join(ordersDir, 'secret.ts'), 'export const s = 1;\n');
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), 'export const g = 1;\n');
    fs.writeFileSync(path.join(sharedDir, 'internal.ts'), 'export const i = 1;\n');

    const graph: any = {
      domains: [{ name: 'billing', dirPath: billingDir, indexPath: path.join(billingDir, 'index.ts'), modules: [] }],
      modules: [{ name: 'orders', domain: 'billing', dirPath: ordersDir, indexPath: path.join(ordersDir, 'index.ts'), declaredImports: [], declaredExports: [], actualImports: [], internalIdentifiers: [] }],
      submodules: [],
    };

    const violations = detectViolations(graph, root, {
      '@billing': './custom/billing',
      '@modules/custom': './custom/mod',
      '@ordersSecret': './src/billing/orders/secret.ts',
      '@sharedInternal': './src/shared/internal.ts',
      '@pkg-conflict': './src/lib/conflict',
      '@acme': './src/lib/acme',
    });

    const conflicts = violations.filter(v => v.type === 'conflicting-alias-name');
    expect(conflicts).toHaveLength(2);
    expect(conflicts.every(v => v.severity === 'error')).toBe(true);

    const intoModule = violations.filter(v => v.type === 'alias-into-module');
    expect(intoModule).toHaveLength(2);
    expect(intoModule.every(v => v.severity === 'error')).toBe(true);

    const npmCollisions = violations.filter(v => v.type === 'alias-npm-collision');
    expect(npmCollisions).toHaveLength(2);
    expect(npmCollisions.every(v => v.severity === 'warn')).toBe(true);
  });

  it('AIE-063 / AIE-064 / AIE-065 / AIE-067: imports[] contract, domain/flat resolution, and SHARED_IN_IMPORTS', async () => {
    const { createRegistry } = await import('../../src/core/registry.js');
    const { runValidations } = await import('../../src/bootstrap/steps/step-07-validations.js');
    const { createLogger } = await import('../../src/core/logger.js');

    const registry = createRegistry();
    registry.registerDomain({ name: 'billing', path: '/app/src/billing', exports: [] });
    registry.registerModule(
      'orders',
      { exports: ['OrdersService'], imports: ['invoices', 'logger'] },
      '/app/src/billing/orders',
      '/app/src/billing/orders/index.ts',
      'nits-orders',
      'billing',
    );
    registry.registerModule(
      'invoices',
      { exports: ['InvoicesService'], imports: [] },
      '/app/src/billing/invoices',
      '/app/src/billing/invoices/index.ts',
      'nits-invoices',
      'billing',
    );
    registry.registerModule(
      'logger',
      { exports: ['Logger'], imports: ['@billing'] },
      '/app/src/logger',
      '/app/src/logger/index.ts',
      'nits-logger',
    );

    // AIE-064: domain module resolves same-domain module first, then flat module
    expect(registry.getModule('invoices', 'billing')?.domain).toBe('billing');
    expect(registry.getModule('logger', 'billing')?.domain).toBeUndefined();

    // AIE-065: flat module resolves flat modules and can declare @<domain> facade
    expect(registry.getModule('logger', undefined)?.name).toBe('logger');
    expect(registry.getModule('invoices', undefined)).toBeUndefined();

    // AIE-067: @shared, @billing/shared, and _shared in imports[] throw SHARED_IN_IMPORTS in strict mode (before MISSING_IMPORT)
    for (const badShared of ['@shared', '@billing/shared', '_shared']) {
      const badRegistry = createRegistry();
      badRegistry.registerDomain({ name: 'billing', path: '/app/src/billing', exports: [] });
      badRegistry.registerModule(
        'orders',
        { exports: [], imports: [badShared] },
        '/app/src/billing/orders',
        '/app/src/billing/orders/index.ts',
        'nits-orders',
        'billing',
      );

      const warnings: string[] = [];
      const logger = createLogger((lvl, msg) => {
        if (lvl === 'warn') warnings.push(msg);
      }, 'warn');

      await expect(
        runValidations({
          cwd: '/app',
          strict: true,
          log: logger,
          registry: badRegistry,
          config: { strict: true, resolvedAliases: new Map(), nits: { mode: 'off' } } as any,
          allModules: badRegistry.getAllModules(),
          allProjectFiles: [],
        } as any),
      ).rejects.toMatchObject({ code: 'SHARED_IN_IMPORTS' });
    }
  });

  it.each([
    ['@shared', 'GLOBAL_SHARED_REEXPORT'],
    ['@billing/shared', 'DOMAIN_SHARED_REEXPORT'],
  ] as const)('validates shared re-exports during bootstrap: %s', async (specifier, expectedCode) => {
    const { createRegistry } = await import('../../src/core/registry.js');
    const { runValidations } = await import('../../src/bootstrap/steps/step-07-validations.js');
    const { createLogger } = await import('../../src/core/logger.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-shared-reexport-'));
    const moduleDir = path.join(root, 'src', 'billing', 'orders');
    const indexFile = path.join(moduleDir, 'index.ts');
    fs.mkdirSync(moduleDir, { recursive: true });
    fs.writeFileSync(indexFile, `export { value } from '${specifier}';\n`);

    try {
      const registry = createRegistry();
      registry.registerDomain({ name: 'billing', path: path.join(root, 'src', 'billing'), exports: [] });
      registry.registerModule(
        'orders',
        { exports: [], imports: [] },
        moduleDir,
        indexFile,
        'nits-orders',
        'billing',
      );

      await expect(
        runValidations({
          cwd: root,
          strict: false,
          log: createLogger(() => {}, 'error'),
          registry,
          config: { strict: false, resolvedAliases: new Map(), nits: { mode: 'off' } } as any,
          allModules: registry.getAllModules(),
          allProjectFiles: [indexFile],
        } as any),
      ).rejects.toMatchObject({ code: expectedCode });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('AIE-083: check detects PRIVATE_IMPORT via physical path resolution for domain internals and configured aliases', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-aie083-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'src', 'shared'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'src', 'billing', 'orders'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'src', 'users'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'src', 'shared', 'index.ts'), 'export const s = 1;\n');
      fs.writeFileSync(path.join(tmpRoot, 'src', 'shared', 'secret.ts'), 'export const sec = 2;\n');

      const graph: any = {
        domains: [
          {
            name: 'billing',
            dirPath: path.join(tmpRoot, 'src', 'billing'),
            indexPath: path.join(tmpRoot, 'src', 'billing', 'index.ts'),
            declaredExports: [],
          },
        ],
        modules: [
          {
            name: 'orders',
            domain: 'billing',
            dirPath: path.join(tmpRoot, 'src', 'billing', 'orders'),
            indexPath: path.join(tmpRoot, 'src', 'billing', 'orders', 'index.ts'),
            declaredImports: [],
            declaredExports: [],
            actualImports: [],
            internalIdentifiers: [],
          },
          {
            name: 'users',
            dirPath: path.join(tmpRoot, 'src', 'users'),
            indexPath: path.join(tmpRoot, 'src', 'users', 'index.ts'),
            declaredImports: ['@billing'],
            declaredExports: [],
            actualImports: [
              // 2-segment domain internal import (segment-counting alone missed this)
              { specifier: '@billing/internal', file: path.join(tmpRoot, 'src', 'users', 'svc.ts'), line: 1 },
              // Configured wildcard alias resolving into global shared internal file
              { specifier: '@app/shared/secret.ts', file: path.join(tmpRoot, 'src', 'users', 'svc.ts'), line: 2 },
              // Configured alias resolving into orders private file
              { specifier: '@ordersRepo', file: path.join(tmpRoot, 'src', 'users', 'svc.ts'), line: 3 },
            ],
            internalIdentifiers: [],
          },
        ],
        submodules: [],
      };

      const violations = detectViolations(graph, tmpRoot, {
        '@app/*': './src/*',
        '@ordersRepo': './src/billing/orders/repo.ts',
      });
      const priv = violations.filter((v) => v.type === 'private-import');
      expect(priv.length).toBeGreaterThanOrEqual(3);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('AIE-104 / AIE-106 / AIE-111: SubModule inherits parent imports in check and warns SUBMODULE_DIRECT_SIBLING in runtime & check', async () => {
    const { buildModuleGraph } = await import('../../src/cli/lib/graph-builder.js');
    const { createRegistry } = await import('../../src/core/registry.js');
    const { runValidations } = await import('../../src/bootstrap/steps/step-07-validations.js');
    const { createLogger } = await import('../../src/core/logger.js');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-aie111-'));
    try {
      const ordersDir = path.join(tmpRoot, 'src', 'orders');
      const subADir = path.join(ordersDir, 'submodules', 'alpha');
      const subBDir = path.join(ordersDir, 'submodules', 'beta');
      const usersDir = path.join(tmpRoot, 'src', 'users');

      fs.mkdirSync(subADir, { recursive: true });
      fs.mkdirSync(subBDir, { recursive: true });
      fs.mkdirSync(usersDir, { recursive: true });

      fs.writeFileSync(
        path.join(usersDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nexport class UsersSvc {}\nModule('users', { exports: ['UsersSvc'] });\n",
      );
      fs.writeFileSync(
        path.join(ordersDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('orders', { imports: ['users'] });\n",
      );
      fs.writeFileSync(
        path.join(subADir, 'index.ts'),
        [
          "import { SubModule } from '@kerith/core';",
          "import { UsersSvc } from '@modules/users';",
          "import { BetaSvc } from '@betaAlias';",
          "SubModule('alpha');",
          "export const use = () => [UsersSvc, BetaSvc];",
        ].join('\n'),
      );
      fs.writeFileSync(
        path.join(subBDir, 'index.ts'),
        "import { SubModule } from '@kerith/core';\nexport class BetaSvc {}\nSubModule('beta');\n",
      );

      // AIE-111: buildModuleGraph + detectViolations inherits parent's imports: ['users']
      const graph = await buildModuleGraph(
        { origin: './src', aliases: { '@betaAlias': './src/orders/submodules/beta/index.ts' } } as any,
        tmpRoot,
      );
      const subNode = graph.submodules.find((s) => s.name === 'alpha');
      expect(subNode?.declaredImports).toEqual(['users']);

      const checkViolations = detectViolations(graph, tmpRoot, {
        '@betaAlias': './src/orders/submodules/beta/index.ts',
      });
      expect(checkViolations.filter((v) => v.type === 'undeclared-import')).toHaveLength(0);
      expect(checkViolations.some((v) => v.type === 'submodule-direct-sibling')).toBe(true);

      // AIE-104 / AIE-106: runtime warns SUBMODULE_DIRECT_SIBLING via physical alias resolution
      const registry = createRegistry();
      registry.registerModule(
        'users',
        { exports: ['UsersSvc'], imports: [] },
        usersDir,
        path.join(usersDir, 'index.ts'),
        'nits-users',
      );
      registry.registerModule(
        'orders',
        { exports: [], imports: ['users'] },
        ordersDir,
        path.join(ordersDir, 'index.ts'),
        'nits-orders',
      );
      registry.registerSubModule({
        name: 'alpha',
        parentModule: 'orders',
        path: subADir,
        exports: [],
      });
      registry.registerSubModule({
        name: 'beta',
        parentModule: 'orders',
        path: subBDir,
        exports: ['BetaSvc'],
      });
      registry.registerAlias('@betaAlias', path.join(subBDir, 'index.ts'));

      const warnCodes: string[] = [];
      const logger = createLogger((lvl, _msg, meta) => {
        if (lvl === 'warn' && meta?.code) warnCodes.push(String(meta.code));
      }, 'warn');

      await runValidations({
        cwd: tmpRoot,
        strict: false,
        log: logger,
        registry,
        config: {
          strict: false,
          resolvedAliases: new Map([['@betaAlias', path.join(subBDir, 'index.ts')]]),
          nits: { mode: 'off' },
        } as any,
        allModules: registry.getAllModules(),
        allProjectFiles: [
          path.join(usersDir, 'index.ts'),
          path.join(ordersDir, 'index.ts'),
          path.join(subADir, 'index.ts'),
          path.join(subBDir, 'index.ts'),
        ],
      } as any);

      expect(warnCodes).toContain('SUBMODULE_DIRECT_SIBLING');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('AIE-134 / AIE-147 / AIE-151: runtime allows type-only exports in Module exports[] without EXPORT_MISMATCH while catching missing value exports', async () => {
    const { runDynamicImports } = await import('../../src/bootstrap/steps/step-06-imports.js');
    const { createRegistry } = await import('../../src/core/registry.js');

    const root = makeTmpDir();
    const ordersDir = path.join(root, 'src', 'orders');
    fs.mkdirSync(ordersDir, { recursive: true });
    const ordersIndex = path.join(ordersDir, 'index.ts');
    fs.writeFileSync(
      ordersIndex,
      [
        'export interface OrderDTO { id: string; }',
        'export type OrderStatus = "open" | "closed";',
        'export const createOrder = () => ({ id: "1" });',
      ].join('\n'),
    );

    const registry = createRegistry();
    registry.registerModule(
      'orders',
      { exports: ['OrderDTO', 'OrderStatus', 'createOrder'], imports: [] },
      ordersDir,
      ordersIndex,
      'id_orders',
    );

    await expect(
      runDynamicImports({
        cwd: root,
        config: { strict: true, rules: { moduleLoadTimeout: 5000 } },
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        registry,
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [{ name: 'orders', dirPath: ordersDir, indexPath: ordersIndex }],
      } as any),
    ).resolves.toBeUndefined();

    // Missing symbol that is neither runtime value nor static type still throws EXPORT_MISMATCH
    const badRegistry = createRegistry();
    badRegistry.registerModule(
      'orders',
      { exports: ['OrderDTO', 'NonExistentExport'], imports: [] },
      ordersDir,
      ordersIndex,
      'id_orders',
    );

    await expect(
      runDynamicImports({
        cwd: root,
        config: { strict: true, rules: { moduleLoadTimeout: 5000 } },
        log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        registry: badRegistry,
        scanResult: { domains: [], modules: [], submodules: [], shared: [] },
        resolvedModules: [{ name: 'orders', dirPath: ordersDir, indexPath: ordersIndex }],
      } as any),
    ).rejects.toMatchObject({ code: 'EXPORT_MISMATCH' });
  });

  it('AIE-179 / AIE-181 / AIE-182: check reports UNUSED_IMPORT as warn and disables unusedExports by default', async () => {
    const { DEFAULT_QUALITY_RULES } = await import('../../src/config/rules.types.js');
    const { runQualityRules } = await import('../../src/cli/lib/rules-engine.js');

    expect(DEFAULT_QUALITY_RULES.unusedExports).toBe(false);

    const graph: any = {
      domains: [],
      submodules: [],
      modules: [
        {
          name: 'orders',
          dirPath: '/app/src/orders',
          indexPath: '/app/src/orders/index.ts',
          declaredImports: ['users'],
          declaredExports: [],
          actualImports: [],
          internalIdentifiers: ['OrdersService'],
        },
        {
          name: 'users',
          dirPath: '/app/src/users',
          indexPath: '/app/src/users/index.ts',
          declaredImports: [],
          declaredExports: ['UsersService'],
          actualImports: [],
          internalIdentifiers: ['UsersService'],
        },
      ],
    };

    const violations = detectViolations(graph);
    const unused = violations.filter((v) => v.type === 'unused-import');
    expect(unused).toHaveLength(1);
    expect(unused[0].severity).toBe('warn');
    expect(unused[0].module).toBe('orders');

    const quality = runQualityRules(graph, DEFAULT_QUALITY_RULES);
    expect(quality.some((v) => v.type === 'unused-export')).toBe(false);
  });

  it('CFG-013 / CFG-017 / CFG-020 / CFG-021: normalizes prefix, handles missing origin with empty catalog/warn, and keeps fatal boundaries regardless of strict', async () => {
    const { normalizePrefix } = await import('../../src/core/config.js');
    const { scanOrigin } = await import('../../src/bootstrap/scanner.js');
    const { runSetupPhase } = await import('../../src/bootstrap/steps/step-01b-setup.js');
    const { getRuntimeSeverity } = await import('../../src/core/severity-table.js');
    const { createLogger } = await import('../../src/core/logger.js');

    // CFG-013: prefix normalization
    expect(normalizePrefix('')).toBe('');
    expect(normalizePrefix('/')).toBe('');
    expect(normalizePrefix('api')).toBe('/api');
    expect(normalizePrefix('/api/v1/')).toBe('/api/v1');

    // CFG-017: missing origin produces warning in setup and empty catalog in scanOrigin without FS error
    const missingOrigin = path.join(os.tmpdir(), `kerith-missing-origin-${Date.now()}`);
    const scanRes = await scanOrigin(missingOrigin);
    expect(scanRes.modules).toEqual([]);
    expect(scanRes.domains).toEqual([]);

    const tmpSetupDir = makeTmpDir();
    const warnings: string[] = [];
    const logger = createLogger((lvl, msg) => {
      if (lvl === 'warn') warnings.push(msg);
    }, 'warn');
    await expect(
      runSetupPhase({
        cwd: tmpSetupDir,
        options: {},
        config: { origin: missingOrigin, prefix: '/api', strict: false, resolveAliases: false, resolvedAliases: new Map() } as any,
        log: logger,
      } as any),
    ).resolves.toBeUndefined();
    expect(warnings.some((w) => w.includes('not found'))).toBe(true);

    // CFG-020 / CFG-021: non-fatal codes warn in strict:false, fatal boundaries remain error
    expect(getRuntimeSeverity('UNUSED_IMPORT', false)).toBe('warn');
    expect(getRuntimeSeverity('UNUSED_IMPORT', true)).toBe('error');
    expect(getRuntimeSeverity('DOMAIN_BOUNDARY_VIOLATION', false)).toBe('error');
    expect(getRuntimeSeverity('SHARED_SCOPE_VIOLATION', false)).toBe('error');
    expect(getRuntimeSeverity('RELATIVE_BOUNDARY_VIOLATION', false)).toBe('error');
  });

  it('CFG-034: consuming a module via configured alias without imports[] triggers UNDECLARED_IMPORT in runtime and check', async () => {
    const { createRegistry } = await import('../../src/core/registry.js');
    const { runValidations } = await import('../../src/bootstrap/steps/step-07-validations.js');
    const { createLogger } = await import('../../src/core/logger.js');

    const root = makeTmpDir();
    const ordersDir = path.join(root, 'src', 'orders');
    const usersDir = path.join(root, 'src', 'users');
    fs.mkdirSync(ordersDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Module } from '@kerith/core';\nimport { UsersSvc } from '@usersAlias';\nModule('orders', { imports: [] });\nexport const u = UsersSvc;\n");
    fs.writeFileSync(path.join(usersDir, 'index.ts'), "import { Module } from '@kerith/core';\nexport class UsersSvc {}\nModule('users', { exports: ['UsersSvc'] });\n");

    const registry = createRegistry();
    registry.registerModule('orders', { imports: [], exports: [] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders');
    registry.registerModule('users', { imports: [], exports: ['UsersSvc'] }, usersDir, path.join(usersDir, 'index.ts'), 'id_users');
    registry.registerAlias('@usersAlias', path.join(usersDir, 'index.ts'));

    await expect(
      runValidations({
        cwd: root,
        strict: false,
        log: createLogger(() => {}, 'warn'),
        registry,
        config: {
          strict: false,
          resolvedAliases: new Map([['@usersAlias', path.join(usersDir, 'index.ts')]]),
          nits: { mode: 'off' },
        } as any,
        allModules: registry.getAllModules(),
        allProjectFiles: [path.join(ordersDir, 'index.ts'), path.join(usersDir, 'index.ts')],
      } as any),
    ).rejects.toMatchObject({ code: 'UNDECLARED_IMPORT' });

    const graph: any = {
      domains: [],
      submodules: [],
      modules: [
        {
          name: 'orders',
          dirPath: ordersDir,
          indexPath: path.join(ordersDir, 'index.ts'),
          declaredImports: [],
          declaredExports: [],
          actualImports: [{ specifier: '@usersAlias', file: path.join(ordersDir, 'index.ts'), line: 2 }],
          internalIdentifiers: [],
        },
        {
          name: 'users',
          dirPath: usersDir,
          indexPath: path.join(usersDir, 'index.ts'),
          declaredImports: [],
          declaredExports: ['UsersSvc'],
          actualImports: [],
          internalIdentifiers: [],
        },
      ],
    };

    const checkViolations = detectViolations(graph, root, { '@usersAlias': './src/users/index.ts' });
    expect(checkViolations.some((v) => v.type === 'undeclared-import' && v.module === 'orders')).toBe(true);
  });

  it('CFG-036 / CFG-044 / CFG-050 / CFG-051: rules accept false, circularDependency defaults true, and similarityThreshold validates [0,1] or adapts by module size', async () => {
    const { DEFAULT_QUALITY_RULES, resolveQualityRules } = await import('../../src/config/rules.types.js');
    const { computeAdaptiveSimilarityThreshold } = await import('../../src/nits/nits-reconciler.js');
    const { loadKerithConfig } = await import('../../src/config/kerith-config.js');

    // CFG-036 / CFG-044
    expect(DEFAULT_QUALITY_RULES.circularDependency).toBe(true);
    const disabled = resolveQualityRules({
      maxModuleDepth: false,
      fanOutThreshold: false,
      fanInThreshold: false,
      maxModuleFiles: false,
      maxSubModulesPerModule: false,
      unusedExports: false,
      emptyModule: false,
      circularDependency: false,
    });
    expect(disabled.circularDependency).toBe(false);
    expect(disabled.maxModuleDepth).toBeNull();
    expect(disabled.emptyModule).toBe(false);

    // CFG-051: adaptive threshold by module size
    expect(computeAdaptiveSimilarityThreshold(2)).toBe(0.9);
    expect(computeAdaptiveSimilarityThreshold(4)).toBe(0.85);
    expect(computeAdaptiveSimilarityThreshold(10)).toBe(0.8);

    // CFG-050: invalid similarityThreshold warns and resets to undefined
    const root = makeTmpDir();
    fs.writeFileSync(
      path.join(root, 'kerith.config.mjs'),
      'export default { origin: "./src", nits: { similarityThreshold: 1.5 } };\n',
    );
    const warnings: string[] = [];
    const cfg = await loadKerithConfig(root, (lvl, msg) => {
      if (lvl === 'warn') warnings.push(msg);
    });
    expect(cfg.nits?.similarityThreshold).toBeUndefined();
    expect(warnings.some((w) => w.includes('similarityThreshold'))).toBe(true);
  });

  it('R312 / R322 / R323 / R324: SubModule rejects imports/exports options, allows relative sibling imports, and warns SUBMODULE_DOMAIN_BYPASS', async () => {
    const { SubModule } = await import('../../src/core/identifiers/submodule.js');
    const { createRegistry, registryContext } = await import('../../src/core/registry.js');

    const root = makeTmpDir();
    const billingDir = path.join(root, 'src', 'billing');
    const ordersDir = path.join(billingDir, 'orders');
    const subAlphaDir = path.join(ordersDir, 'submodules', 'alpha');
    const subBetaDir = path.join(ordersDir, 'submodules', 'beta');
    fs.mkdirSync(subAlphaDir, { recursive: true });
    fs.mkdirSync(subBetaDir, { recursive: true });

    fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('billing');\n");
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('orders', { imports: [] });\n");
    fs.writeFileSync(path.join(subAlphaDir, 'index.ts'), "import { Foo } from '../beta/helper.js';\nimport { Bar } from '@billing';\nexport const x = [Foo, Bar];\n");
    fs.writeFileSync(path.join(subBetaDir, 'index.ts'), "export const b = 1;\n");
    fs.writeFileSync(path.join(subBetaDir, 'helper.ts'), "export const Foo = 1;\n");

    // R312: SubModule() rejects imports / exports
    const r = createRegistry();
    await registryContext.run(r, async () => {
      expect(() => SubModule('alpha', { imports: ['users'] } as any)).toThrow(/cannot declare "imports" or "exports"/);
      expect(() => SubModule('alpha', { exports: ['Foo'] } as any)).toThrow(/cannot declare "imports" or "exports"/);
    });

    // R322 / R323 / R324: relative sibling allowed in check, @<domain> warns SUBMODULE_DOMAIN_BYPASS without adding edge
    const graph: any = {
      domains: [{ name: 'billing', dirPath: billingDir, indexPath: path.join(billingDir, 'index.ts'), declaredExports: [] }],
      modules: [
        {
          name: 'orders',
          domain: 'billing',
          dirPath: ordersDir,
          indexPath: path.join(ordersDir, 'index.ts'),
          declaredImports: [],
          declaredExports: [],
          actualImports: [],
          internalIdentifiers: [],
        },
      ],
      submodules: [
        {
          name: 'alpha',
          parentModule: 'orders',
          domain: 'billing',
          dirPath: subAlphaDir,
          indexPath: path.join(subAlphaDir, 'index.ts'),
          declaredImports: [],
          actualImports: [
            { specifier: '../beta/helper.js', file: path.join(subAlphaDir, 'index.ts'), line: 1 },
            { specifier: '@billing', file: path.join(subAlphaDir, 'index.ts'), line: 2 },
          ],
          internalIdentifiers: [],
        },
      ],
    };

    const violations = detectViolations(graph, root);
    const bypass = violations.filter((v) => v.type === 'submodule-domain-bypass');
    expect(bypass).toHaveLength(1);
    expect(bypass[0].severity).toBe('warn');
    expect(violations.some((v) => v.type === 'submodule-direct-sibling')).toBe(false);
  });

  it('SUB-007 / SUB-026 / SUB-035: SubModule rejects nested submodules, folders outside submodules/, and invalid names', async () => {
    const { SubModule } = await import('../../src/core/identifiers/submodule.js');
    const { createRegistry, registryContext } = await import('../../src/core/registry.js');
    const { pathToFileURL } = await import('node:url');

    const root = makeTmpDir();
    const ordersDir = path.join(root, 'src', 'orders');
    const outsideDir = path.join(ordersDir, 'outside');
    const invalidNameDir = path.join(ordersDir, 'submodules', 'InvalidName');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(invalidNameDir, { recursive: true });

    const coreIndexUrl = pathToFileURL(path.resolve(process.cwd(), 'src/index.ts')).href;
    fs.writeFileSync(
      path.join(outsideDir, 'index.ts'),
      `import { SubModule } from '${coreIndexUrl}';\nSubModule('outside');\n`,
    );

    const r = createRegistry();
    r.registerModule('orders', { imports: [], exports: [] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders');

    await registryContext.run(r, async () => {
      // SUB-035: invalid name format
      expect(() => SubModule('InvalidName')).toThrow(/Invalid submodule name/);

      // SUB-026: SubModule outside <module>/submodules/<name> throws SUBMODULE_OUTSIDE_FOLDER
      await expect(
        import(pathToFileURL(path.join(outsideDir, 'index.ts')).href + `?t=${Date.now()}`),
      ).rejects.toMatchObject({ code: 'SUBMODULE_OUTSIDE_FOLDER' });
    });
  });

  it('SUB-055 / SUB-055b: SubModule cannot import parent index via relative path or @modules/<parent> in runtime and check', async () => {
    const { createRegistry } = await import('../../src/core/registry.js');
    const { runValidations } = await import('../../src/bootstrap/steps/step-07-validations.js');
    const { createLogger } = await import('../../src/core/logger.js');

    const root = makeTmpDir();
    const ordersDir = path.join(root, 'src', 'orders');
    const subDir = path.join(ordersDir, 'submodules', 'alpha');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Module } from '@kerith/core';\nexport const OrderRoot = 1;\nModule('orders');\n");
    fs.writeFileSync(path.join(subDir, 'index.ts'), "import { OrderRoot } from '@modules/orders';\nexport const x = OrderRoot;\n");

    const registry = createRegistry();
    registry.registerModule('orders', { imports: [], exports: ['OrderRoot'] }, ordersDir, path.join(ordersDir, 'index.ts'), 'id_orders');
    registry.registerSubModule({ name: 'alpha', parentModule: 'orders', path: subDir, exports: [] });

    await expect(
      runValidations({
        cwd: root,
        strict: false,
        log: createLogger(() => {}, 'warn'),
        registry,
        config: { strict: false, resolvedAliases: new Map(), nits: { mode: 'off' } } as any,
        allModules: registry.getAllModules(),
        allProjectFiles: [path.join(ordersDir, 'index.ts'), path.join(subDir, 'index.ts')],
      } as any),
    ).rejects.toMatchObject({ code: 'RELATIVE_BOUNDARY_VIOLATION' });

    const graph: any = {
      domains: [],
      modules: [
        {
          name: 'orders',
          dirPath: ordersDir,
          indexPath: path.join(ordersDir, 'index.ts'),
          declaredImports: [],
          declaredExports: ['OrderRoot'],
          actualImports: [],
          internalIdentifiers: [],
        },
      ],
      submodules: [
        {
          name: 'alpha',
          parentModule: 'orders',
          dirPath: subDir,
          indexPath: path.join(subDir, 'index.ts'),
          declaredImports: [],
          actualImports: [{ specifier: '@modules/orders', file: path.join(subDir, 'index.ts'), line: 1 }],
          internalIdentifiers: [],
        },
      ],
    };

    const checkViolations = detectViolations(graph, root);
    expect(checkViolations.some((v) => v.type === 'relative-boundary-violation' && v.module === 'alpha')).toBe(true);
  });

  it('SUB-056 / SUB-057: allows relative sibling imports without boundary error and detects sibling cycles as CIRCULAR_DEPENDENCY', async () => {
    const { runQualityRules } = await import('../../src/cli/lib/rules-engine.js');
    const { DEFAULT_QUALITY_RULES } = await import('../../src/config/rules.types.js');
    const { detectRelativeBoundaryViolations } = await import('../../src/cli/lib/violations.js');

    const root = makeTmpDir();
    const ordersDir = path.join(root, 'src', 'orders');
    const alphaDir = path.join(ordersDir, 'submodules', 'alpha');
    const betaDir = path.join(ordersDir, 'submodules', 'beta');
    fs.mkdirSync(alphaDir, { recursive: true });
    fs.mkdirSync(betaDir, { recursive: true });

    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('orders');\n");
    fs.writeFileSync(path.join(alphaDir, 'index.ts'), "import { SubModule } from '@kerith/core';\nimport { B } from '../beta/index.js';\nSubModule('alpha');\nexport const A = B;\n");
    fs.writeFileSync(path.join(betaDir, 'index.ts'), "import { SubModule } from '@kerith/core';\nimport { A } from '../alpha/index.js';\nSubModule('beta');\nexport const B = A;\n");

    const graph: any = {
      domains: [],
      modules: [
        {
          name: 'orders',
          dirPath: ordersDir,
          indexPath: path.join(ordersDir, 'index.ts'),
          declaredImports: [],
          declaredExports: [],
          actualImports: [],
          internalIdentifiers: ['OrdersService'],
        },
      ],
      submodules: [
        {
          name: 'alpha',
          parentModule: 'orders',
          dirPath: alphaDir,
          indexPath: path.join(alphaDir, 'index.ts'),
          declaredImports: [],
          actualImports: [{ specifier: '../beta/index.js', file: path.join(alphaDir, 'index.ts'), line: 2 }],
          internalIdentifiers: [],
        },
        {
          name: 'beta',
          parentModule: 'orders',
          dirPath: betaDir,
          indexPath: path.join(betaDir, 'index.ts'),
          declaredImports: [],
          actualImports: [{ specifier: '../alpha/index.js', file: path.join(betaDir, 'index.ts'), line: 2 }],
          internalIdentifiers: [],
        },
      ],
    };

    // SUB-056: relative sibling imports stay inside parent module boundary
    expect(detectRelativeBoundaryViolations(graph, root)).toHaveLength(0);

    // SUB-056: sibling cycle produces CIRCULAR_DEPENDENCY in check rules engine
    const quality = runQualityRules(graph, DEFAULT_QUALITY_RULES);
    const circular = quality.filter((v) => v.type === 'circular-dependency');
    expect(circular.length).toBeGreaterThanOrEqual(1);
    expect(circular[0].severity).toBe('error');
  });

  it('SUB-059b: scanner checks full ancestor chain and throws SUBMODULE_NESTED for deeply nested submodules', async () => {
    const { scanFromConfig } = await import('../../src/bootstrap/scanner.js');

    const root = makeTmpDir();
    const ordersDir = path.join(root, 'src', 'orders');
    const alphaDir = path.join(ordersDir, 'submodules', 'alpha');
    const nestedDeepDir = path.join(alphaDir, 'nested', 'submodules', 'deep');
    fs.mkdirSync(nestedDeepDir, { recursive: true });

    fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('orders');\n");
    fs.writeFileSync(path.join(alphaDir, 'index.ts'), "import { SubModule } from '@kerith/core';\nSubModule('alpha');\n");
    fs.writeFileSync(path.join(nestedDeepDir, 'index.ts'), "import { SubModule } from '@kerith/core';\nSubModule('deep');\n");

    await expect(scanFromConfig({ origin: 'src' }, root)).rejects.toMatchObject({
      code: 'SUBMODULE_NESTED',
    });
  });

  it('SUB-072: check emits SUBMODULE_STALE_IDENTITY warning when a SubModule folder has a pre-existing .kerith file', () => {
    const root = makeTmpDir();
    const ordersDir = path.join(root, 'src', 'orders');
    const alphaDir = path.join(ordersDir, 'submodules', 'alpha');
    fs.mkdirSync(alphaDir, { recursive: true });
    fs.writeFileSync(path.join(alphaDir, '.kerith'), '{"id":"mod_stale"}\n');

    const graph: any = {
      domains: [],
      modules: [
        {
          name: 'orders',
          dirPath: ordersDir,
          indexPath: path.join(ordersDir, 'index.ts'),
          declaredImports: [],
          declaredExports: [],
          actualImports: [],
          internalIdentifiers: [],
        },
      ],
      submodules: [
        {
          name: 'alpha',
          parentModule: 'orders',
          dirPath: alphaDir,
          indexPath: path.join(alphaDir, 'index.ts'),
          declaredImports: [],
          actualImports: [],
          internalIdentifiers: [],
        },
      ],
    };

    const violations = detectViolations(graph, root);
    const stale = violations.filter((v) => v.type === 'submodule-stale-identity');
    expect(stale).toHaveLength(1);
    expect(stale[0].severity).toBe('warn');
    expect(stale[0].module).toBe('alpha');
  });

  it('R009 / R345 / R421: rejects Domain+Module in same index (INVALID_DECLARATION), counts @<domain> facade fan-in, and validates outside-module imports', async () => {
    const { scanFromConfig } = await import('../../src/bootstrap/scanner.js');
    const { detectCouplingWarnings } = await import('../../src/cli/lib/violations.js');

    // R009: Domain() + Module() in same index throws INVALID_DECLARATION
    const root = makeTmpDir();
    const bothDir = path.join(root, 'src', 'billing');
    fs.mkdirSync(bothDir, { recursive: true });
    fs.writeFileSync(
      path.join(bothDir, 'index.ts'),
      "import { Domain, Module } from '@kerith/core';\nDomain('billing');\nModule('billing');\n",
    );
    await expect(scanFromConfig({ origin: 'src' }, root)).rejects.toMatchObject({
      code: 'INVALID_DECLARATION',
    });

    // R345: @<domain> facade counts toward domain facade fanInMap, not internal modules
    const couplingGraph: any = {
      domains: [{ name: 'billing', dirPath: '/app/src/billing', indexPath: '/app/src/billing/index.ts', declaredExports: ['Pay'] }],
      submodules: [],
      modules: [
        { name: 'invoices', domain: 'billing', dirPath: '/app/src/billing/invoices', indexPath: '/app/src/billing/invoices/index.ts', declaredImports: [], declaredExports: ['Pay'], actualImports: [], internalIdentifiers: [] },
        { name: 'orders', domain: 'shipping', dirPath: '/app/src/shipping/orders', indexPath: '/app/src/shipping/orders/index.ts', declaredImports: ['@billing'], declaredExports: [], actualImports: [], internalIdentifiers: [] },
        { name: 'users', dirPath: '/app/src/users', indexPath: '/app/src/users/index.ts', declaredImports: ['@billing'], declaredExports: [], actualImports: [], internalIdentifiers: [] },
      ],
    };
    const { fanInMap, warnings } = detectCouplingWarnings(couplingGraph, {
      coupling: { fanOut: { threshold: 5 }, fanIn: { threshold: 1 } },
    });
    expect(fanInMap.get('@billing')).toEqual(['shipping/orders', 'users']);
    expect(fanInMap.get('billing/invoices')).toEqual([]);
    expect(warnings.some((w) => w.module === '@billing' && w.type === 'fan-in-high')).toBe(true);

    // R421: outside-module code (src/server.ts) cannot bypass @<domain> or import module internals
    const appRoot = makeTmpDir();
    const billingDir = path.join(appRoot, 'src', 'billing');
    const invDir = path.join(billingDir, 'invoices');
    const flatDir = path.join(appRoot, 'src', 'health');
    fs.mkdirSync(invDir, { recursive: true });
    fs.mkdirSync(flatDir, { recursive: true });
    fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['Inv'] });\nexport { Inv } from '@modules/invoices';\n");
    fs.writeFileSync(path.join(invDir, 'index.ts'), "import { Module } from '@kerith/core';\nexport const Inv = 1;\nModule('invoices', { exports: ['Inv'] });\n");
    fs.writeFileSync(path.join(flatDir, 'index.ts'), "import { Module } from '@kerith/core';\nexport const ok = true;\nModule('health', { exports: ['ok'] });\n");
    fs.writeFileSync(path.join(flatDir, 'internal.ts'), 'export const priv = 1;\n');
    fs.writeFileSync(
      path.join(appRoot, 'src', 'server.ts'),
      [
        "import { ok } from '@modules/health';",
        "import { Inv } from '@modules/invoices';",
        "import { priv } from './health/internal.js';",
        "export const run = () => [ok, Inv, priv];",
      ].join('\n'),
    );

    const r421Graph: any = {
      domains: [{ name: 'billing', dirPath: billingDir, indexPath: path.join(billingDir, 'index.ts'), declaredExports: ['Inv'] }],
      submodules: [],
      modules: [
        { name: 'invoices', domain: 'billing', dirPath: invDir, indexPath: path.join(invDir, 'index.ts'), declaredImports: [], declaredExports: ['Inv'], actualImports: [], internalIdentifiers: [] },
        { name: 'health', dirPath: flatDir, indexPath: path.join(flatDir, 'index.ts'), declaredImports: [], declaredExports: ['ok'], actualImports: [], internalIdentifiers: [] },
      ],
    };
    const r421Violations = detectViolations(r421Graph, appRoot);
    expect(r421Violations.some((v) => v.type === 'domain-boundary-violation')).toBe(true);
    expect(r421Violations.some((v) => v.type === 'private-import')).toBe(true);
  });
});
