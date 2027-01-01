import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const CORE_ROOT = path.resolve(import.meta.dirname, '../..');
const KERITH_BIN = path.join(CORE_ROOT, 'bin/kerith.js');
const TSC_BIN = path.join(REPO_ROOT, 'node_modules/.bin/tsc');

describe('E2E type workflow (Fase 6)', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    while (dirsToClean.length > 0) {
      fs.rmSync(dirsToClean.pop()!, { recursive: true, force: true });
    }
  });

  it(
    'runs sync-tsconfig -> sync-types -> sync-preload -> tsc -> kerith check -> node boot from scratch',
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-e2e-types-'));
      dirsToClean.push(tmpDir);

      fs.writeFileSync(
        path.join(tmpDir, 'package.json'),
        JSON.stringify({ name: 'e2e-type-workflow', type: 'module', private: true }, null, 2),
      );
      fs.mkdirSync(path.join(tmpDir, 'node_modules/@kerith'), { recursive: true });
      fs.symlinkSync(CORE_ROOT, path.join(tmpDir, 'node_modules/@kerith/core'), 'junction');
      fs.symlinkSync(
        path.join(CORE_ROOT, 'node_modules/express'),
        path.join(tmpDir, 'node_modules/express'),
        'junction',
      );
      fs.symlinkSync(
        path.join(CORE_ROOT, 'node_modules/@types'),
        path.join(tmpDir, 'node_modules/@types'),
        'junction',
      );

      fs.writeFileSync(
        path.join(tmpDir, 'kerith.config.js'),
        `export default { origin: 'src', strict: false };\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, 'tsconfig.json'),
        JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'NodeNext',
              moduleResolution: 'NodeNext',
              outDir: 'dist',
              rootDir: 'src',
              strict: true,
              skipLibCheck: true,
            },
            include: ['src/**/*'],
          },
          null,
          2,
        ),
      );

      fs.mkdirSync(path.join(tmpDir, 'src/billing/orders'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, 'src/billing/users'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpDir, 'src/billing/index.ts'),
        `import { Domain } from '@kerith/core';
Domain('billing', { exports: ['OrderService'] });
export { OrderService } from './orders/index.js';
`,
      );
      fs.writeFileSync(
        path.join(tmpDir, 'src/billing/users/index.ts'),
        `import { Module } from '@kerith/core';
Module('users', { exports: ['UserService'] });
export class UserService { ping() { return 'pong'; } }
`,
      );
      fs.writeFileSync(
        path.join(tmpDir, 'src/billing/orders/index.ts'),
        `import { Module } from '@kerith/core';
import { UserService } from '@modules/users';
Module('orders', { imports: ['users'], exports: ['OrderService'] });
export class OrderService { user = new UserService(); }
`,
      );
      fs.writeFileSync(
        path.join(tmpDir, 'src/server.ts'),
        `import express from 'express';
import { createApp } from '@kerith/core';
const app = express();
const kerith = await createApp(app, { logger: () => {} });
console.log('BOOT_OK', kerith.state, kerith.modules.map((m) => m.name).sort().join(','));
`,
      );

      const runNode = (args: string[]) =>
        execFileSync(process.execPath, args, { cwd: tmpDir, encoding: 'utf8' });

      runNode([KERITH_BIN, 'sync-tsconfig']);
      runNode([KERITH_BIN, 'sync-types']);
      runNode([KERITH_BIN, 'sync-preload']);

      const modulesDts = fs.readFileSync(
        path.join(tmpDir, '.kerith/types/modules.d.ts'),
        'utf8',
      );
      expect(modulesDts).toContain('"orders": "OrderService";');
      expect(modulesDts).toContain('"users": "UserService";');
      expect(modulesDts).toContain('"billing": "OrderService" | "UserService";');

      // Compile with tsc (both --noEmit and emit to dist/)
      execFileSync(TSC_BIN, ['--noEmit'], { cwd: tmpDir, encoding: 'utf8' });
      execFileSync(TSC_BIN, [], { cwd: tmpDir, encoding: 'utf8' });

      // Architecture check
      runNode([KERITH_BIN, 'check']);

      // Boot compiled app with preload
      const bootOut = runNode(['--import', './.kerith/preload.js', 'dist/server.js']);
      expect(bootOut).toContain('BOOT_OK booted orders,users');
    },
    60000,
  );
});
