import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModuleGraph } from '../../src/cli/lib/graph-builder.js';
import { detectViolations, ViolationType } from '../../src/cli/lib/violations.js';

describe('Fase 3 — contract by symbol', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  function makeGraph(symbol: string): ModuleGraph {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-contract-symbol-'));
    tmpDirs.push(root);
    const usersDir = path.join(root, 'src/modules/users');
    fs.mkdirSync(usersDir, { recursive: true });

    return {
      domains: [],
      submodules: [],
      modules: [
        {
          name: 'orders', dirPath: path.join(root, 'src/modules/orders'),
          indexPath: path.join(root, 'src/modules/orders/index.ts'),
          declaredImports: ['users'], declaredExports: [], actualImports: [{
            specifier: '@modules/users',
            file: path.join(root, 'src/modules/orders/orders.service.ts'),
            line: 1,
            symbols: [{ name: symbol, local: symbol, isTypeOnly: false }],
          }], internalIdentifiers: [],
        },
        {
          name: 'users', dirPath: usersDir, indexPath: path.join(usersDir, 'index.ts'),
          declaredImports: [], declaredExports: symbol === 'UserService' ? ['UserService'] : ['PublicUserService'],
          actualImports: [], internalIdentifiers: [],
        },
      ],
    };
  }

  function addProfileSubModule(graph: ModuleGraph): string {
    const parent = graph.modules[1];
    const dirPath = path.join(parent.dirPath, 'submodules/profile');
    fs.mkdirSync(dirPath, { recursive: true });
    graph.submodules.push({
      name: 'profile',
      parentModule: parent.name,
      dirPath,
      indexPath: path.join(dirPath, 'index.ts'),
      declaredImports: [],
      actualImports: [],
      internalIdentifiers: [],
    });
    return dirPath;
  }

  it('accepts an imported symbol declared in exports[]', () => {
    const violations = detectViolations(makeGraph('UserService'));
    expect(violations.filter(v => v.type === ViolationType.UNDECLARED_IMPORT)).toHaveLength(0);
  });

  it('rejects an imported symbol absent from exports[]', () => {
    const violations = detectViolations(makeGraph('UserRepository'));
    const undeclared = violations.filter(v => v.type === ViolationType.UNDECLARED_IMPORT);
    expect(undeclared).toHaveLength(1);
    expect(undeclared[0].message).toContain('UserRepository');
  });

  it('rejects imports when the target module has an empty exports[] contract', () => {
    const graph = makeGraph('UserService');
    graph.modules[1].declaredExports = [];

    const undeclared = detectViolations(graph).filter(v => v.type === ViolationType.UNDECLARED_IMPORT);
    expect(undeclared).toHaveLength(1);
    expect(undeclared[0].message).toContain('UserService');
  });

  it('rejects index exports omitted from the parent module contract', () => {
    const graph = makeGraph('UserService');
    const target = graph.modules[1];
    graph.modules[0].actualImports = [];
    target.declaredExports = ['PublicUserService'];
    fs.writeFileSync(target.indexPath, [
      "import { Module } from '@kerith/core';",
      "Module('users', { exports: ['PublicUserService'] });",
      "export { PublicUserService } from './public-user.service.js';",
      "export { UserRepository } from './internal/user.repository.js';",
    ].join('\n'));

    const violations = detectViolations(graph);
    expect(violations.some(v =>
      v.type === ViolationType.UNDECLARED_EXPORT &&
      v.module === 'users' &&
      v.message.includes('UserRepository')
    )).toBe(true);
  });

  it('allows a public SubModule symbol re-exported by the parent index', () => {
    const graph = makeGraph('UserService');
    const target = graph.modules[1];
    addProfileSubModule(graph);
    fs.writeFileSync(target.indexPath, [
      "import { Module } from '@kerith/core';",
      "Module('users', { exports: ['UserService'] });",
      "export { UserService } from './submodules/profile/index.js';",
    ].join('\n'));

    const undeclared = detectViolations(graph).filter(v => v.type === ViolationType.UNDECLARED_IMPORT);
    expect(undeclared).toHaveLength(0);
  });

  it('requires declared SubModule symbols to be re-exported by the parent index', () => {
    const graph = makeGraph('UserService');
    const target = graph.modules[1];
    addProfileSubModule(graph);
    fs.writeFileSync(target.indexPath, [
      "import { Module } from '@kerith/core';",
      "Module('users', { exports: ['UserService'] });",
    ].join('\n'));

    expect(detectViolations(graph).some(v =>
      v.type === ViolationType.EXPORT_MISMATCH &&
      v.module === 'users' &&
      v.message.includes('UserService')
    )).toBe(true);
  });

  it('keeps existing consumers valid when a public export is added', () => {
    const graph = makeGraph('UserService');
    const target = graph.modules[1];
    addProfileSubModule(graph);
    target.declaredExports = ['UserService', 'NewPublicUserService'];
    fs.writeFileSync(target.indexPath, [
      "import { Module } from '@kerith/core';",
      "Module('users', { exports: ['UserService', 'NewPublicUserService'] });",
      "export { UserService, NewPublicUserService } from './submodules/profile/index.js';",
    ].join('\n'));

    const contractViolations = detectViolations(graph).filter(v =>
      v.type === ViolationType.UNDECLARED_IMPORT ||
      v.type === ViolationType.UNDECLARED_EXPORT ||
      v.type === ViolationType.EXPORT_MISMATCH
    );
    expect(contractViolations).toHaveLength(0);
  });

  it('does not infer an export contract from a non-literal exports option', () => {
    const graph = makeGraph('UserService');
    const target = graph.modules[1];
    fs.writeFileSync(target.indexPath, [
      "Module('users', { exports: getPublicExports() });",
      "export { UserService } from './users.service.js';",
    ].join('\n'));

    const violations = detectViolations(graph);
    expect(violations.some(v => v.type === ViolationType.MODULE_NON_LITERAL_OPTIONS)).toBe(true);
    expect(violations.some(v =>
      v.type === ViolationType.UNDECLARED_EXPORT ||
      v.type === ViolationType.EXPORT_MISMATCH
    )).toBe(false);
  });
});
