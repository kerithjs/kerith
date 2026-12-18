import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectIndexHygieneViolations } from '../../src/cli/lib/violations.js';
import type { ModuleGraph } from '../../src/cli/lib/graph-builder.js';

describe('Fase 2 — index hygiene', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('detects R044, R060, R111, R109, R110 and R306 in a module index', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-index-hygiene-'));
    tmpDirs.push(root);
    const moduleDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(moduleDir, { recursive: true });
    const indexPath = path.join(moduleDir, 'index.ts');
    fs.writeFileSync(indexPath, [
      "import { Module } from '@kerith/core';",
      'const dynamic = ["auth"];',
      "Module('users', { imports: dynamic, exports: ['UserService', name], shared: ['@shared'] });",
      'export default UserService;',
      "export * from './service.js';",
      "export * as namespaceExport from './service.js';",
      "export { UserService as default } from './user.service.js';",
      "export { AuthService } from '@modules/auth';",
      "export { SharedThing } from '@shared';",
      "export { DomainThing } from '@billing/shared';",
      'export const EXTRA = 1;',
    ].join('\n'));

    const graph: ModuleGraph = {
      domains: [],
      modules: [{
        name: 'users',
        dirPath: moduleDir,
        indexPath,
        declaredImports: [],
        actualImports: [],
        internalIdentifiers: [],
        declaredExports: ['UserService'],
      }],
      submodules: [],
    };

    const types = detectIndexHygieneViolations(graph, root).map(v => v.type);

    expect(types).toContain('module-non-literal-options');
    expect(types).toContain('export-default-forbidden');
    expect(types).toContain('export-star-forbidden');
    expect(types).toContain('cross-module-reexport');
    expect(types).toContain('global-shared-reexport');
    expect(types).toContain('domain-shared-reexport');
    expect(types).toContain('index-business-logic');
  });

  it('checks domain facades and shared indexes for star/default reexports', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-index-facades-'));
    tmpDirs.push(root);

    const domainDir = path.join(root, 'src', 'billing');
    const sharedDir = path.join(domainDir, '_shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    const domainIndex = path.join(domainDir, 'index.ts');
    const sharedIndex = path.join(sharedDir, 'index.ts');
    fs.writeFileSync(domainIndex, "export { InvoiceService } from './invoice.js';\n");
    fs.writeFileSync(sharedIndex, [
      "export * as utils from './utils.js';",
      "export { SharedService as default } from './shared.service.js';",
    ].join('\n'));

    const graph: ModuleGraph = {
      domains: [{
        name: 'billing',
        dirPath: domainDir,
        indexPath: domainIndex,
        modules: [],
      }],
      modules: [],
      submodules: [],
    };

    const types = detectIndexHygieneViolations(graph, root).map(v => v.type);
    expect(types).toContain('export-star-forbidden');
    expect(types).toContain('export-default-forbidden');
  });

  it('accepts a module index with Module() and named reexports only', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-index-clean-'));
    tmpDirs.push(root);
    const moduleDir = path.join(root, 'src', 'modules', 'users');
    fs.mkdirSync(moduleDir, { recursive: true });
    const indexPath = path.join(moduleDir, 'index.ts');
    fs.writeFileSync(indexPath, [
      "import { Module } from '@kerith/core';",
      "Module('users', { imports: ['auth'], exports: ['UserService'], shared: [] });",
      "export { UserService } from './user.service.js';",
    ].join('\n'));

    const graph: ModuleGraph = {
      domains: [],
      modules: [{
        name: 'users',
        dirPath: moduleDir,
        indexPath,
        declaredImports: [],
        actualImports: [],
        internalIdentifiers: [],
        declaredExports: ['UserService'],
      }],
      submodules: [],
    };

    expect(detectIndexHygieneViolations(graph, root)).toEqual([]);
  });

  it('R283: allows global shared/index.ts to export types, interfaces, functions, constants, and classes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-index-shared-r283-'));
    tmpDirs.push(root);
    const sharedDir = path.join(root, 'src', 'shared');
    fs.mkdirSync(sharedDir, { recursive: true });
    const sharedIndex = path.join(sharedDir, 'index.ts');
    fs.writeFileSync(sharedIndex, [
      'export type SharedId = string;',
      'export interface SharedConfig { enabled: boolean }',
      'export const DEFAULT_TIMEOUT = 5000;',
      'export function formatCurrency(amount: number): string { return String(amount); }',
      'export class SharedHelper {}',
      "export { helperFn } from './internal.js';",
    ].join('\n'));

    const graph: ModuleGraph = {
      domains: [],
      modules: [],
      submodules: [],
    };

    expect(detectIndexHygieneViolations(graph, root)).toEqual([]);
  });

  it('R303: allows domain _shared/index.ts to export values and types without SHARED_INDEX_NOT_TYPES or index-business-logic', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-index-domain-shared-r303-'));
    tmpDirs.push(root);
    const domainSharedDir = path.join(root, 'src', 'billing', '_shared');
    fs.mkdirSync(domainSharedDir, { recursive: true });
    const domainSharedIndex = path.join(domainSharedDir, 'index.ts');
    fs.writeFileSync(domainSharedIndex, [
      'export type BillingSharedId = string;',
      'export interface BillingConfig { currency: string }',
      'export const BILLING_TAX_RATE = 0.21;',
      'export function calcTax(amount: number): number { return amount * BILLING_TAX_RATE; }',
      'export class BillingClock {}',
      "export { helperFn } from './internal.js';",
    ].join('\n'));

    const graph: ModuleGraph = {
      domains: [],
      modules: [],
      submodules: [],
    };

    expect(detectIndexHygieneViolations(graph, root)).toEqual([]);
  });
});
