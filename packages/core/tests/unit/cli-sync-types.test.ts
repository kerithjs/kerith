import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { generateAliasTypes, generateModuleTypes } from '../../src/cli/commands/sync-types.js';

describe('CLI: sync-types', () => {
  let tmpDir: string;

  afterEach(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('generates ambient modules with unknown defaults and a source reference', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-'));
    const configDir = path.join(tmpDir, 'src', 'config');
    const clientDir = path.join(tmpDir, 'src', 'client');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(clientDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'app.config.ts'),
      `import { Config } from '@kerith/identifiers'; Config('app', () => ({ port: 3000 }));`,
    );
    fs.writeFileSync(
      path.join(clientDir, 'db.client.ts'),
      `import { Client } from '@kerith/identifiers'; declare const factory: () => unknown; Client('db', factory);`,
    );

    const appTypesDir = path.join(tmpDir, 'node_modules', '@kerith', 'app');
    fs.mkdirSync(appTypesDir, { recursive: true });
    fs.writeFileSync(
      path.join(appTypesDir, 'index.d.ts'),
      'export interface KerithAliasTypes {}\n',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['src/**/*'],
      }),
    );

    const count = await generateAliasTypes({ origin: 'src' }, tmpDir);
    const declarations = fs.readFileSync(
      path.join(tmpDir, '.kerith', 'types', 'aliases.d.ts'),
      'utf8',
    );
    const sourceReference = fs.readFileSync(
      path.join(tmpDir, 'src', 'kerith-env.d.ts'),
      'utf8',
    );

    expect(count).toBe(2);
    expect(declarations).toContain('declare module "@config/app"');
    expect(declarations).toContain('declare module "@client/db"');
    expect(declarations.match(/KerithAliasTypes extends Record<"config\/app", infer Explicit>/g)).toHaveLength(1);
    expect(declarations.match(/KerithAliasTypes extends Record<"client\/db", infer Explicit>/g)).toHaveLength(1);
    expect(declarations.match(/const alias: AliasType;/g)).toHaveLength(2);
    expect(sourceReference).toContain(
      '/// <reference path="../.kerith/types/aliases.d.ts" />',
    );

    fs.writeFileSync(
      path.join(tmpDir, 'src', 'kerith-identifiers.d.ts'),
      `declare module '@kerith/identifiers' {
  export function Config(name: string, factory: () => unknown): void;
  export function Client(name: string, factory: () => unknown): void;
}
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'kerith-alias-types.d.ts'),
      `import '@kerith/app';
declare module '@kerith/app' {
  interface KerithAliasTypes {
    'config/app': { port: number };
  }
}
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'consumer.ts'),
      `import appConfig from '@config/app';
import db from '@client/db';
const port: number = appConfig.port;
const fallback: string = db;
void port;
void fallback;
`,
    );
    const configFile = ts.readConfigFile(path.join(tmpDir, 'tsconfig.json'), ts.sys.readFile);
    const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, tmpDir);
    const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
    const diagnostics = ts.getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
    expect(diagnostics.some((diagnostic) => diagnostic.code === 2307)).toBe(false);
    const errors = diagnostics
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    expect(errors).toEqual(["Type 'unknown' is not assignable to type 'string'."]);
  });

  it('updates declarations idempotently and preserves custom source environment content', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-'));
    const sourceDir = path.join(tmpDir, 'src');
    const customEnvFile = path.join(sourceDir, 'kerith-env.d.ts');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(customEnvFile, '/// <reference types="node" />\n');
    const declarationFile = path.join(tmpDir, 'src', 'client', 'db.client.ts');
    fs.mkdirSync(path.dirname(declarationFile), { recursive: true });
    fs.writeFileSync(
      declarationFile,
      `import { Client } from '@kerith/identifiers'; Client('db', () => ({}));`,
    );

    await generateAliasTypes({ origin: 'src' }, tmpDir);
    const firstDeclarations = fs.readFileSync(
      path.join(tmpDir, '.kerith', 'types', 'aliases.d.ts'),
      'utf8',
    );
    const firstReference = fs.readFileSync(customEnvFile, 'utf8');

    await generateAliasTypes({ origin: 'src' }, tmpDir);

    expect(
      fs.readFileSync(path.join(tmpDir, '.kerith', 'types', 'aliases.d.ts'), 'utf8'),
    ).toBe(firstDeclarations);
    expect(fs.readFileSync(customEnvFile, 'utf8')).toBe(firstReference);
    expect(firstReference).toContain('/// <reference types="node" />');
    expect(firstReference.match(/Kerith sync-types reference/g)).toHaveLength(1);

    fs.rmSync(declarationFile);
    await generateAliasTypes({ origin: 'src' }, tmpDir);
    expect(
      fs.readFileSync(path.join(tmpDir, '.kerith', 'types', 'aliases.d.ts'), 'utf8'),
    ).not.toContain('declare module "@client/db"');
  });

  it('writes the source reference under a configured origin directory', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-'));
    fs.mkdirSync(path.join(tmpDir, 'apps', 'api'), { recursive: true });

    await generateAliasTypes({ origin: 'apps/api' }, tmpDir);

    expect(fs.existsSync(path.join(tmpDir, 'apps', 'api', 'kerith-env.d.ts'))).toBe(true);
    expect(
      fs.readFileSync(path.join(tmpDir, 'apps', 'api', 'kerith-env.d.ts'), 'utf8'),
    ).toContain('../../.kerith/types/aliases.d.ts');
  });

  it('infers imported factory return types in a project with more than 200 source files', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-large-'));
    const sourceDir = path.join(tmpDir, 'src');
    const clientDir = path.join(sourceDir, 'client');
    const typesDir = path.join(sourceDir, 'types');
    fs.mkdirSync(clientDir, { recursive: true });
    fs.mkdirSync(typesDir, { recursive: true });
    fs.writeFileSync(
      path.join(clientDir, 'db.client.ts'),
      `import { Client } from '@kerith/identifiers';
import type { Pool } from 'pg';
declare const pool: Pool;
Client('db', async () => pool);
`,
    );
    fs.writeFileSync(
      path.join(typesDir, 'pg.d.ts'),
      `declare module 'pg' {
  export interface Pool {
    query(sql: string): Promise<void>;
  }
}
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'kerith-identifiers.d.ts'),
      `declare module '@kerith/identifiers' {
  export function Client<T>(name: string, factory: () => T | Promise<T>): void;
}
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'kerith-app.d.ts'),
      `declare module '@kerith/app' {
  export interface KerithAliasTypes {}
}
`,
    );
    for (let index = 0; index < 205; index++) {
      fs.writeFileSync(
        path.join(sourceDir, `module-${index}.ts`),
        `export const module${index} = ${index};\n`,
      );
    }
    fs.writeFileSync(
      path.join(sourceDir, 'consumer.ts'),
      `import db from '@client/db';
const query: (sql: string) => Promise<void> = db.query;
void query;
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['src/**/*'],
      }),
    );

    const startedAt = performance.now();
    await generateAliasTypes({ origin: 'src' }, tmpDir);
    const elapsedMs = performance.now() - startedAt;
    const declarations = fs.readFileSync(
      path.join(tmpDir, '.kerith', 'types', 'aliases.d.ts'),
      'utf8',
    );

    expect(declarations).toContain(`declare module "@client/db"`);
    expect(declarations).toContain(`import("pg").Pool`);
    expect(elapsedMs).toBeGreaterThan(0);

    const configFile = ts.readConfigFile(path.join(tmpDir, 'tsconfig.json'), ts.sys.readFile);
    const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, tmpDir);
    expect(parsedConfig.fileNames.length).toBeGreaterThan(200);
    console.info(
      `sync-types inference benchmark: ${parsedConfig.fileNames.length} TypeScript files in ${elapsedMs.toFixed(1)} ms`,
    );
    const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
    const errors = ts.getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    expect(errors).toEqual([]);
  });

  it('falls back to unknown for local types and default imports instead of emitting unresolved names', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-fallback-'));
    const sourceDir = path.join(tmpDir, 'src');
    fs.mkdirSync(path.join(sourceDir, 'client'), { recursive: true });
    fs.mkdirSync(path.join(sourceDir, 'types'), { recursive: true });
    fs.writeFileSync(
      path.join(sourceDir, 'kerith-identifiers.d.ts'),
      `declare module '@kerith/identifiers' {
  export function Client<T>(name: string, factory: () => T | Promise<T>): void;
}
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'types', 'redis.d.ts'),
      `declare module 'redis' {
  export default class RedisClient { get(key: string): Promise<string>; }
}
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'client', 'db.client.ts'),
      `import { Client } from '@kerith/identifiers';
