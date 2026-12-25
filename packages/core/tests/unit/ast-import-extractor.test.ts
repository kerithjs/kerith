import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractAstImports,
  extractAstImportsAsync,
  extractAstImportsFromCode,
} from '../../src/cli/lib/ast-import-extractor.js';

describe('T0.1 — ast-import-extractor', () => {
  const tmpFiles: string[] = [];

  afterEach(() => {
    for (const f of tmpFiles) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* ignore */
      }
    }
    tmpFiles.length = 0;
  });

  function writeTmp(code: string, ext = '.ts'): string {
    const p = path.join(
      os.tmpdir(),
      `kerith-ast-imp-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`,
    );
    fs.writeFileSync(p, code, 'utf-8');
    tmpFiles.push(p);
    return p;
  }

  it('extracts named, aliased, default, and namespace imports with symbols', () => {
    const code = [
      "import { UsersService, UserRepo as Repo } from '@modules/users';",
      "import AuthDefault from '@modules/auth';",
      "import * as Billing from '@modules/billing';",
      "import Main, { Helper as H } from '@modules/core';",
    ].join('\n');

    const records = extractAstImportsFromCode(code, 'sample.ts')!;
    expect(records).toHaveLength(4);

    expect(records[0]).toMatchObject({
      specifier: '@modules/users',
      line: 1,
      file: 'sample.ts',
      isTypeOnly: false,
      isDynamic: false,
      isRequire: false,
      isExportStar: false,
      isDefault: false,
      kind: 'import',
      symbols: [
        { name: 'UsersService', local: 'UsersService', isTypeOnly: false },
        { name: 'UserRepo', local: 'Repo', isTypeOnly: false },
      ],
    });

    expect(records[1]).toMatchObject({
      specifier: '@modules/auth',
      line: 2,
      isDefault: true,
      isTypeOnly: false,
      symbols: [{ name: 'default', local: 'AuthDefault', isTypeOnly: false }],
    });

    expect(records[2]).toMatchObject({
      specifier: '@modules/billing',
      line: 3,
      isDefault: false,
      symbols: [{ name: '*', local: 'Billing', isTypeOnly: false }],
    });

    expect(records[3]).toMatchObject({
      specifier: '@modules/core',
      line: 4,
      isDefault: true,
      symbols: [
        { name: 'default', local: 'Main', isTypeOnly: false },
        { name: 'Helper', local: 'H', isTypeOnly: false },
      ],
    });
  });

  it('detects type-only imports and inline type specifiers', () => {
    const code = [
      "import type { UserDto, Role as UserRole } from '@modules/users';",
      "import { type ConfigOpt, createConfig } from '@modules/config';",
      "import { type OnlyType } from '@modules/types';",
      "import { default as DefType } from '@modules/def';",
    ].join('\n');

    const records = extractAstImportsFromCode(code, 'types.ts')!;
    expect(records).toHaveLength(4);

    expect(records[0]).toMatchObject({
      specifier: '@modules/users',
      isTypeOnly: true,
      symbols: [
        { name: 'UserDto', local: 'UserDto', isTypeOnly: true },
        { name: 'Role', local: 'UserRole', isTypeOnly: true },
      ],
    });

    expect(records[1]).toMatchObject({
      specifier: '@modules/config',
      isTypeOnly: false,
      symbols: [
        { name: 'ConfigOpt', local: 'ConfigOpt', isTypeOnly: true },
        { name: 'createConfig', local: 'createConfig', isTypeOnly: false },
      ],
    });

    expect(records[2]).toMatchObject({
      specifier: '@modules/types',
      isTypeOnly: true,
      symbols: [{ name: 'OnlyType', local: 'OnlyType', isTypeOnly: true }],
    });

    expect(records[3]).toMatchObject({
      specifier: '@modules/def',
      isDefault: true,
      symbols: [{ name: 'default', local: 'DefType', isTypeOnly: false }],
    });
  });

  it('extracts re-exports, export type, export *, and export * as ns', () => {
    const code = [
      "export { Foo, Bar as Baz } from '@modules/a';",
      "export type { T1 } from '@modules/b';",
      "export * from '@modules/c';",
      "export * as NsD from '@modules/d';",
    ].join('\n');

    const records = extractAstImportsFromCode(code, 'barrel.ts')!;
    expect(records).toHaveLength(4);

    expect(records[0]).toMatchObject({
      specifier: '@modules/a',
      kind: 'reexport',
      isTypeOnly: false,
      isExportStar: false,
      symbols: [
        { name: 'Foo', local: 'Foo', isTypeOnly: false },
        { name: 'Bar', local: 'Baz', isTypeOnly: false },
      ],
    });

    expect(records[1]).toMatchObject({
      specifier: '@modules/b',
      kind: 'reexport',
      isTypeOnly: true,
      isExportStar: false,
      symbols: [{ name: 'T1', local: 'T1', isTypeOnly: true }],
    });

    expect(records[2]).toMatchObject({
      specifier: '@modules/c',
      kind: 'export-star',
      isExportStar: true,
      isTypeOnly: false,
      symbols: [{ name: '*', local: '*', isTypeOnly: false }],
    });

    expect(records[3]).toMatchObject({
      specifier: '@modules/d',
      kind: 'export-star',
      isExportStar: true,
      isTypeOnly: false,
      symbols: [{ name: '*', local: 'NsD', isTypeOnly: false }],
    });
  });

  it('extracts dynamic import(), require(), import = require(), and import() type nodes', () => {
    const code = [
      "async function load() { return await import('@modules/dyn'); }",
      "const pkg = require('@modules/req');",
      "import eq = require('@modules/eq');",
      "type Ref = import('@modules/type-node').UserEntity;",
    ].join('\n');

    const records = extractAstImportsFromCode(code, 'mixed.ts')!;
    expect(records).toHaveLength(4);

    expect(records[0]).toMatchObject({
      specifier: '@modules/dyn',
      line: 1,
      isDynamic: true,
      isRequire: false,
      kind: 'dynamic',
    });

    expect(records[1]).toMatchObject({
      specifier: '@modules/req',
      line: 2,
      isDynamic: false,
      isRequire: true,
      kind: 'require',
    });

    expect(records[2]).toMatchObject({
      specifier: '@modules/eq',
      line: 3,
      isRequire: true,
      kind: 'require',
      symbols: [{ name: '*', local: 'eq', isTypeOnly: false }],
    });

    expect(records[3]).toMatchObject({
      specifier: '@modules/type-node',
      line: 4,
      isTypeOnly: true,
      isDynamic: false,
      kind: 'import',
      symbols: [{ name: 'UserEntity', local: 'UserEntity', isTypeOnly: true }],
    });
  });

  it('ignores imports inside comments, strings, template literals, and regex literals', () => {
    const code = [
      "// import { A } from '@modules/commented'",
      "/* export * from '@modules/block-comment' */",
      "const s = \"import { B } from '@modules/in-string'\";",
      "const t = `import { C } from '@modules/in-template'`;",
      "const r = /import\\s+from\\s+'@modules\\/in-regex'/;",
      "import { Real } from '@modules/real';",
    ].join('\n');

    const records = extractAstImportsFromCode(code, 'clean.ts')!;
    expect(records).toHaveLength(1);
    expect(records[0].specifier).toBe('@modules/real');
    expect(records[0].line).toBe(6);
  });

  it('works via sync and async file readers and returns [] on ENOENT', async () => {
    const file = writeTmp("import { X } from '@modules/x';\n");
    expect(extractAstImports(file)).toHaveLength(1);
    expect(await extractAstImportsAsync(file)).toHaveLength(1);
    expect(extractAstImports('/non/existent/file.ts')).toEqual([]);
    expect(await extractAstImportsAsync('/non/existent/file.ts')).toEqual([]);
  });
});
