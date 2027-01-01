import { describe, it, expect } from 'vitest';
import * as corePublic from '../../src/index.js';

const EXPECTED_PUBLIC_EXPORTS = [
  'Controller',
  'Domain',
  'KERITH_VERSION',
  'KerithError',
  'Module',
  'RESERVED_ALIASES',
  'Repository',
  'Schema',
  'Service',
  'SubModule',
  'buildDocsUrl',
  'createApp',
  'createDiagnostic',
  'createLogger',
  'defineConfig',
  'getAliases',
  'getPreloadConfig',
  'isPreloaderActive',
  'isValidAliasKey',
  'resolveAlias',
  'useHttpLogger',
  'useLogger',
] as const;

describe('Public API surface (@kerith/core)', () => {
  it('exposes the exact expected set of public runtime exports', () => {
    const actualExports = Object.keys(corePublic).sort();
    expect(actualExports).toEqual([...EXPECTED_PUBLIC_EXPORTS].sort());
  });
});
