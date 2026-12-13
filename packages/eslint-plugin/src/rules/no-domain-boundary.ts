import type { Rule } from 'eslint';
import {
  getActiveKerithAliases,
  getDomainFromFilePath,
  getModuleImports,
} from '../utils/module-resolver.js';

const NON_DOMAIN_SCOPES = new Set([
  'modules',
  'shared',
  'config',
  'client',
  'store',
  'provider',
  'adapter',
]);

interface RuleOptions {
  modulesDir?: string;
  projectRoot?: string;
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow cross-domain imports bypassing domain facades or boundaries.',
      recommended: true,
    },
    messages: {
      domainBoundary:
        'Domain boundary violation: "{{specifier}}" crosses into domain "{{targetDomain}}" from "{{sourceDomain}}".',
    },
    schema: [
      {
        type: 'object',
        properties: {
          modulesDir: { type: 'string' },
          projectRoot: { type: 'string' },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = (context.options[0] ?? {}) as RuleOptions;
    const cwd = options.projectRoot ?? context.cwd ?? process.cwd();

    const filename =
      context.filename ||
      (context as { physicalFilename?: string }).physicalFilename ||
      (context as { getFilename?: () => string }).getFilename?.();
    if (typeof filename !== 'string' || filename === '<input>' || filename === '<text>') {
      return {};
    }

    const declaredImports = getModuleImports(filename, { modulesDir: options.modulesDir, cwd });
    const sourceDomain = getDomainFromFilePath(filename);
    const activeAliases = new Set(getActiveKerithAliases(cwd));

    const checkSpecifier = (node: Rule.Node, specifier: string) => {
      if (!specifier.startsWith('@')) return;

      const parts = specifier.split('/');
      const scope = parts[0].slice(1);
      if (!scope || NON_DOMAIN_SCOPES.has(scope)) return;
      if (!activeAliases.has(`@${scope}`)) return;

      // @{domain}/shared is handled by no-shared-scope-violation
      if (parts.length > 1 && parts[1] === 'shared') return;

      if (scope === (sourceDomain ?? undefined)) return;

      // Bare domain facade @{domain} is allowed if declared in imports[]
      if (parts.length === 1 && declaredImports?.includes(`@${scope}`)) {
        return;
      }

      context.report({
        node,
        messageId: 'domainBoundary',
        data: {
          specifier,
          targetDomain: scope,
          sourceDomain: sourceDomain ?? 'none',
        },
      });
    };

    return {
      ImportDeclaration(node) {
        if (typeof node.source?.value === 'string') {
          checkSpecifier(node as unknown as Rule.Node, node.source.value);
        }
      },
      ImportExpression(node) {
        const src = node.source as { type?: string; value?: unknown } | undefined;
        if (src?.type === 'Literal' && typeof src.value === 'string') {
          checkSpecifier(node as unknown as Rule.Node, src.value);
        }
      },
      CallExpression(node) {
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'require' &&
          node.arguments.length === 1 &&
          node.arguments[0]?.type === 'Literal' &&
          typeof node.arguments[0].value === 'string'
        ) {
          checkSpecifier(node as unknown as Rule.Node, node.arguments[0].value);
        }
      },
    };
  },
};

export default rule;
