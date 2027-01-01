import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync, execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
  computeDistPath,
  generateAliasTable,
  readAliasTableFile,
  writeAliasTableFile,
} from '../../src/bootstrap/alias-table.js';
import { generatePreloadFile } from '../../src/cli/lib/preload-generator.js';
import {
  initPreloadVirtualAliases,
  registerVirtualAliasHooks,
  isVirtualAliasHookRegistered,
  clearVirtualAliasHooks,
} from '../../src/preload/preload-hook.js';
import { getAliasRuntime, _resetAliasRuntime } from '../../src/aliases/runtime.js';
import { KERITH_VERSION } from '../../src/bootstrap/version.js';

describe('7.3 Preload and Top-Level Alias Channel', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-preload-test-'));
    _resetAliasRuntime();
    clearVirtualAliasHooks();
    delete process.env.NODE_ENV;
  });

  afterEach(() => {
    _resetAliasRuntime();
    clearVirtualAliasHooks();
    delete process.env.NODE_ENV;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  describe('src → dist mapping (computeDistPath & generateAliasTable)', () => {
    it('maps non-trivial rootDir correctly: rootDir/config/app.ts -> outDir/config/app.js', () => {
      const srcFile = path.join(tmpDir, 'src', 'backend', 'config', 'app.ts');
      const outDir = path.join(tmpDir, 'dist');
      const rootDir = path.join(tmpDir, 'src', 'backend');

      const dist = computeDistPath(srcFile, outDir, rootDir, undefined, tmpDir);
      const expected = path.join(outDir, 'config', 'app.js').replace(/\\/g, '/');
      expect(dist).toBe(expected);
    });

    it('converts .mts to .mjs and .cts to .cjs', () => {
      const srcMts = path.join(tmpDir, 'src', 'client', 'db.mts');
      const srcCts = path.join(tmpDir, 'src', 'client', 'cache.cts');
      const outDir = path.join(tmpDir, 'dist');
      const originPath = path.join(tmpDir, 'src');

      const distMts = computeDistPath(srcMts, outDir, undefined, originPath, tmpDir);
      const distCts = computeDistPath(srcCts, outDir, undefined, originPath, tmpDir);

      expect(distMts).toBe(path.join(outDir, 'client', 'db.mjs').replace(/\\/g, '/'));
      expect(distCts).toBe(path.join(outDir, 'client', 'cache.cjs').replace(/\\/g, '/'));
    });

    it('maps aliases to emitted files with a non-trivial rootDir and .mts source', async () => {
      fs.writeFileSync(
        path.join(tmpDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            rootDir: './src/backend',
            outDir: './dist',
            strict: true,
            skipLibCheck: true,
          },
          include: ['src/backend/**/*'],
        }),
      );
      fs.mkdirSync(path.join(tmpDir, 'src', 'backend'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, 'src', 'backend', 'kerith-identifiers.d.ts'),
        `declare module '@kerith/identifiers' {
  export function Config(name: string, factory: () => unknown): void;
  export function Client(name: string, factory: () => unknown): void;
}
`,
      );
      const tsConfigDir = path.join(tmpDir, 'src', 'backend', 'config');
      const mtsDir = path.join(tmpDir, 'src', 'backend', 'client');
      fs.mkdirSync(tsConfigDir, { recursive: true });
      fs.mkdirSync(mtsDir, { recursive: true });
      fs.writeFileSync(
        path.join(tsConfigDir, 'app.config.ts'),
        `import { Config } from '@kerith/identifiers';
Config('app', () => ({ port: 3000 }));
`,
      );
      fs.writeFileSync(
        path.join(mtsDir, 'db.client.mts'),
        `import { Client } from '@kerith/identifiers';
Client('db', () => ({ connected: true }));
`,
      );

      const tsconfigPath = path.join(tmpDir, 'tsconfig.json');
      const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
      expect(configFile.error).toBeUndefined();
      const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, tmpDir);
      const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
      const emitResult = program.emit();
      const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitResult.diagnostics]
        .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);

      expect(
        diagnostics.map((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
        ),
      ).toEqual([]);
      expect(emitResult.emitSkipped).toBe(false);

      const tableFile = await generateAliasTable({
        cwd: tmpDir,
        originPath: path.join(tmpDir, 'src'),
      });
      const configEntry = tableFile.entries['config/app'];
      const clientEntry = tableFile.entries['client/db'];
      if (!configEntry?.dist || !clientEntry?.dist) {
        throw new Error('Expected compiled alias paths for both declarations.');
      }

      expect(configEntry.dist).toBe(
        path.join(tmpDir, 'dist', 'config', 'app.config.js').replace(/\\/g, '/'),
      );
      expect(clientEntry.dist).toBe(
        path.join(tmpDir, 'dist', 'client', 'db.client.mjs').replace(/\\/g, '/'),
      );
      expect(fs.existsSync(configEntry.dist)).toBe(true);
      expect(fs.existsSync(clientEntry.dist)).toBe(true);
    });

    it('omits dist when tsconfig has no outDir (bundler build)', async () => {
      // Create tsconfig without outDir
      fs.writeFileSync(
        path.join(tmpDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
          },
        }),
      );

      const srcDir = path.join(tmpDir, 'src', 'config');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(
        path.join(srcDir, 'app.config.ts'),
        `import { Config } from '@kerith/app';\nexport default Config('app', () => ({ port: 3000 }));\n`,
      );

      const tableFile = await generateAliasTable({
        cwd: tmpDir,
        originPath: path.join(tmpDir, 'src'),
      });

      expect(tableFile.entries['config/app']).toBeDefined();
      expect(tableFile.entries['config/app'].src).toBeDefined();
      expect(tableFile.entries['config/app'].dist).toBeUndefined();
    });
  });

  describe('generatePreloadFile() with aliasTable', () => {
    it('emits aliasTable inside preload.js and writes .kerith/alias-table.json', async () => {
      // Create tsconfig with outDir
      fs.writeFileSync(
        path.join(tmpDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            outDir: './dist',
            rootDir: './src',
          },
        }),
      );

      const srcDir = path.join(tmpDir, 'src', 'config');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(
        path.join(srcDir, 'app.config.ts'),
        `import { Config } from '@kerith/app';\nexport default Config('app', () => ({ port: 3000 }));\n`,
      );

      const mockConfig: any = {
        origin: 'src',
        aliases: {},
      };

      const preloadContent = await generatePreloadFile(mockConfig, KERITH_VERSION, tmpDir);

      // Verify preload.js embeds aliasTable
      expect(preloadContent).toContain('aliasTable: {');
      expect(preloadContent).toContain('"config/app"');
      expect(preloadContent).toContain('app.config.ts');
      expect(preloadContent).toContain('app.config.js');

      // Verify initPreloadVirtualAliases is imported and called
      expect(preloadContent).toContain('initPreloadVirtualAliases');
      expect(preloadContent).toContain(
        'initPreloadVirtualAliases(KERITH_PRELOAD_CONFIG.aliasTable, resolve(__dirname, \'..\'), KERITH_PRELOAD_CONFIG._version);',
      );

      // Verify .kerith/alias-table.json was written
      const tableOnDisk = readAliasTableFile(tmpDir);
      expect(tableOnDisk).not.toBeNull();
      expect(tableOnDisk?.version).toBe(KERITH_VERSION);
      expect(tableOnDisk?.entries['config/app']).toBeDefined();

      // Verify generated preload passes node --check
      const tmpPreloadFile = path.join(tmpDir, 'test-preload.mjs');
      fs.writeFileSync(tmpPreloadFile, preloadContent, 'utf8');
      expect(() => {
        execSync(`node --check "${tmpPreloadFile}"`, { stdio: 'pipe' });
      }).not.toThrow();
    });
  });

  describe('initPreloadVirtualAliases runtime behavior', () => {
    it('populates runtime table with src in development mode', () => {
      const aliasTable = {
        'config/app': {
          src: '/abs/src/config/app.ts',
          dist: '/abs/dist/config/app.js',
          deps: [],
        },
      };

      initPreloadVirtualAliases(aliasTable, tmpDir, KERITH_VERSION);

      const runtime = getAliasRuntime();
      expect(runtime.table.has('config/app')).toBe(true);
      expect(runtime.table.get('config/app')).toContain('/abs/src/config/app.ts');
      expect(isVirtualAliasHookRegistered()).toBe(true);
    });

    it('populates runtime table with dist in production mode', () => {
      process.env.NODE_ENV = 'production';
      const aliasTable = {
        'client/db': {
          src: '/abs/src/client/db.ts',
          dist: '/abs/dist/client/db.js',
          deps: [],
        },
      };

      initPreloadVirtualAliases(aliasTable, tmpDir, KERITH_VERSION);

      const runtime = getAliasRuntime();
      expect(runtime.table.has('client/db')).toBe(true);
      expect(runtime.table.get('client/db')).toContain('/abs/dist/client/db.js');
    });

    it('throws ALIAS_NOT_FOUND when dist is requested in production but entry lacks dist', () => {
      process.env.NODE_ENV = 'production';
      const aliasTable = {
        'client/db': {
          src: '/abs/src/client/db.ts',
          deps: [],
        },
      };

      try {
        initPreloadVirtualAliases(aliasTable, tmpDir, KERITH_VERSION);
        expect.unreachable('Should have thrown ALIAS_NOT_FOUND');
      } catch (err: any) {
        expect(err.code).toBe('ALIAS_NOT_FOUND');
        expect(err.message).toContain('has no compiled "dist" entry');
      }
    });

    it('warns when preload version mismatches KERITH_VERSION', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      initPreloadVirtualAliases({}, tmpDir, '1.4.0');

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Pre-loader version mismatch'),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('kerith sync-preload'),
      );

      warnSpy.mockRestore();
    });
  });

  describe('registerVirtualAliasHooks idempotency', () => {
    it('does not re-register if already registered by preload', () => {
      expect(isVirtualAliasHookRegistered()).toBe(false);

      registerVirtualAliasHooks();
      expect(isVirtualAliasHookRegistered()).toBe(true);

      // Second call (as by createApp) is idempotent
      registerVirtualAliasHooks();
      expect(isVirtualAliasHookRegistered()).toBe(true);
    });

    it('deregisters hooks when resolveAliases is false', () => {
      registerVirtualAliasHooks();
      expect(isVirtualAliasHookRegistered()).toBe(true);

      registerVirtualAliasHooks({ resolveAliases: false });
      expect(isVirtualAliasHookRegistered()).toBe(false);
    });
  });

  describe('Top-level import before createApp & independence from activateAliasResolver', () => {
    it('gives virtual aliases precedence over a registered user-alias hook', () => {
      const physicalFile = path.join(tmpDir, 'src', 'config', 'app.js');
      fs.mkdirSync(path.dirname(physicalFile), { recursive: true });
      fs.writeFileSync(physicalFile, `export default { source: 'physical' };`);

      const preloadHookUrl = pathToFileURL(
        path.resolve(import.meta.dirname, '../../dist/preload/preload-hook.js'),
      ).href;
      const runtimeUrl = pathToFileURL(
        path.resolve(import.meta.dirname, '../../dist/internal/index.js'),
      ).href;
      const script = `
import { registerHooks } from 'node:module';
import { initPreloadVirtualAliases } from ${JSON.stringify(preloadHookUrl)};
import { getAliasRuntime } from ${JSON.stringify(runtimeUrl)};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@config/app') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(physicalFile).href)} };
    }
    return nextResolve(specifier, context);
  },
});

const runtime = getAliasRuntime();
runtime.declare({
  prefix: 'config',
  name: 'app',
  filePath: ${JSON.stringify(physicalFile)},
  factory: () => ({ source: 'virtual' }),
});
initPreloadVirtualAliases(
  { 'config/app': { src: ${JSON.stringify(physicalFile)}, deps: [] } },
  ${JSON.stringify(tmpDir)},
  ${JSON.stringify(KERITH_VERSION)},
);
const imported = await import('@config/app');
console.log(JSON.stringify(imported.default));
`;

      const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: tmpDir,
        encoding: 'utf8',
      });

      expect(stdout.trim()).toBe('{"source":"virtual"}');
    });

    it('allows alias resolution before createApp runs and remains functional after activateAliasResolver', async () => {
      // 1. Simulate declaring file
      const configFile = path.join(tmpDir, 'app.config.ts');
      fs.writeFileSync(configFile, 'export default {};');

      const runtime = getAliasRuntime();
      runtime.registerTableEntry('config/app', configFile);

      // Declare factory simulating what the file does when evaluated
      runtime.declare({
        prefix: 'config',
        name: 'app',
        filePath: configFile,
        factory: () => ({ env: 'test', port: 8080 }),
      });

      // 2. Preload initializes virtual hooks
      initPreloadVirtualAliases(
        {
          'config/app': {
            src: configFile,
            deps: [],
          },
        },
        tmpDir,
        KERITH_VERSION,
      );

      expect(isVirtualAliasHookRegistered()).toBe(true);

      // 3. Top-level import before createApp: runtime.get('config/app') works!
      const configInstance = await runtime.get('config/app');
      expect(configInstance).toEqual({ env: 'test', port: 8080 });

      // 4. Verify activateAliasResolver when preloaded === true does not disrupt virtual hooks
      globalThis.__KERITH_PRELOAD_CONFIG__ = {
        modulesDir: tmpDir,
        aliases: {},
        preloaded: true,
        _version: KERITH_VERSION,
      };

      const { activateAliasResolver } = await import('../../src/aliases/resolver.js');
      const fakeLog: any = { debug: vi.fn(), warn: vi.fn() };

      await activateAliasResolver({}, {}, fakeLog);
      expect(fakeLog.debug).toHaveBeenCalledWith(
        expect.stringContaining('ESM alias hook skipped (handled by pre-loader)'),
        expect.anything(),
      );

      // 5. Virtual alias hooks continue to work seamlessly from live runtime.table
      const resolvedAgain = await runtime.get('config/app');
      expect(resolvedAgain).toEqual({ env: 'test', port: 8080 });

      delete (globalThis as any).__KERITH_PRELOAD_CONFIG__;
    });

    it('executes a real native Node.js top-level ESM import via --import ./.kerith/preload.mjs', () => {
      const coreDistIndex = path.resolve(import.meta.dirname, '../../dist/internal/index.js');
      const preloadHookDist = path.resolve(import.meta.dirname, '../../dist/preload/preload-hook.js');

      // Create declaring file that declares config/app on evaluation
      const srcConfigDir = path.join(tmpDir, 'src', 'config');
      fs.mkdirSync(srcConfigDir, { recursive: true });
      const configFilePath = path.join(srcConfigDir, 'app.config.js');
      fs.writeFileSync(
        configFilePath,
        `import { getAliasRuntime } from '${pathToFileURL(coreDistIndex).href}';
getAliasRuntime().declare({
  prefix: 'config',
  name: 'app',
  filePath: ${JSON.stringify(configFilePath)},
  factory: () => ({ port: 3000, ok: true }),
});
`,
      );

      // Create .kerith/preload.mjs using built preload-hook
      const kerithDir = path.join(tmpDir, '.kerith');
      fs.mkdirSync(kerithDir, { recursive: true });

      const aliasTableJson = {
        'config/app': {
          src: configFilePath,
          deps: [],
        },
      };

      const preloadMjsContent = `
import { registerHooks } from 'node:module';
import { createResolveHook, initPreloadVirtualAliases } from '${pathToFileURL(preloadHookDist).href}';

const KERITH_PRELOAD_CONFIG = {
  modulesDir: ${JSON.stringify(tmpDir)},
  aliases: {},
  aliasTable: ${JSON.stringify(aliasTableJson)},
  preloaded: true,
  _version: '${KERITH_VERSION}',
};

globalThis.__KERITH_PRELOAD_CONFIG__ = KERITH_PRELOAD_CONFIG;

registerHooks({
  resolve: createResolveHook(KERITH_PRELOAD_CONFIG.aliases),
});

initPreloadVirtualAliases(KERITH_PRELOAD_CONFIG.aliasTable, ${JSON.stringify(tmpDir)}, KERITH_PRELOAD_CONFIG._version);
`;
      const preloadMjsPath = path.join(kerithDir, 'preload.mjs');
      fs.writeFileSync(preloadMjsPath, preloadMjsContent, 'utf8');

      // Run real native node subprocess importing @config/app before any createApp()
      const execScript = `import cfg from '@config/app'; console.log('REAL_TOP_LEVEL:' + JSON.stringify(cfg));`;

      const stdout = execSync(
        `"${process.execPath}" --import "${pathToFileURL(preloadMjsPath).href}" -e "${execScript}"`,
        {
          cwd: tmpDir,
          encoding: 'utf8',
        },
      );

      expect(stdout).toContain('REAL_TOP_LEVEL:{"port":3000,"ok":true}');
    });

    it('loads a client alias before its declaration evaluates and resolves its top-level config import', () => {
      const coreDistIndex = path.resolve(import.meta.dirname, '../../dist/internal/index.js');
      const preloadHookDist = path.resolve(import.meta.dirname, '../../dist/preload/preload-hook.js');
      const configFilePath = path.join(tmpDir, 'src', 'config', 'database.config.mjs');
      const clientFilePath = path.join(tmpDir, 'src', 'client', 'db.client.mjs');

      fs.mkdirSync(path.dirname(configFilePath), { recursive: true });
      fs.mkdirSync(path.dirname(clientFilePath), { recursive: true });
      fs.writeFileSync(
        configFilePath,
        `import { getAliasRuntime } from '${pathToFileURL(coreDistIndex).href}';
getAliasRuntime().declare({
  prefix: 'config',
  name: 'database',
  filePath: import.meta.url,
  factory: () => ({ url: 'postgres://preloaded' }),
});
`,
      );
      fs.writeFileSync(
        clientFilePath,
        `import { getAliasRuntime } from '${pathToFileURL(coreDistIndex).href}';
import database from '@config/database';
getAliasRuntime().declare({
  prefix: 'client',
  name: 'db',
  filePath: import.meta.url,
  factory: () => ({ url: database.url }),
});
`,
      );

      const aliasTable = {
        'config/database': { src: configFilePath, deps: [] },
        'client/db': { src: clientFilePath, deps: ['config/database'] },
      };
      const preloadPath = path.join(tmpDir, 'preload.mjs');
      fs.writeFileSync(
        preloadPath,
        `import { initPreloadVirtualAliases } from '${pathToFileURL(preloadHookDist).href}';
initPreloadVirtualAliases(${JSON.stringify(aliasTable)}, ${JSON.stringify(tmpDir)}, '${KERITH_VERSION}');
`,
      );

      const stdout = execFileSync(
        process.execPath,
        [
          '--import',
          pathToFileURL(preloadPath).href,
          '--input-type=module',
          '-e',
          `import db from '@client/db'; console.log('CLIENT_DB:' + db.url);`,
        ],
        { cwd: tmpDir, encoding: 'utf8', timeout: 5000 },
      );

      expect(stdout.trim()).toBe('CLIENT_DB:postgres://preloaded');
    });

    it('resolves aliases from dist/server.js using the generated alias table after src is absent', () => {
      const coreDistIndex = path.resolve(import.meta.dirname, '../../dist/internal/index.js');
      const preloadHookDist = path.resolve(import.meta.dirname, '../../dist/preload/preload-hook.js');
      const sourceConfigPath = path.join(tmpDir, 'src', 'config', 'database.config.js');
      const sourceClientPath = path.join(tmpDir, 'src', 'client', 'db.client.js');
      const distConfigPath = path.join(tmpDir, 'dist', 'config', 'database.config.js');
      const distClientPath = path.join(tmpDir, 'dist', 'client', 'db.client.js');
      const distServerPath = path.join(tmpDir, 'dist', 'server.js');

      fs.mkdirSync(path.dirname(distConfigPath), { recursive: true });
      fs.mkdirSync(path.dirname(distClientPath), { recursive: true });
      fs.mkdirSync(path.dirname(distServerPath), { recursive: true });
      fs.writeFileSync(
        distConfigPath,
        `import { getAliasRuntime } from '${pathToFileURL(coreDistIndex).href}';
getAliasRuntime().declare({
  prefix: 'config',
  name: 'database',
  filePath: import.meta.url,
  factory: () => ({ url: 'postgres://dist' }),
});
`,
      );
      fs.writeFileSync(
        distClientPath,
        `import { getAliasRuntime } from '${pathToFileURL(coreDistIndex).href}';
import database from '@config/database';
getAliasRuntime().declare({
  prefix: 'client',
  name: 'db',
  filePath: import.meta.url,
  factory: () => ({ url: database.url }),
});
`,
      );
      fs.writeFileSync(
        distServerPath,
        `import db from '@client/db';
console.log('DIST_DB:' + db.url);
`,
      );

      writeAliasTableFile(tmpDir, {
        version: KERITH_VERSION,
        entries: {
          'config/database': { src: sourceConfigPath, dist: distConfigPath, deps: [] },
          'client/db': {
            src: sourceClientPath,
            dist: distClientPath,
            deps: ['config/database'],
          },
        },
      });

      const aliasTablePath = path.join(tmpDir, '.kerith', 'alias-table.json');
      const preloadPath = path.join(tmpDir, '.kerith', 'preload.mjs');
      fs.writeFileSync(
        preloadPath,
        `import { readFileSync } from 'node:fs';
import { initPreloadVirtualAliases } from '${pathToFileURL(preloadHookDist).href}';
const table = JSON.parse(readFileSync(new URL('./alias-table.json', import.meta.url), 'utf8'));
initPreloadVirtualAliases(table.entries, ${JSON.stringify(tmpDir)}, table.version);
`,
      );

      expect(fs.existsSync(aliasTablePath)).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'src'))).toBe(false);
      const stdout = execFileSync(
        process.execPath,
        ['--import', pathToFileURL(preloadPath).href, distServerPath],
        { cwd: tmpDir, encoding: 'utf8', timeout: 5000 },
      );

      expect(stdout.trim()).toBe('DIST_DB:postgres://dist');
    });
  });
});
