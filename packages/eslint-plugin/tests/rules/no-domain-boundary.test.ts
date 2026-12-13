import { RuleTester } from 'eslint';
import { describe, it, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import rule from '../../src/rules/no-domain-boundary.js';

RuleTester.describe = describe;
RuleTester.it = it;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-dom-boundary-'));
const billingDir = path.join(root, 'src', 'billing', 'orders');
const shippingDir = path.join(root, 'src', 'shipping', 'dispatch');
fs.mkdirSync(billingDir, { recursive: true });
fs.mkdirSync(shippingDir, { recursive: true });
fs.writeFileSync(
  path.join(root, 'kerith.config.js'),
  "export default { origin: 'src', aliases: { '@billing': './src/billing', '@shipping': './src/shipping' } };\n",
);
fs.writeFileSync(
  path.join(root, 'src', 'billing', 'index.ts'),
  "import { Domain } from '@kerith/core';\nDomain('billing');\n",
);
fs.writeFileSync(
  path.join(root, 'src', 'shipping', 'index.ts'),
  "import { Domain } from '@kerith/core';\nDomain('shipping');\n",
);
fs.writeFileSync(path.join(billingDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('orders');\n");
fs.writeFileSync(
  path.join(shippingDir, 'index.ts'),
  "import { Module } from '@kerith/core';\nModule('dispatch', { imports: ['@billing'] });\n",
);

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
});

tester.run('no-domain-boundary', rule, {
  valid: [
    {
      code: "import { OrdersFacade } from '@billing';",
      filename: path.join(shippingDir, 'dispatch.service.ts'),
      options: [{ projectRoot: root }],
    },
    {
      code: "import { OrderService } from '@billing/orders';",
      filename: path.join(billingDir, 'orders.controller.ts'),
      options: [{ projectRoot: root }],
    },
  ],
  invalid: [
    {
      code: "import { OrderService } from '@billing/orders';",
      filename: path.join(shippingDir, 'dispatch.service.ts'),
      options: [{ projectRoot: root }],
      errors: [{ messageId: 'domainBoundary' }],
    },
    {
      code: "import { DispatchFacade } from '@shipping';",
      filename: path.join(billingDir, 'orders.service.ts'),
      options: [{ projectRoot: root }],
      errors: [{ messageId: 'domainBoundary' }],
    },
  ],
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
