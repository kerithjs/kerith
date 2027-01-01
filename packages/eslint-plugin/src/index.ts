import { createRequire } from 'node:module';
import type { Linter } from 'eslint';
import { getLintSeverity, loadConfig, type SeverityOverrides } from '@kerith/core/internal';
import noUndeclaredImports from './rules/no-undeclared-imports.js';
import noOwnDomainFacadeImports from './rules/no-own-domain-facade-imports.js';
import noUndeclaredShared from './rules/no-undeclared-shared.js';
import noSharedScopeViolation from './rules/no-shared-scope-violation.js';
import noSharedImportsBusiness from './rules/no-shared-imports-business.js';
import noDeepImports from './rules/no-deep-imports.js';
import noPrivateImportsDefault, { noIndexHygiene } from './rules/no-private-imports.js';
import noRelativeBoundary from './rules/no-relative-boundary.js';
import noDomainBoundary from './rules/no-domain-boundary.js';
import noModuleNonLiteralOptions from './rules/no-module-non-literal-options.js';
import noExportDefault from './rules/no-export-default.js';
import noExportStar from './rules/no-export-star.js';
import noIndexBusinessLogic from './rules/no-index-business-logic.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');

function createRuleConfig(overrides?: SeverityOverrides): Linter.RulesRecord {
  return {
    'kerith/no-private-imports': getLintSeverity('kerith/no-private-imports', overrides),
    'kerith/no-relative-boundary': getLintSeverity('kerith/no-relative-boundary', overrides),
    'kerith/no-domain-boundary': getLintSeverity('kerith/no-domain-boundary', overrides),
    'kerith/no-undeclared-imports': getLintSeverity('kerith/no-undeclared-imports', overrides),
    'kerith/no-own-domain-facade-imports': getLintSeverity('kerith/no-own-domain-facade-imports', overrides),
    'kerith/no-undeclared-shared': getLintSeverity('kerith/no-undeclared-shared', overrides),
    'kerith/no-shared-scope-violation': getLintSeverity('kerith/no-shared-scope-violation', overrides),
    'kerith/no-shared-imports-business': getLintSeverity('kerith/no-shared-imports-business', overrides),
    'kerith/no-deep-imports': [getLintSeverity('kerith/no-deep-imports', overrides), { maxDepth: 3 }],
    'kerith/no-index-hygiene': getLintSeverity('kerith/no-index-hygiene', overrides),
    'kerith/no-module-non-literal-options': getLintSeverity('kerith/no-module-non-literal-options', overrides),
    'kerith/no-export-default': getLintSeverity('kerith/no-export-default', overrides),
    'kerith/no-export-star': getLintSeverity('kerith/no-export-star', overrides),
    'kerith/no-index-business-logic': getLintSeverity('kerith/no-index-business-logic', overrides),
  } satisfies Linter.RulesRecord;
}

const defaultRules = createRuleConfig();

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
    'no-module-non-literal-options': noModuleNonLiteralOptions,
    'no-export-default': noExportDefault,
    'no-export-star': noExportStar,
    'no-index-business-logic': noIndexBusinessLogic,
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

export async function createRecommendedConfig(
  options: { cwd?: string } = {},
): Promise<{ plugins: { kerith: typeof plugin }; rules: Linter.RulesRecord }> {
  const config = await loadConfig({ cwd: options.cwd });
  return {
    plugins: { kerith: plugin },
    rules: createRuleConfig(config.severityOverrides),
  };
}

export default plugin;
