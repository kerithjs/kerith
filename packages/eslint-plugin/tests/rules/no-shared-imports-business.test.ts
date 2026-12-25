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

describe('no-shared-imports-business rule — domain _shared (R305)', () => {
  const domainSharedFile = '/project/src/billing/_shared/db.ts';
  const ruleOptions = [{ projectRoot: '/project', domains: ['billing', 'shipping'] }];

  const valid = [
    {
      code: "import { ok } from '@shared';\nimport { helper } from './helper.js';\nimport cfg from '@config/db';",
      filename: domainSharedFile,
      options: ruleOptions,
    },
  ];

  const invalid = [
    {
      code: "import { Order } from '@billing/orders';",
      filename: domainSharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@billing/orders' } }],
    },
    {
      code: "import { BillingFacade } from '@billing';",
      filename: domainSharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@billing' } }],
    },
    {
      code: "import { Dispatch } from '@modules/dispatch';",
      filename: domainSharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@modules/dispatch' } }],
    },
    {
      code: "import { ShipShared } from '@shipping/shared';",
      filename: domainSharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@shipping/shared' } }],
    },
    {
      code: "import { Order } from '../orders/index.js';",
      filename: domainSharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '../orders/index.js' } }],
    },
    {
      code: "const mod = import('@shipping/dispatch');",
      filename: domainSharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@shipping/dispatch' } }],
    },
    {
      code: "const mod = require('@billing/orders');",
      filename: domainSharedFile,
      options: ruleOptions,
      errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@billing/orders' } }],
    },
  ];

  testerJs.run('no-shared-imports-business domain _shared (JS)', rule, { valid, invalid });
  testerTs.run('no-shared-imports-business domain _shared (TS)', rule, { valid, invalid });
});

describe('no-shared-imports-business — custom config aliases (SHG-042)', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-eslint-shg042-'));
  const sharedDir = path.join(tmpRoot, 'src', 'shared');
  const usersDir = path.join(tmpRoot, 'src', 'modules', 'users');
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.mkdirSync(usersDir, { recursive: true });
  fs.writeFileSync(
    path.join(tmpRoot, 'kerith.config.ts'),
    "export default { aliases: { '@usersAlias': './src/modules/users' } };\n",
  );
  fs.writeFileSync(path.join(usersDir, 'index.ts'), 'export const U = 1;\n');

  const sharedFile = path.join(sharedDir, 'index.ts');
  testerTs.run('SHG-042 custom alias', rule, {
    valid: [],
    invalid: [
      {
        code: "import { U } from '@usersAlias';",
        filename: sharedFile,
        options: [{ projectRoot: tmpRoot }],
        errors: [{ messageId: 'sharedImportsBusiness', data: { specifier: '@usersAlias' } }],
      },
    ],
  });
});
