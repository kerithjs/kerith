import { RuleTester } from 'eslint';
import { describe, it } from 'vitest';
import * as tsParser from '@typescript-eslint/parser';
import noModuleNonLiteralOptions from '../../src/rules/no-module-non-literal-options.js';
import noExportDefault from '../../src/rules/no-export-default.js';
import noExportStar from '../../src/rules/no-export-star.js';
import noIndexBusinessLogic from '../../src/rules/no-index-business-logic.js';

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
});

tester.run('no-module-non-literal-options', noModuleNonLiteralOptions, {
  valid: [
    {
      code: "Module('users', { imports: ['auth'], exports: [`UserService`] });",
      filename: '/project/src/modules/users/index.ts',
    },
    {
      code: "Module('users', { imports: dynamicImports });",
      filename: '/project/src/modules/users/service.ts',
    },
  ],
  invalid: [
    {
      code: "Module('users', { imports: dynamicImports });",
      filename: '/project/src/modules/users/index.ts',
      errors: [{ messageId: 'nonLiteralOptions', data: { callee: 'Module', key: 'imports' } }],
    },
    {
      code: "Domain('billing', { exports: ['Invoice', ...moreExports] });",
      filename: '/project/src/billing/index.ts',
      errors: [{ messageId: 'nonLiteralOptions', data: { callee: 'Domain', key: 'exports' } }],
    },
  ],
});

tester.run('no-export-default', noExportDefault, {
  valid: [{
    code: "export { UserService } from './user-service.js';",
    filename: '/project/src/modules/users/index.ts',
  }],
  invalid: [
    {
      code: 'export default UserService;',
      filename: '/project/src/modules/users/index.ts',
      errors: [{ messageId: 'defaultForbidden' }],
    },
    {
      code: "export { UserService as default } from './user-service.js';",
      filename: '/project/src/modules/users/index.ts',
      errors: [{ messageId: 'defaultForbidden' }],
    },
  ],
});

tester.run('no-export-star', noExportStar, {
  valid: [{
    code: "export { UserService } from './user-service.js';",
    filename: '/project/src/modules/users/index.ts',
  }],
  invalid: [
    {
      code: "export * from './user-service.js';",
      filename: '/project/src/modules/users/index.ts',
      errors: [{ messageId: 'starForbidden' }],
    },
    {
      code: "export * as services from './services.js';",
      filename: '/project/src/modules/users/index.ts',
      errors: [{ messageId: 'starForbidden' }],
    },
  ],
});

tester.run('no-index-business-logic', noIndexBusinessLogic, {
  valid: [
    {
      code: "import { Module } from '@kerith/core';\nModule('users');\nexport { UserService } from './user-service.js';",
      filename: '/project/src/modules/users/index.ts',
    },
    {
      code: 'export const sharedValue = 1;',
      filename: '/project/src/shared/index.ts',
    },
  ],
  invalid: [
    {
      code: 'export const userValue = 1;',
      filename: '/project/src/modules/users/index.ts',
      errors: [{ messageId: 'declaration' }],
    },
    {
      code: 'initializeUsers();',
      filename: '/project/src/modules/users/index.ts',
      errors: [{ messageId: 'executable' }],
    },
  ],
});
