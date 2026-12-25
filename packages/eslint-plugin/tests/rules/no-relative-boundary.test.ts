import { RuleTester } from 'eslint';
import { describe, it, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import rule from '../../src/rules/no-relative-boundary.js';

RuleTester.describe = describe;
RuleTester.it = it;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-rel-boundary-'));
const usersDir = path.join(root, 'src', 'modules', 'users');
const subDir = path.join(usersDir, 'submodules', 'profile');
const authDir = path.join(root, 'src', 'modules', 'auth');
fs.mkdirSync(subDir, { recursive: true });
fs.mkdirSync(authDir, { recursive: true });
fs.writeFileSync(path.join(usersDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('users');\n");
fs.writeFileSync(path.join(usersDir, 'users.helper.ts'), 'export const helper = 1;\n');
fs.writeFileSync(path.join(authDir, 'index.ts'), "import { Module } from '@kerith/core';\nModule('auth');\n");

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
});

tester.run('no-relative-boundary', rule, {
  valid: [
    {
      code: "import { helper } from './users.helper.js';",
      filename: path.join(usersDir, 'users.service.ts'),
      options: [{ projectRoot: root }],
    },
    {
      code: "import { helper } from '../../users.helper.js';",
      filename: path.join(subDir, 'profile.service.ts'),
      options: [{ projectRoot: root }],
    },
  ],
  invalid: [
    {
      code: "import '../auth/index.js';",
      filename: path.join(usersDir, 'users.service.ts'),
      options: [{ projectRoot: root }],
      errors: [{ messageId: 'relativeBoundary' }],
    },
    {
      code: "const a = require('../../../auth/service.js');",
      filename: path.join(subDir, 'profile.service.ts'),
      options: [{ projectRoot: root }],
      errors: [{ messageId: 'relativeBoundary' }],
    },
    {
      code: "import '../../index.js';",
      filename: path.join(subDir, 'profile.service.ts'),
      options: [{ projectRoot: root }],
      errors: [{ messageId: 'relativeBoundary' }],
    },
    {
      code: "import '@modules/users';",
      filename: path.join(subDir, 'profile.service.ts'),
      options: [{ projectRoot: root }],
      errors: [{ messageId: 'relativeBoundary' }],
    },
  ],
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
