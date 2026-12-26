import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const appNodeModules = path.resolve(testDirectory, '../../node_modules');
const coreCli = path.resolve(testDirectory, '../../../core/dist/cli/index.js');
const appSourceUrl = pathToFileURL(path.resolve(testDirectory, '../../src/index.ts')).href;
const tempDirectories: string[] = [];

const aliasIdentifiers = [
  { prefix: 'client', identifier: 'Client' },
  { prefix: 'config', identifier: 'Config' },
  { prefix: 'store', identifier: 'Store' },
  { prefix: 'provider', identifier: 'Provider' },
  { prefix: 'adapter', identifier: 'Adapter' },
] as const;

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function createProject(): string {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-alias-acceptance-'));
  tempDirectories.push(cwd);
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ type: 'module' }));
  fs.writeFileSync(
    path.join(cwd, 'kerith.config.js'),
    `export default { origin: 'src', strict: false };`,
  );
  fs.symlinkSync(appNodeModules, path.join(cwd, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(cwd, 'src', 'infrastructure'), { recursive: true });
  syncPreload(cwd);
  return cwd;
}

function syncPreload(cwd: string): void {
  execFileSync(process.execPath, [coreCli, 'sync-preload', '--silent'], {
    cwd,
    stdio: 'pipe',
    timeout: 10_000,
  });
}

function runWithPreload(cwd: string, entrypoint: string): string {
  return execFileSync(
    process.execPath,
    ['--import', 'tsx', '--import', './.kerith/preload.js', entrypoint],
    { cwd, encoding: 'utf8', timeout: 15_000 },
  );
}

