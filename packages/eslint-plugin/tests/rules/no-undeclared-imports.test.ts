import { RuleTester } from 'eslint';
import { describe, it, afterEach, beforeEach, vi } from 'vitest';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../src/rules/no-undeclared-imports.js';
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

describe('file inside a Kerith module', () => {
  beforeEach(() => {
    vi.spyOn(moduleResolver, 'getModuleImports').mockReturnValue(['users']);
    vi.spyOn(moduleResolver, 'getActiveKerithAliases').mockReturnValue(['@modules']);
  });

  const validCases = [
    { code: "import { UserService } from '@modules/users';" },
    { code: "import express from 'express';" },
    { code: "import { something } from './local-file.js';" },
    { code: "import { Private } from '@modules/users/users.service.js';" },
    { code: "import { Foo } from '@nestjs/common';" },
    { code: "import { x } from '@types/node';" },
  ];

  const invalidCases = [
    {
      code: "import { PaymentService } from '@modules/payments';",
      errors: [{ messageId: 'undeclaredImport', data: { target: 'payments' } }],
    },
    {
      code: "import auth from '@modules/auth';",
      errors: [{ messageId: 'undeclaredImport', data: { target: 'auth' } }],
    },
  ];

  testerJs.run('no-undeclared-imports (JS) in module', rule, {
    valid: validCases,
    invalid: invalidCases,
  });

  testerTs.run('no-undeclared-imports (TS) in module', rule, {
    valid: validCases,
    invalid: invalidCases,
  });
});

describe('file outside a Kerith module', () => {
  beforeEach(() => {
    vi.spyOn(moduleResolver, 'getModuleImports').mockReturnValue(null);
  });

  const validCases = [
    { code: "import { PaymentService } from '@modules/payments';" },
  ];

  testerJs.run('no-undeclared-imports (JS) outside module', rule, {
    valid: validCases,
    invalid: [],
  });

  testerTs.run('no-undeclared-imports (TS) outside module', rule, {
    valid: validCases,
    invalid: [],
  });
});

describe('domain facade imports[] and exports[] validation (AIE-164 / AIE-165)', () => {
  it('validates @<domain> declaration and Domain().exports[] symbols on real filesystem', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');

    moduleResolver.clearAllResolverCaches();
    vi.restoreAllMocks();

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-eslint-aie164-'));
    try {
      const billingDir = path.join(tmpRoot, 'src', 'billing');
      const ordersDir = path.join(tmpRoot, 'src', 'orders');
      const shippingDir = path.join(tmpRoot, 'src', 'shipping');
      fs.mkdirSync(billingDir, { recursive: true });
      fs.mkdirSync(ordersDir, { recursive: true });
      fs.mkdirSync(shippingDir, { recursive: true });

      fs.writeFileSync(
        path.join(billingDir, 'index.ts'),
        "import { Domain } from '@kerith/core';\nDomain('billing', { exports: ['InvoiceService'] });\n",
      );
      fs.writeFileSync(
        path.join(ordersDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('orders', { imports: ['@billing'] });\n",
      );
      fs.writeFileSync(
        path.join(shippingDir, 'index.ts'),
        "import { Module } from '@kerith/core';\nModule('shipping', { imports: [] });\n",
      );

      const { Linter } = await import('eslint');
      const linter = new Linter({ cwd: tmpRoot });
      const config = {
        files: ['**/*.ts'],
        languageOptions: { parser: tsParser, ecmaVersion: 'latest' as const, sourceType: 'module' as const },
        plugins: { kerith: { rules: { 'no-undeclared-imports': rule } } },
        rules: { 'kerith/no-undeclared-imports': ['error', { projectRoot: tmpRoot }] },
      };

      const validRes = linter.verify(
        "import { InvoiceService } from '@billing';",
        config as any,
        path.join(ordersDir, 'service.ts'),
      );
      expect(validRes).toHaveLength(0);

      const undeclaredSymbolRes = linter.verify(
        "import { SecretHelper } from '@billing';",
        config as any,
        path.join(ordersDir, 'service.ts'),
      );
      expect(undeclaredSymbolRes).toHaveLength(1);
      expect(undeclaredSymbolRes[0].message).toContain('SecretHelper');

      const undeclaredFacadeRes = linter.verify(
        "import { InvoiceService } from '@billing';",
        config as any,
        path.join(shippingDir, 'service.ts'),
      );
      expect(undeclaredFacadeRes).toHaveLength(1);
      expect(undeclaredFacadeRes[0].message).toContain('@billing');
    } finally {
      moduleResolver.clearAllResolverCaches();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
