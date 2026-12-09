import { RuleTester } from 'eslint';
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import rule from '../../src/rules/no-undeclared-imports.js';
import noOwnDomainFacadeImports from '../../src/rules/no-own-domain-facade-imports.js';
import {
  clearAllResolverCaches,
  getDomainFromFilePath,
  getModuleImports,
} from '../../src/utils/module-resolver.js';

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
const billingDir = path.join(root, 'src/billing');
const domainOrdersDir = path.join(billingDir, 'orders');
fs.mkdirSync(domainOrdersDir, { recursive: true });
fs.writeFileSync(path.join(billingDir, 'index.ts'), "Domain('billing');");
const domainOrdersIndex = path.join(domainOrdersDir, 'index.ts');
fs.writeFileSync(domainOrdersIndex, "Module('orders', { imports: ['@billing'] });");
const domainOrdersFile = path.join(domainOrdersDir, 'orders.service.ts');

it('resolves domain/module metadata for a src/<domain> layout outside the ESLint cwd', () => {
  expect(getDomainFromFilePath(domainOrdersFile)).toBe('billing');
  expect(getModuleImports(domainOrdersFile, { cwd: process.cwd() })).toEqual(['@billing']);
});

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
  invalid: [
    {
      code: "import { UserRepository } from '@modules/users';",
      filename: ordersFile,
      options,
      errors: [{ messageId: 'undeclaredSymbol', data: { symbol: 'UserRepository', target: 'users' } }],
    },
  ],
});

tester.run('eslint-no-own-domain-facade-imports', noOwnDomainFacadeImports, {
  valid: [],
  invalid: [
    {
      code: "import '@billing';",
      filename: domainOrdersFile,
      errors: [{ messageId: 'domainBypass', data: { domain: 'billing' } }],
    },
    {
      code: "Module('orders', { imports: ['@billing'] });",
      filename: domainOrdersIndex,
      errors: [{ messageId: 'domainBypass', data: { domain: 'billing' } }],
    },
  ],
});

afterAll(() => {
  clearAllResolverCaches();
  fs.rmSync(root, { recursive: true, force: true });
});
