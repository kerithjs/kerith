import { createRequire } from 'node:module';
import type { Linter } from 'eslint';
import { getLintSeverity } from '@kerith/core/internal';
import noUndeclaredImports from './rules/no-undeclared-imports.js';
import noOwnDomainFacadeImports from './rules/no-own-domain-facade-imports.js';
import noUndeclaredShared from './rules/no-undeclared-shared.js';
import noSharedScopeViolation from './rules/no-shared-scope-violation.js';
import noSharedImportsBusiness from './rules/no-shared-imports-business.js';
import noDeepImports from './rules/no-deep-imports.js';
import noPrivateImportsDefault, { noIndexHygiene } from './rules/no-private-imports.js';
import noRelativeBoundary from './rules/no-relative-boundary.js';
import noDomainBoundary from './rules/no-domain-boundary.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');

const defaultRules = {
  'kerith/no-private-imports': getLintSeverity('kerith/no-private-imports'),
  'kerith/no-relative-boundary': getLintSeverity('kerith/no-relative-boundary'),
  'kerith/no-domain-boundary': getLintSeverity('kerith/no-domain-boundary'),
  'kerith/no-undeclared-imports': getLintSeverity('kerith/no-undeclared-imports'),
  'kerith/no-own-domain-facade-imports': getLintSeverity('kerith/no-own-domain-facade-imports'),
  'kerith/no-undeclared-shared': getLintSeverity('kerith/no-undeclared-shared'),
  'kerith/no-shared-scope-violation': getLintSeverity('kerith/no-shared-scope-violation'),
  'kerith/no-shared-imports-business': getLintSeverity('kerith/no-shared-imports-business'),
  'kerith/no-deep-imports': [getLintSeverity('kerith/no-deep-imports'), { maxDepth: 3 }],
  'kerith/no-index-hygiene': getLintSeverity('kerith/no-index-hygiene'),
} satisfies Linter.RulesRecord;

const plugin = {
  meta: {
    name: '@kerith/eslint-plugin',
    version,
  },
  rules: {
    'no-private-imports': noPrivateImportsDefault,
    'no-relative-boundary': noRelativeBoundary,
    'no-domain-boundary': noDomainBoundary,
    'no-undeclared-imports': noUndeclaredImports,
    'no-own-domain-facade-imports': noOwnDomainFacadeImports,
    'no-undeclared-shared': noUndeclaredShared,
    'no-shared-scope-violation': noSharedScopeViolation,
    'no-shared-imports-business': noSharedImportsBusiness,
    'no-deep-imports': noDeepImports,
    'no-index-hygiene': noIndexHygiene,
  },
  configs: {},
};

plugin.configs = {
  recommended: {
    plugins: { kerith: plugin },
    rules: defaultRules,
  },
  'recommended-ts': {
    plugins: { kerith: plugin },
    rules: defaultRules,
  },
};

export default plugin;
