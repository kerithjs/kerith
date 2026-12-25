import { RuleTester } from 'eslint';
import { describe, it, afterEach, beforeEach, vi } from 'vitest';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../src/rules/no-shared-scope-violation.js';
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

describe('no-shared-scope-violation rule', () => {
  describe('importing from own domain', () => {
    beforeEach(() => {
      vi.spyOn(moduleResolver, 'getDomainFromFilePath').mockReturnValue('billing');
    });

    const validCases = [
      { code: "import { config } from '@billing/shared';" },
      { code: "import { config } from '@billing/shared/config';" },
      { code: "import { Tax } from '@shared';" }, // Ignore global shared
    ];

    testerJs.run('no-shared-scope-violation (JS) valid', rule, {
      valid: validCases,
      invalid: [],
    });

    testerTs.run('no-shared-scope-violation (TS) valid', rule, {
      valid: validCases,
      invalid: [],
    });
  });

  describe('importing from foreign domain', () => {
    beforeEach(() => {
      vi.spyOn(moduleResolver, 'getDomainFromFilePath').mockReturnValue('users');
    });

    const invalidCases = [
      {
        code: "import { config } from '@billing/shared';",
        errors: [{ messageId: 'scopeViolation', data: { domain: 'billing' } }],
      },
      {
        code: "import { config } from '@billing/shared/config';",
        errors: [{ messageId: 'scopeViolation', data: { domain: 'billing' } }],
      },
    ];

    testerJs.run('no-shared-scope-violation (JS) invalid', rule, {
      valid: [{ code: "import { User } from '@users/shared';" }],
      invalid: invalidCases,
    });

    testerTs.run('no-shared-scope-violation (TS) invalid', rule, {
      valid: [{ code: "import { User } from '@users/shared';" }],
      invalid: invalidCases,
    });
  });

  describe('importing from undefined domain (workspace root / non-domain module)', () => {
    beforeEach(() => {
      vi.spyOn(moduleResolver, 'getDomainFromFilePath').mockReturnValue(null);
    });

    const invalidCases = [
      {
        code: "import { config } from '@billing/shared';",
        errors: [{ messageId: 'scopeViolation', data: { domain: 'billing' } }],
      },
    ];

    testerJs.run('no-shared-scope-violation (JS) no domain', rule, {
      valid: [],
      invalid: invalidCases,
    });

    testerTs.run('no-shared-scope-violation (TS) no domain', rule, {
      valid: [],
      invalid: invalidCases,
    });
  });

  describe('importing domain shared from global shared (SHG-043)', () => {
    const sharedFile = '/project/src/shared/helper.ts';
    const invalidCases = [
      {
        code: "import { Tax } from '@billing/shared';",
        filename: sharedFile,
        errors: [{ messageId: 'scopeViolation', data: { domain: 'billing' } }],
      },
      {
        code: "const mod = import('@billing/shared');",
        filename: sharedFile,
        errors: [{ messageId: 'scopeViolation', data: { domain: 'billing' } }],
      },
      {
        code: "const mod = require('@billing/shared');",
        filename: sharedFile,
        errors: [{ messageId: 'scopeViolation', data: { domain: 'billing' } }],
      },
      {
        code: "export { Tax } from '@billing/shared';",
        filename: sharedFile,
        errors: [{ messageId: 'scopeViolation', data: { domain: 'billing' } }],
      },
    ];

    testerJs.run('no-shared-scope-violation global shared (JS)', rule, {
      valid: [],
      invalid: invalidCases,
    });

    testerTs.run('no-shared-scope-violation global shared (TS)', rule, {
      valid: [],
      invalid: invalidCases,
    });
  });

  describe('real src/<domain>/ filesystem layout without mocking (SHD-027)', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-eslint-shd027-'));
    const billingDir = path.join(tmpRoot, 'src', 'billing');
    const shippingDir = path.join(tmpRoot, 'src', 'shipping');
    const billingShared = path.join(billingDir, '_shared');
    const shippingShared = path.join(shippingDir, '_shared');
    const invoicesDir = path.join(billingDir, 'invoices');

    fs.mkdirSync(billingShared, { recursive: true });
    fs.mkdirSync(shippingShared, { recursive: true });
    fs.mkdirSync(invoicesDir, { recursive: true });

    fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('billing');\n");
    fs.writeFileSync(path.join(shippingDir, 'index.ts'), "import { Domain } from '@kerith/core';\nDomain('shipping');\n");
    fs.writeFileSync(path.join(billingShared, 'index.ts'), 'export const tax = 1;\n');
    fs.writeFileSync(path.join(shippingShared, 'index.ts'), 'export const ship = 2;\n');
    fs.writeFileSync(path.join(shippingShared, 'secret.ts'), 'export const secret = 3;\n');
    fs.writeFileSync(
      path.join(tmpRoot, 'kerith.config.ts'),
      "export default { aliases: { '@shipSecret': './src/shipping/_shared/secret.ts', '@src/*': './src/*' } };\n",
    );

    const invoiceFile = path.join(invoicesDir, 'service.ts');

    testerTs.run('SHD-027 real src/<domain> layout', rule, {
      valid: [
        {
          code: "import { tax } from '@billing/shared';",
          filename: invoiceFile,
          options: [{ projectRoot: tmpRoot }],
        },
      ],
      invalid: [
        {
          code: "import { ship } from '@shipping/shared';",
          filename: invoiceFile,
          options: [{ projectRoot: tmpRoot }],
          errors: [{ messageId: 'scopeViolation', data: { domain: 'shipping' } }],
        },
        {
          code: "import { secret } from '../../shipping/_shared/secret.js';",
          filename: invoiceFile,
          options: [{ projectRoot: tmpRoot }],
          errors: [{ messageId: 'scopeViolation', data: { domain: 'shipping' } }],
        },
        {
          code: "import { secret } from '@shipSecret';",
          filename: invoiceFile,
          options: [{ projectRoot: tmpRoot }],
          errors: [{ messageId: 'scopeViolation', data: { domain: 'shipping' } }],
        },
        {
          code: "import { secret } from '@src/shipping/_shared/secret';",
          filename: path.join(billingShared, 'helper.ts'),
          options: [{ projectRoot: tmpRoot }],
          errors: [{ messageId: 'scopeViolation', data: { domain: 'shipping' } }],
        },
        {
          code: "import { secret } from '@src/shipping/_shared/secret';",
          filename: path.join(tmpRoot, 'src', 'shared', 'helper.ts'),
          options: [{ projectRoot: tmpRoot }],
          errors: [{ messageId: 'scopeViolation', data: { domain: 'shipping' } }],
        },
      ],
    });
  });
});
