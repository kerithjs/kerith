import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import type { ModuleOptions, DomainOptions } from '../../src/index.js';

const CORE_ROOT = path.resolve(import.meta.dirname, '../..');
const CORE_INDEX_TS = path.join(CORE_ROOT, 'src/index.ts');

function typecheckSnippet(code: string): ts.Diagnostic[] {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-type-surface-'));
  try {
    const filePath = path.join(tmpDir, 'check.ts');
    fs.writeFileSync(filePath, code);

    const compilerOptions: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      baseUrl: CORE_ROOT,
      paths: {
        '@kerith/core': [CORE_INDEX_TS],
      },
    };

    const host = ts.createCompilerHost(compilerOptions);
    const program = ts.createProgram([filePath], compilerOptions, host);
    return ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.file?.fileName === filePath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('Fase 3 — Base types (KerithModules & KerithDomains)', () => {
  afterEach(() => {
    // No shared state
  });

  it('ModuleOptions and DomainOptions have default generics compatible with plain string[]', () => {
    const modOpts: ModuleOptions = {
      imports: ['anything', '@anydomain'],
      exports: ['Anything'],
      shared: ['@shared'],
    };
    const domOpts: DomainOptions = {
      exports: ['FacadeSymbol'],
      description: 'Billing domain',
    };
    expect(modOpts.imports).toHaveLength(2);
    expect(domOpts.exports).toHaveLength(1);
  });

  it('accepts arbitrary strings for imports and exports when KerithModules/KerithDomains are not augmented', () => {
    const diagnostics = typecheckSnippet(`
      import { Module, Domain } from '@kerith/core';

      Module('orders', {
        imports: ['users', '@billing'],
        exports: ['OrderService', 'createOrder'],
        shared: ['@shared'],
      });

      Domain('billing', {
        exports: ['OrderService'],
      });
    `);
    expect(diagnostics.map((d) => d.messageText)).toEqual([]);
  });

  it('enforces imports and NoInfer<exports> when KerithModules and KerithDomains are augmented, while allowing ungenerated modules/domains', () => {
    const validDiagnostics = typecheckSnippet(`
      import { Module, Domain } from '@kerith/core';

      declare module '@kerith/core' {
        interface KerithModules {
          orders: 'OrderService' | 'createOrder';
          users: 'UserService';
        }
        interface KerithDomains {
          billing: 'OrderService' | 'createOrder';
        }
      }

      // Known module with valid imports & exports
      Module('orders', {
        imports: ['users', '@billing'],
        exports: ['OrderService'],
      });

      // Brand-new module not yet in KerithModules
      Module('payments', {
        imports: ['orders', '@billing'],
        exports: ['AnythingNew'],
      });

      // Known domain with valid facade export
      Domain('billing', {
        exports: ['OrderService'],
      });

      // Brand-new domain not yet in KerithDomains
      Domain('shipping', {
        exports: ['TrackingService'],
      });
    `);
    expect(validDiagnostics.map((d) => d.messageText)).toEqual([]);

    const invalidImport = typecheckSnippet(`
      import { Module } from '@kerith/core';
      declare module '@kerith/core' {
        interface KerithModules {
          orders: 'OrderService';
          users: 'UserService';
        }
      }
      Module('orders', { imports: ['nonexistent'] });
    `);
    expect(invalidImport.length).toBeGreaterThan(0);

    const invalidModuleExport = typecheckSnippet(`
      import { Module } from '@kerith/core';
      declare module '@kerith/core' {
        interface KerithModules {
          orders: 'OrderService';
        }
      }
      Module('orders', { exports: ['WrongExport'] });
    `);
    expect(invalidModuleExport.length).toBeGreaterThan(0);

    const invalidDomainExport = typecheckSnippet(`
      import { Domain } from '@kerith/core';
      declare module '@kerith/core' {
        interface KerithDomains {
          billing: 'OrderService';
        }
      }
      Domain('billing', { exports: ['WrongExport'] });
    `);
    expect(invalidDomainExport.length).toBeGreaterThan(0);
  });

  it('uses generated KerithModules and KerithDomains names for Service, Repository, and Schema options', () => {
    const valid = typecheckSnippet(`
      import { Service, Repository, Schema } from '@kerith/core';
      declare module '@kerith/core' {
        interface KerithModules {
          orders: 'OrderService';
        }
        interface KerithDomains {
          billing: 'OrderService';
        }
      }

      Service('OrderService', { module: 'orders', domain: 'billing' });
      Repository('OrderRepo', { module: 'orders', domain: 'billing', source: 'database' });
      Schema('OrderSchema', { module: 'orders', domain: 'billing', library: 'zod' });
    `);
    expect(valid.map((d) => d.messageText)).toEqual([]);

    const invalid = typecheckSnippet(`
      import { Service } from '@kerith/core';
      declare module '@kerith/core' {
        interface KerithModules {
          orders: 'OrderService';
        }
        interface KerithDomains {
          billing: 'OrderService';
        }
      }

      Service('OrderService', { module: 'nonexistent', domain: 'unknown' });
    `);
    expect(invalid.length).toBe(2);
  });
});