interface LocalPool { query(sql: string): Promise<void>; }
declare const pool: LocalPool;
Client('db', async () => pool);
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'client', 'redis.client.ts'),
      `import { Client } from '@kerith/identifiers';
import Redis from 'redis';
Client('redis', () => new Redis());
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'consumer.ts'),
      `import db from '@client/db';
import redis from '@client/redis';
const a: string = db;
const b: string = redis;
void a;
void b;
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
        },
        include: ['src/**/*'],
      }),
    );

    await generateAliasTypes({ origin: 'src' }, tmpDir);
    const declarations = fs.readFileSync(
      path.join(tmpDir, '.kerith', 'types', 'aliases.d.ts'),
      'utf8',
    );

    expect(declarations.match(/type AliasType = unknown;/g)).toHaveLength(2);
    expect(declarations).not.toContain("@kerith/app");

    const configFile = ts.readConfigFile(path.join(tmpDir, 'tsconfig.json'), ts.sys.readFile);
    const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, tmpDir);
    const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
    const errors = ts.getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    expect(errors).toEqual([
      "Type 'unknown' is not assignable to type 'string'.",
      "Type 'unknown' is not assignable to type 'string'.",
    ]);
  });

  it('falls back to unknown for types imported through relative paths', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-relative-'));
    const sourceDir = path.join(tmpDir, 'src');
    fs.mkdirSync(path.join(sourceDir, 'client'), { recursive: true });
    fs.mkdirSync(path.join(sourceDir, 'types'), { recursive: true });
    fs.writeFileSync(
      path.join(sourceDir, 'kerith-identifiers.d.ts'),
      `declare module '@kerith/identifiers' {
  export function Client<T>(name: string, factory: () => T | Promise<T>): void;
}
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'types', 'local.ts'),
      `export interface RelType { value: number }\n`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'client', 'rel.client.ts'),
      `import { Client } from '@kerith/identifiers';
import type { RelType } from '../types/local';
declare const rel: RelType;
Client('rel', () => rel);
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
        },
        include: ['src/**/*'],
      }),
    );

    await generateAliasTypes({ origin: 'src' }, tmpDir);
    const declarations = fs.readFileSync(
      path.join(tmpDir, '.kerith', 'types', 'aliases.d.ts'),
      'utf8',
    );

    expect(declarations).toContain('type AliasType = unknown;');
    expect(declarations).not.toContain('RelType');

    const configFile = ts.readConfigFile(path.join(tmpDir, 'tsconfig.json'), ts.sys.readFile);
    const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, tmpDir);
    const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
    const errors = ts.getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    expect(errors).toEqual([]);
  });

  it('type-checks explicit and inferred aliases without skipLibCheck', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-strict-'));
    const sourceDir = path.join(tmpDir, 'src');
    fs.mkdirSync(path.join(sourceDir, 'client'), { recursive: true });
    const appTypesDir = path.join(tmpDir, 'node_modules', '@kerith', 'app');
    fs.mkdirSync(appTypesDir, { recursive: true });
    fs.writeFileSync(
      path.join(appTypesDir, 'index.d.ts'),
      'export interface KerithAliasTypes {}\n',
    );
    fs.writeFileSync(
      path.join(sourceDir, 'kerith-identifiers.d.ts'),
      `declare module '@kerith/identifiers' {
  export function Client<T>(name: string, factory: () => T | Promise<T>): void;
}
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'kerith-alias-types.d.ts'),
      `import '@kerith/app';
declare module '@kerith/app' {
  interface KerithAliasTypes {
    'client/db': { explicit: true };
  }
}
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'client', 'db.client.ts'),
      `import { Client } from '@kerith/identifiers';
Client('db', () => ({ inferred: true }));
Client('cache', () => ({ get: (key: string) => key }));
`,
    );
    fs.writeFileSync(
      path.join(sourceDir, 'consumer.ts'),
      `import db from '@client/db';
import cache from '@client/cache';
const explicit: true = db.explicit;
const value: string = cache.get('k');
void explicit;
void value;
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
        },
        include: ['src/**/*'],
      }),
    );

    await generateAliasTypes({ origin: 'src' }, tmpDir);

    const configFile = ts.readConfigFile(path.join(tmpDir, 'tsconfig.json'), ts.sys.readFile);
    const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, tmpDir);
    const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
    const errors = ts.getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    expect(errors).toEqual([]);
  });

  it('generates modules.d.ts with KerithModules and KerithDomains, including type-only exports and excluding default', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-modules-'));
    fs.mkdirSync(path.join(tmpDir, 'src', 'users'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src', 'health'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src', 'billing', 'invoices'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, 'src', 'users', 'index.ts'),
      `import { Module } from '@kerith/core';
Module('users', { exports: ['UsersService', 'User'] });
export class UsersService {}
export interface User { id: string; }
export default UsersService;
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'health', 'index.ts'),
      `import { Module } from '@kerith/core';
Module('health');
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'billing', 'index.ts'),
      `import { Domain } from '@kerith/core';
