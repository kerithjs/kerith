import { RuleTester } from 'eslint';
import { describe, it, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noIndexHygiene as rule } from '../../src/rules/no-private-imports.js';

RuleTester.describe = describe;
RuleTester.it = it;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-index-hygiene-'));
const moduleDir = path.join(root, 'src', 'modules', 'users');
const domainDir = path.join(root, 'src', 'billing');
const sharedDir = path.join(root, 'src', 'shared');
const domainSharedDir = path.join(domainDir, '_shared');
fs.mkdirSync(moduleDir, { recursive: true });
fs.mkdirSync(domainDir, { recursive: true });
fs.mkdirSync(sharedDir, { recursive: true });
fs.mkdirSync(domainSharedDir, { recursive: true });
const indexPath = path.join(moduleDir, 'index.ts');
const domainIndexPath = path.join(domainDir, 'index.ts');
const sharedIndexPath = path.join(sharedDir, 'index.ts');
const domainSharedIndexPath = path.join(domainSharedDir, 'index.ts');

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
});

tester.run('eslint-no-index-hygiene', rule, {
  valid: [{
    code: "import { Module } from '@kerith/core';\nModule('users', { imports: ['auth'], exports: ['UserService'], shared: [] });\nexport { UserService } from './user.service.js';",
    filename: indexPath,
  }, {
    code: "import { Module } from '@kerith/core';\nModule('payments', { exports: ['TrialService'] });\nexport { TrialService } from './submodules/trial/index.js';",
    filename: indexPath,
  }, {
    code: "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['InvoiceService'] });\nexport { InvoiceService } from '@modules/invoices';",
    filename: domainIndexPath,
  }, {
    code: "export const SHARED_CONST = 1;\nexport function sharedFn() { return 1; }\nexport class SharedCls {}\nexport { internalUtil } from './internal.js';",
    filename: sharedIndexPath,
  }, {
    code: "export const DOMAIN_SHARED_CONST = 1;\nexport function domainSharedFn() { return 1; }\nexport class DomainSharedCls {}\nexport { internalUtil } from './internal.js';",
    filename: domainSharedIndexPath,
  }],
  invalid: [
    {
      code: "export { AuthService } from '@modules/auth';",
      filename: indexPath,
      errors: [{ messageId: 'crossModuleReexport', data: { specifier: '@modules/auth' } }],
    },
    {
      code: "import { Module } from '@kerith/core';\nModule('users', { exports: [] });\nexport { UserRepository } from './submodules/repository.js';",
      filename: indexPath,
      errors: [{ messageId: 'undeclaredExport', data: { symbol: 'UserRepository' } }],
    },
    {
      code: "import { Module } from '@kerith/core';\nModule('users', { exports: ['UserService'] });",
      filename: indexPath,
      errors: [{ messageId: 'missingExport', data: { symbol: 'UserService' } }],
    },
    {
      code: "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['InvoiceService'] });\nexport { InvoiceService, SecretHelper } from '@modules/invoices';",
      filename: domainIndexPath,
      errors: [{ messageId: 'undeclaredExport', data: { symbol: 'SecretHelper' } }],
    },
    {
      code: "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['InvoiceService'] });",
      filename: domainIndexPath,
      errors: [{ messageId: 'missingExport', data: { symbol: 'InvoiceService' } }],
    },
  ],
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
