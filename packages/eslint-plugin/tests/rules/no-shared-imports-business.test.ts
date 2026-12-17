import { RuleTester } from 'eslint';
import { describe, it, afterEach, vi } from 'vitest';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../src/rules/no-shared-imports-business.js';
import * as moduleResolver from '../../src/utils/module-resolver.js';

RuleTester.describe = describe;
RuleTester.it = it;

const testerJs = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const testerTs = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    parser: tsParser,
  },
});

afterEach(() => {
  vi.restoreAllMocks();
  moduleResolver.clearAllResolverCaches();
});

describe('no-shared-imports-business rule (R285)', () => {
  const sharedFile = '/project/src/shared/helper.ts';
  const moduleFile = '/project/src/modules/users/service.ts';
  const ruleOptions = [{ projectRoot: '/project', domains: ['billing'] }];

  const valid = [
    {
      code: "import fs from 'node:fs';\nimport { z } from 'zod';\nimport { util } from './util.js';\nimport db from '@config/db';",
      filename: sharedFile,
      options: ruleOptions,
    },
    {
      // Non-shared module files are ignored by this rule
      code: "import { Auth } from '@modules/auth';",
      filename: moduleFile,
      options: ruleOptions,
    },
  ];

  const invalid = [
    {
      code: "import { UserService } from '@modules/users';",
      filename: sharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@modules/users' } }],
    },
    {
      code: "import { Invoice } from '@billing';",
      filename: sharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@billing' } }],
    },
    {
      code: "import { Invoice } from '@billing/invoices';",
      filename: sharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@billing/invoices' } }],
    },
    {
      code: "import { Tax } from '@billing/shared';",
      filename: sharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@billing/shared' } }],
    },
    {
      code: "export { UserService } from '@modules/users';",
      filename: sharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@modules/users' } }],
    },
    {
      code: "const load = () => import('@modules/users');",
      filename: sharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@modules/users' } }],
    },
    {
      code: "const u = require('@modules/users');",
      filename: sharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@modules/users' } }],
    },
    {
      code: "import { UserService } from '../modules/users/index.js';",
      filename: sharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '../modules/users/index.js' } }],
    },
  ];

  testerJs.run('no-shared-imports-business (JS)', rule, { valid, invalid });

  testerTs.run('no-shared-imports-business (TS)', rule, {
    valid,
    invalid: [
      ...invalid,
      {
        code: "import type { UserDto } from '@modules/users';",
        filename: sharedFile,
        options: ruleOptions,
        errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@modules/users' } }],
      },
    ],
  });
});
