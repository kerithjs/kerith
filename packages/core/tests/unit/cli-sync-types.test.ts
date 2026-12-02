import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { generateAliasTypes } from '../../src/cli/commands/sync-types.js';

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
      `import { Client } from '@kerith/identifiers'; Client('db', () => ({}));`,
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
    expect(declarations.match(/KerithAliasTypes\["config\/app"\]/g)).toHaveLength(1);
    expect(declarations.match(/KerithAliasTypes\["client\/db"\]/g)).toHaveLength(1);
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
    const appTypesDir = path.join(tmpDir, 'node_modules', '@kerith', 'app');
    fs.mkdirSync(appTypesDir, { recursive: true });
    fs.writeFileSync(
      path.join(appTypesDir, 'index.d.ts'),
      'export interface KerithAliasTypes {}\n',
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
    const configFile = ts.readConfigFile(path.join(tmpDir, 'tsconfig.json'), ts.sys.readFile);
    const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, tmpDir);
    const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
    const errors = ts.getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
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
});
