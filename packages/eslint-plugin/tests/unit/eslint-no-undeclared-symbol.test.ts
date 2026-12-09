import { RuleTester } from 'eslint';
import { describe, it, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import rule from '../../src/rules/no-undeclared-imports.js';
import { clearAllResolverCaches } from '../../src/utils/module-resolver.js';

RuleTester.describe = describe;
RuleTester.it = it;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-contract-symbol-'));
const usersDir = path.join(root, 'src/modules/users');
const ordersDir = path.join(root, 'src/modules/orders');
fs.mkdirSync(usersDir, { recursive: true });
fs.mkdirSync(ordersDir, { recursive: true });
fs.writeFileSync(path.join(usersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('users', { exports: ['UserService', 'NewPublicUserService'] });\nexport { UserService } from './users.service.js';\nexport { NewPublicUserService } from './new-public-user.service.js';");
fs.writeFileSync(path.join(usersDir, 'users.service.ts'), 'export class UserService {}');
fs.writeFileSync(path.join(ordersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('orders', { imports: ['users'] });");
const ordersFile = path.join(ordersDir, 'orders.service.ts');

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
});

const options = [{ modulesDir: 'src/modules/*', projectRoot: root }];

tester.run('eslint-no-undeclared-symbol', rule, {
  valid: [{
    code: "import { UserService } from '@modules/users';",
    filename: ordersFile,
    options,
  }],
  invalid: [{
    code: "import { UserRepository } from '@modules/users';",
    filename: ordersFile,
    options,
    errors: [{ messageId: 'undeclaredSymbol', data: { symbol: 'UserRepository', target: 'users' } }],
  }],
});

afterAll(() => {
  clearAllResolverCaches();
  fs.rmSync(root, { recursive: true, force: true });
});
