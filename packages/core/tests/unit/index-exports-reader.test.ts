import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readIndexExports,
  readIndexExportsFromCode,
} from '../../src/cli/lib/index-exports-reader.js';

describe('T0.2 — index-exports-reader', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const d of tmpDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  function makeTmpDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-idx-exp-'));
    tmpDirs.push(dir);
    return dir;
  }

  it('extracts value exports, type-only exports, named re-exports, and default export', () => {
    const code = [
      'export const VERSION = 1;',
      'export const { a, b: renamedB } = { a: 1, b: 2 };',
      'export function createUser() {}',
      'export class UsersService {}',
      'export enum Role { Admin }',
      'export interface UserDto { id: string }',
      'export type UserId = string;',
      'const internal = 42;',
      'export { internal as publicValue };',
      "export { Other, type OtherType } from './other.js';",
      "export type { PureType } from './types.js';",
      "export * as utils from './utils.js';",
      'export default UsersService;',
    ].join('\n');

    const res = readIndexExportsFromCode(code, 'index.ts');

    expect(res.hasDefault).toBe(true);
    expect(res.namedExports).toEqual(
      expect.arrayContaining([
        'VERSION',
        'a',
        'renamedB',
        'createUser',
        'UsersService',
        'Role',
        'UserDto',
        'UserId',
        'publicValue',
        'Other',
        'OtherType',
        'PureType',
        'utils',
      ]),
    );
    expect(res.namedExports).not.toContain('default');
    expect(res.names).toContain('default');
    expect(res.typeOnlyNames).toEqual(
      expect.arrayContaining(['UserDto', 'UserId', 'OtherType', 'PureType']),
    );
    expect(res.typeOnlyNames).not.toContain('UsersService');
    expect(res.typeOnlyNames).not.toContain('Other');
  });

  it('follows relative export * chains on disk without executing the module', () => {
    const dir = makeTmpDir();
    fs.writeFileSync(
      path.join(dir, 'service.ts'),
      'export class AuthService {}\nexport interface AuthOptions {}\nexport default AuthService;\n',
    );
    fs.writeFileSync(
      path.join(dir, 'types.ts'),
      'export type Token = string;\n',
    );
    const indexPath = path.join(dir, 'index.ts');
    fs.writeFileSync(
      indexPath,
      [
        "export * from './service.js';",
        "export type * from './types.js';",
        "export * from 'external-pkg';",
      ].join('\n'),
    );

    const res = readIndexExports(indexPath);

    expect(res.namedExports).toEqual(
      expect.arrayContaining(['AuthService', 'AuthOptions', 'Token']),
    );
    // `export *` never re-exports `default`
    expect(res.hasDefault).toBe(false);
    expect(res.typeOnlyNames).toEqual(
      expect.arrayContaining(['AuthOptions', 'Token']),
    );
    expect(res.unresolvedStarReexports).toEqual(['external-pkg']);
  });

  it('handles circular export * chains safely and missing files gracefully', () => {
    const dir = makeTmpDir();
    const aPath = path.join(dir, 'a.ts');
    const bPath = path.join(dir, 'b.ts');
    fs.writeFileSync(aPath, "export const A = 1;\nexport * from './b.js';\n");
    fs.writeFileSync(bPath, "export const B = 2;\nexport * from './a.js';\n");

    const res = readIndexExports(aPath);
    expect(res.namedExports).toEqual(expect.arrayContaining(['A', 'B']));

    const missing = readIndexExports(path.join(dir, 'missing.ts'));
    expect(missing.names).toEqual([]);
    expect(missing.hasDefault).toBe(false);
  });
});
