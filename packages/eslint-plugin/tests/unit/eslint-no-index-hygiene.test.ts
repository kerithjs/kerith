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
fs.mkdirSync(moduleDir, { recursive: true });
const indexPath = path.join(moduleDir, 'index.ts');

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
});

tester.run('eslint-no-index-hygiene', rule, {
  valid: [{
    code: "import { Module } from '@kerith/core';\nModule('users', { imports: ['auth'], exports: ['UserService'], shared: [] });\nexport { UserService } from './user.service.js';",
    filename: indexPath,
  }],
  invalid: [
    {
      code: "import { Module } from '@kerith/core';\nModule('users', { imports: dynamicImports });",
      filename: indexPath,
      errors: [{ messageId: 'nonLiteralOptions', data: { key: 'imports' } }],
    },
    {
      code: 'export default UserService;',
      filename: indexPath,
      errors: [{ messageId: 'defaultForbidden' }],
    },
    {
      code: "export * as namespaceExport from './service.js';",
      filename: indexPath,
      errors: [{ messageId: 'starForbidden' }],
    },
    {
      code: "export { UserService as default } from './user.service.js';",
      filename: indexPath,
      errors: [{ messageId: 'defaultForbidden' }],
    },
    {
      code: "export * from './service.js';",
      filename: indexPath,
      errors: [{ messageId: 'starForbidden' }],
    },
    {
      code: "export { AuthService } from '@modules/auth';",
      filename: indexPath,
      errors: [{ messageId: 'crossModuleReexport', data: { specifier: '@modules/auth' } }],
    },
  ],
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
