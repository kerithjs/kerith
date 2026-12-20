import { RuleTester } from 'eslint';
import { describe, it, afterEach, beforeEach, vi } from 'vitest';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../src/rules/no-undeclared-shared.js';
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

describe('no-undeclared-shared rule', () => {
  beforeEach(() => {
    vi.spyOn(moduleResolver, 'getModuleName').mockReturnValue('billing');
  });

  describe('module missing @shared in shared[]', () => {
    beforeEach(() => {
      vi.spyOn(moduleResolver, 'getModuleShared').mockReturnValue([]);
    });

    const invalidCases = [
      {
        code: "import { TaxCalculator } from '@shared';",
        errors: [{ messageId: 'undeclaredShared', data: { module: 'billing' } }],
      },
      {
        code: "import { calculate } from '@shared/utils';",
        errors: [{ messageId: 'undeclaredShared', data: { module: 'billing' } }],
      },
    ];

    testerJs.run('no-undeclared-shared (JS) invalid', rule, {
      valid: [{ code: "import { something } from './local.js';" }],
      invalid: invalidCases,
    });

    testerTs.run('no-undeclared-shared (TS) invalid', rule, {
      valid: [{ code: "import { something } from './local.js';" }],
      invalid: invalidCases,
    });
  });

  describe('module with @shared declared', () => {
    beforeEach(() => {
      vi.spyOn(moduleResolver, 'getModuleShared').mockReturnValue(['@shared']);
    });

    const validCases = [
      { code: "import { TaxCalculator } from '@shared';" },
      { code: "import { something } from './local.js';" },
    ];
    const invalidSubpathCases = [
      {
        code: "import { calculate } from '@shared/utils';",
        errors: [{ messageId: 'undeclaredShared', data: { module: 'billing' } }],
      },
      {
        code: "const mod = import('@shared/utils');",
        errors: [{ messageId: 'undeclaredShared', data: { module: 'billing' } }],
      },
      {
        code: "const util = require('@shared/utils');",
        errors: [{ messageId: 'undeclaredShared', data: { module: 'billing' } }],
      },
      {
        code: "export { calculate } from '@shared/utils';",
        errors: [{ messageId: 'undeclaredShared', data: { module: 'billing' } }],
      },
      {
        code: "Module('billing', { shared: ['@shared/utils'] });",
        errors: [{ messageId: 'invalidSharedDeclaration', data: { entry: '@shared/utils', module: 'billing' } }],
      },
      {
        code: "Module('billing', { shared: ['@billing/shared'] });",
        errors: [{ messageId: 'invalidSharedDeclaration', data: { entry: '@billing/shared', module: 'billing' } }],
      },
      {
        code: "Module('billing', { shared: ['@shared', '@shared'] });",
        errors: [{ messageId: 'invalidSharedDeclaration', data: { entry: '@shared', module: 'billing' } }],
      },
    ];

    testerJs.run('no-undeclared-shared (JS) valid', rule, {
      valid: validCases,
      invalid: invalidSubpathCases,
    });

    testerTs.run('no-undeclared-shared (TS) valid', rule, {
      valid: validCases,
      invalid: invalidSubpathCases,
    });
  });

  describe('file outside module', () => {
    beforeEach(() => {
      vi.spyOn(moduleResolver, 'getModuleShared').mockReturnValue(null);
    });

    const validCases = [
      { code: "import { TaxCalculator } from '@shared';" },
    ];
    const invalidOutsideCases = [
      {
        code: "import { calculate } from '@shared/utils';",
        errors: [{ messageId: 'undeclaredShared', data: { module: 'unknown' } }],
      },
      {
        code: "import { helper } from '../shared/utils.js';",
        filename: '/project/src/billing/index.ts',
        options: [{ projectRoot: '/project' }],
        errors: [{ messageId: 'undeclaredShared', data: { module: 'unknown' } }],
      },
    ];

    testerJs.run('no-undeclared-shared (JS) outside module', rule, {
      valid: validCases,
      invalid: invalidOutsideCases,
    });

    testerTs.run('no-undeclared-shared (TS) outside module', rule, {
      valid: validCases,
      invalid: invalidOutsideCases,
    });
  });

  describe('configured alias bypass into global shared (SHG-045)', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-eslint-shg045-'));
    const sharedDir = path.join(tmpRoot, 'src', 'shared');
    const usersDir = path.join(tmpRoot, 'src', 'modules', 'users');
    fs.mkdirSync(sharedDir, { recursive: true });
    fs.mkdirSync(usersDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'kerith.config.ts'),
      "export default { aliases: { '@sharedSecret': './src/shared/secret.ts' } };\n",
    );
    fs.writeFileSync(path.join(sharedDir, 'index.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(sharedDir, 'secret.ts'), 'export const s = 2;\n');

    testerTs.run('SHG-045 configured alias bypass', rule, {
      valid: [],
      invalid: [
        {
          code: "import { s } from '@sharedSecret';",
          filename: path.join(usersDir, 'index.ts'),
          options: [{ projectRoot: tmpRoot }],
          errors: [{ messageId: 'undeclaredShared' }],
        },
        {
          code: "import { s } from '../../shared/secret.js';",
          filename: path.join(usersDir, 'index.ts'),
          options: [{ projectRoot: tmpRoot }],
          errors: [{ messageId: 'undeclaredShared' }],
        },
      ],
    });
  });
});