Domain('billing', { exports: ['InvoiceService'] });
export { InvoiceService } from './invoices/index.js';
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'billing', 'invoices', 'index.ts'),
      `import { Module } from '@kerith/core';
Module('invoices', { exports: ['InvoiceService', 'InvoiceDto'] });
export class InvoiceService {}
export type InvoiceDto = { total: number };
`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['src/**/*'],
      }),
    );

    const result = await generateModuleTypes({ origin: 'src' }, tmpDir);
    expect(result).toEqual({ modules: 3, domains: 1 });

    const modulesFile = path.join(tmpDir, '.kerith', 'types', 'modules.d.ts');
    const content = fs.readFileSync(modulesFile, 'utf8');
    expect(content).toBe([
      '// Generated by kerith sync-types. Do not edit.',
      `import '@kerith/core';`,
      '',
      `declare module '@kerith/core' {`,
      '  interface KerithModules {',
      '    "health": never;',
      '    "invoices": "InvoiceDto" | "InvoiceService";',
      '    "users": "User" | "UsersService";',
      '  }',
      '  interface KerithDomains {',
      '    "billing": "InvoiceDto" | "InvoiceService";',
      '  }',
      '}',
      '',
    ].join('\n'));

    const envFile = fs.readFileSync(path.join(tmpDir, 'src', 'kerith-env.d.ts'), 'utf8');
    expect(envFile).toContain('/// <reference path="../.kerith/types/modules.d.ts" />');

    // Removing a module removes its entry on regeneration
    fs.rmSync(path.join(tmpDir, 'src', 'health'), { recursive: true, force: true });
    const afterDelete = await generateModuleTypes({ origin: 'src' }, tmpDir);
    expect(afterDelete).toEqual({ modules: 2, domains: 1 });
    expect(fs.readFileSync(modulesFile, 'utf8')).not.toContain('"health"');
  });

  it('merges homonymous module exports across domains in KerithModules and warns if tsconfig excludes kerith-env.d.ts', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-homonyms-'));
    fs.mkdirSync(path.join(tmpDir, 'src', 'billing', 'orders'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src', 'shipping', 'orders'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, 'src', 'billing', 'index.ts'),
      `import { Domain } from '@kerith/core';\nDomain('billing');\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'billing', 'orders', 'index.ts'),
      `import { Module } from '@kerith/core';\nModule('orders');\nexport const BillingOrder = 1;\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'shipping', 'index.ts'),
      `import { Domain } from '@kerith/core';\nDomain('shipping');\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'shipping', 'orders', 'index.ts'),
      `import { Module } from '@kerith/core';\nModule('orders');\nexport const ShippingOrder = 2;\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { noEmit: true },
        include: ['src/billing/**/*'],
      }),
    );

    const warnings: string[] = [];
    await generateModuleTypes({ origin: 'src' }, tmpDir, {
      warn: (msg) => warnings.push(msg),
    });

    const content = fs.readFileSync(
      path.join(tmpDir, '.kerith', 'types', 'modules.d.ts'),
      'utf8',
    );
    expect(content).toContain('"orders": "BillingOrder" | "ShippingOrder";');
    expect(content).toContain('"billing": "BillingOrder";');
    expect(content).toContain('"shipping": "ShippingOrder";');
    expect(warnings.some((w) => w.includes('src/kerith-env.d.ts'))).toBe(true);
  });

  it('is idempotent on unchanged files and reflects module additions and renames', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-sync-types-rename-'));
    const usersDir = path.join(tmpDir, 'src', 'users');
    fs.mkdirSync(usersDir, { recursive: true });
    fs.writeFileSync(
      path.join(usersDir, 'index.ts'),
      `import { Module } from '@kerith/core';\nModule('users');\nexport class UsersService {}\n`,
    );

    const modulesFile = path.join(tmpDir, '.kerith', 'types', 'modules.d.ts');
    await generateModuleTypes({ origin: 'src' }, tmpDir);
    const firstContent = fs.readFileSync(modulesFile, 'utf8');
    const firstMtime = fs.statSync(modulesFile).mtimeMs;

    // Wait briefly so any rewrite would change mtime
    await new Promise((r) => setTimeout(r, 20));
    await generateModuleTypes({ origin: 'src' }, tmpDir);
    expect(fs.readFileSync(modulesFile, 'utf8')).toBe(firstContent);
    expect(fs.statSync(modulesFile).mtimeMs).toBe(firstMtime);

    // Rename users -> accounts
    const accountsDir = path.join(tmpDir, 'src', 'accounts');
    fs.renameSync(usersDir, accountsDir);
    fs.writeFileSync(
      path.join(accountsDir, 'index.ts'),
      `import { Module } from '@kerith/core';\nModule('accounts');\nexport class AccountsService {}\n`,
    );

    await generateModuleTypes({ origin: 'src' }, tmpDir);
    const renamedContent = fs.readFileSync(modulesFile, 'utf8');
    expect(renamedContent).not.toContain('"users"');
    expect(renamedContent).toContain('"accounts": "AccountsService";');
  });
});