describe.each(aliasIdentifiers)('$identifier alias ESM contract', ({ prefix, identifier }) => {
  it('resolves an unexported async factory before createApp and memoizes its instance', () => {
    const cwd = createProject();
    const aliasName = `service${prefix}`;
    const key = `${prefix}/${aliasName}`;
    const declarationFile = path.join(
      cwd,
      'src',
      'infrastructure',
      `${aliasName}.${prefix}.ts`,
    );
    fs.writeFileSync(
      declarationFile,
      `import { ${identifier} } from '@kerith/identifiers';
globalThis.__aliasFactoryCalls = 0;
const instance = { key: ${JSON.stringify(key)} };
${identifier}(${JSON.stringify(aliasName)}, async () => {
  globalThis.__aliasFactoryCalls += 1;
  return instance;
});
`,
    );
    syncPreload(cwd);

    const entrypoint = path.join(cwd, 'server.mjs');
    fs.writeFileSync(
      entrypoint,
      `import service from ${JSON.stringify(`@${key}`)};
import { createApp } from ${JSON.stringify(appSourceUrl)};
import { getAliasRuntime } from '@kerith/core/internal';
const again = await import(${JSON.stringify(`@${key}`)});
await createApp();
console.log(JSON.stringify({
  key: service.key,
  same: service === again.default,
  calls: globalThis.__aliasFactoryCalls,
  runtimeSame: service === await getAliasRuntime().get(${JSON.stringify(key)}),
}));
`,
    );

    const output = runWithPreload(cwd, entrypoint);
    // eslint-disable-next-line no-control-regex
    const cleanOutput = output.replace(/\u001b\[[0-9;]*m/g, '');
    const jsonStart = cleanOutput.lastIndexOf('{"key":');
    expect(jsonStart, cleanOutput).toBeGreaterThanOrEqual(0);
    const result = JSON.parse(cleanOutput.slice(jsonStart).split(/\r?\n/, 1)[0]!);
    expect(result).toEqual({
      key,
      same: true,
      calls: 1,
      runtimeSame: true,
    });
  });
});

describe('alias channel lifecycle across all identifiers', () => {
    it('resolves eager aliases, defers lazy factories, resolves config dependencies, and disposes in LIFO order', () => {
      const cwd = createProject();
      const eagerKeys: string[] = [];
      const lazyKeys: string[] = [];
      const imports: string[] = [];

      for (const { prefix, identifier } of aliasIdentifiers) {
        for (const mode of ['eager', 'lazy'] as const) {
          const aliasName = `${mode}${prefix}`;
          const key = `${prefix}/${aliasName}`;
          (mode === 'eager' ? eagerKeys : lazyKeys).push(key);

          const declarationFile = path.join(
            cwd,
            'src',
            'infrastructure',
            `${aliasName}.${prefix}.ts`,
          );
          const configImport =
            key === 'client/eagerclient' ? `import database from '@config/database';\n` : '';
          const factoryValue =
            key === 'client/eagerclient'
              ? `{ key: ${JSON.stringify(key)}, database: database.url }`
              : `{ key: ${JSON.stringify(key)} }`;

          fs.writeFileSync(
            declarationFile,
            `${configImport}import { ${identifier} } from '@kerith/identifiers';
  ${identifier}(${JSON.stringify(aliasName)}, async () => {
    globalThis.__aliasFactoryCalls[${JSON.stringify(key)}] =
      (globalThis.__aliasFactoryCalls[${JSON.stringify(key)}] ?? 0) + 1;
    return ${factoryValue};
  }, {
    lazy: ${mode === 'lazy'},
    dispose: () => globalThis.__aliasDisposed.push(${JSON.stringify(key)}),
  });
  `,
          );
          imports.push(`import '../../infrastructure/${aliasName}.${prefix}.js';`);
        }
      }

      const configDirectory = path.join(cwd, 'src', 'config');
      fs.mkdirSync(configDirectory, { recursive: true });
      fs.writeFileSync(
        path.join(configDirectory, 'database.config.ts'),
        `import { Config } from '@kerith/identifiers';
  Config('database', async () => {
    globalThis.__aliasFactoryCalls['config/database'] =
      (globalThis.__aliasFactoryCalls['config/database'] ?? 0) + 1;
    return { url: 'postgres://test' };
  }, {
    dispose: () => globalThis.__aliasDisposed.push('config/database'),
  });
  `,
      );
      imports.push(`import '../../config/database.config.js';`);

      const moduleDirectory = path.join(cwd, 'src', 'modules', 'boot');
      fs.mkdirSync(moduleDirectory, { recursive: true });
      fs.writeFileSync(
        path.join(moduleDirectory, 'index.ts'),
        `import { Module } from '@kerith/core';
  Module('boot');
  `,
      );
      fs.writeFileSync(
        path.join(cwd, 'kerith.config.js'),
        `export default { origin: 'src', modules: 'src/modules/*', strict: false };`,
      );
      syncPreload(cwd);

      const entrypoint = path.join(cwd, 'server.mjs');
      fs.writeFileSync(
        entrypoint,
        `import { createApp } from ${JSON.stringify(appSourceUrl)};
  import { getAliasRuntime } from '@kerith/core/internal';
  globalThis.__aliasFactoryCalls = {};
  globalThis.__aliasDisposed = [];
  ${imports.map((imp) => `await import(${imp.replace("import '../../", "'./src/").replace("';", "'")});`).join('\n  ')}
  await createApp();
  const runtime = getAliasRuntime();
  const eagerBeforeLazy = ${JSON.stringify(eagerKeys)}.map((key) => runtime.instances.has(key));
  const lazyBeforeImport = ${JSON.stringify(lazyKeys)}.map((key) => runtime.instances.has(key));
  const importResults = [];
  for (const key of ${JSON.stringify(lazyKeys)}) importResults.push(await import('@' + key));
  const resolutionOrder = [...runtime.resolutionOrder];
  const dependency = await import('@client/eagerclient');
  await importResults[0];
  await runtime.disposeAll();
  console.log(JSON.stringify({
    calls: globalThis.__aliasFactoryCalls,
    eagerBeforeLazy,
    lazyBeforeImport,
    resolutionOrder,
    disposed: globalThis.__aliasDisposed,
    dependencyUrl: dependency.default.database,
    lazyValues: importResults.map((entry) => entry.default.key),
  }));
  `,
      );

      const output = runWithPreload(cwd, entrypoint);
      // eslint-disable-next-line no-control-regex
      const cleanOutput = output.replace(/\u001b\[[0-9;]*m/g, '');
      const jsonStart = cleanOutput.lastIndexOf('{"calls":');
      expect(jsonStart, cleanOutput).toBeGreaterThanOrEqual(0);
      const result = JSON.parse(cleanOutput.slice(jsonStart).split(/\r?\n/, 1)[0]!);
      expect(result.eagerBeforeLazy).toEqual(eagerKeys.map(() => true));
      expect(result.lazyBeforeImport).toEqual(lazyKeys.map(() => false));
      expect(result.calls['client/eagerclient']).toBe(1);
      expect(result.calls['config/database']).toBe(1);
      expect(result.lazyValues).toEqual(lazyKeys);
      expect(result.disposed).toEqual([...result.resolutionOrder].reverse());
      expect(result.dependencyUrl).toBe('postgres://test');
      for (const key of [...eagerKeys, ...lazyKeys]) {
        expect(result.calls[key]).toBe(1);
      }
    });
  });

  describe('alias hook precedence after createApp', () => {
    it('keeps virtual aliases ahead of a re-registered user alias hook', () => {
      const cwd = createProject();
      const configDirectory = path.join(cwd, 'src', 'config');
      const userConfigDirectory = path.join(cwd, 'src', 'user-config');
      fs.mkdirSync(configDirectory, { recursive: true });
      fs.mkdirSync(userConfigDirectory, { recursive: true });
      fs.writeFileSync(
        path.join(configDirectory, 'app.config.ts'),
        `import { Config } from '@kerith/identifiers';
  Config('app', () => ({ source: 'virtual' }));
  `,
      );
      fs.writeFileSync(
        path.join(userConfigDirectory, 'app.js'),
        `export default { source: 'physical' };`,
      );
      fs.writeFileSync(
        path.join(cwd, 'kerith.config.js'),
        `export default {
    origin: 'src',
    strict: false,
    aliases: { '@config': './src/user-config' },
  };`,
      );
      syncPreload(cwd);

      const entrypoint = path.join(cwd, 'server.mjs');
      fs.writeFileSync(
        entrypoint,
        `import { createApp } from ${JSON.stringify(appSourceUrl)};
  import { activateAliasResolver } from '@kerith/core/internal';
  await createApp();
  globalThis.__KERITH_PRELOAD_CONFIG__.preloaded = false;
  await activateAliasResolver({}, {
    '@config': ${JSON.stringify(userConfigDirectory)},
  }, { debug() {}, info() {}, warn() {} });
  const appConfig = await import('@config/app');
  console.log('HOOK_PRECEDENCE:' + appConfig.default.source);
  `,
      );

      const output = runWithPreload(cwd, entrypoint);
      expect(output).toContain('HOOK_PRECEDENCE:virtual');
      expect(output).not.toContain('HOOK_PRECEDENCE:physical');
    });
  });

  describe('kerith dev tsx runtime', () => {
    it('resolves a top-level alias through the CLI-managed preload', () => {
      const cwd = createProject();
      fs.writeFileSync(
        path.join(cwd, 'src', 'infrastructure', 'devservice.client.ts'),
        `import { Client } from '@kerith/identifiers';
  Client('devservice', () => ({ source: 'virtual' }));
  `,
      );
      fs.writeFileSync(
        path.join(cwd, 'src', 'server.ts'),
        `import service from '@client/devservice';
  console.log('DEV_ALIAS:' + service.source);
  `,
      );

      const output = execFileSync(
        process.execPath,
        [coreCli, 'dev', '--runtime', 'tsx', 'src/server.ts'],
        { cwd, encoding: 'utf8', timeout: 10_000 },
      );

      expect(output).toContain('DEV_ALIAS:virtual');
    });

    it('resolves aliases again after a watched source change restarts the runtime', async () => {
      const cwd = createProject();
      fs.writeFileSync(
        path.join(cwd, 'src', 'infrastructure', 'devservice.client.ts'),
        `import { Client } from '@kerith/identifiers';
  Client('devservice', () => ({ source: 'virtual' }));
  `,
      );
      const serverPath = path.join(cwd, 'src', 'server.ts');
      const writeServer = (marker: string) => {
        fs.writeFileSync(
          serverPath,
          `import service from '@client/devservice';
  console.log(${JSON.stringify(marker)} + ':' + service.source);
  process.on('message', (message) => {
    if (message === 'kerith:shutdown') process.exit(0);
  });
  setInterval(() => {}, 1000);
  `,
        );
      };
      writeServer('HOT_ALIAS:initial');

      const child = spawn(
        process.execPath,
        [coreCli, 'dev', '--watch', '--runtime', 'tsx', 'src/server.ts'],
        { cwd, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let output = '';
      const appendOutput = (chunk: Buffer) => {
        output += chunk.toString();
      };
      child.stdout.on('data', appendOutput);
      child.stderr.on('data', appendOutput);

      const waitForOutput = (expected: string) =>
        new Promise<void>((resolve, reject) => {
          const checkOutput = () => {
            if (output.includes(expected)) {
              cleanup();
              resolve();
            }
          };
          const onExit = (code: number | null) => {
            cleanup();
            reject(new Error(`kerith dev exited with code ${code}. Output:\n${output}`));
          };
          const timer = setTimeout(() => {
            cleanup();
            reject(new Error(`Timed out waiting for "${expected}". Output:\n${output}`));
          }, 15_000);
          const cleanup = () => {
            clearTimeout(timer);
            child.stdout.off('data', checkOutput);
            child.stderr.off('data', checkOutput);
            child.off('exit', onExit);
          };
          child.stdout.on('data', checkOutput);
          child.stderr.on('data', checkOutput);
          child.on('exit', onExit);
          checkOutput();
        });

      try {
        await waitForOutput('HOT_ALIAS:initial:virtual');
        writeServer('HOT_ALIAS:updated');
        await waitForOutput('HOT_ALIAS:updated:virtual');
      } finally {
        child.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
          }
          child.once('exit', () => resolve());
        });
      }
    });
  });
