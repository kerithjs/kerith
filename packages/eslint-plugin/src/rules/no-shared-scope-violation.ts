import type { Rule } from 'eslint';
import { getDomainFromFilePath } from '../utils/module-resolver.js';

function isGlobalSharedFilePath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/');
  return /(?:^|\/)shared(?:\/|$)/.test(norm) && !/(?:^|\/)_shared(?:\/|$)/.test(norm);
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Ensure @{domain}/shared imports are only made within the same domain.',
      recommended: true,
    },
    messages: {
      scopeViolation: "'@{{domain}}/shared' is only available within the '{{domain}}' domain.",
    },
    schema: [],
  },
  create(context) {
    const filename =
      context.filename ||
      (context as { physicalFilename?: string }).physicalFilename ||
      (context as { getFilename?: () => string }).getFilename?.();
    if (typeof filename !== 'string') {
      return {};
    }

    const fileDomain = isGlobalSharedFilePath(filename) ? null : getDomainFromFilePath(filename);

    const checkSpecifier = (node: Rule.Node, specifier: string) => {
      const match = specifier.match(/^@([^/]+)\/shared(?:\/|$)/);
      if (!match) return;

      const importedDomain = match[1];
      if (fileDomain !== importedDomain) {
        context.report({
          node,
          messageId: 'scopeViolation',
          data: { domain: importedDomain },
        });
      }
    };

    return {
      ImportDeclaration(node: { source?: { value?: unknown } }) {
        if (typeof node.source?.value === 'string') {
          checkSpecifier(node as Rule.Node, node.source.value);
        }
      },
      ImportExpression(node) {
        const src = node.source as { type?: string; value?: unknown } | undefined;
        if (src?.type === 'Literal' && typeof src.value === 'string') {
          checkSpecifier(node as unknown as Rule.Node, src.value);
        }
      },
      ExportNamedDeclaration(node) {
        if (typeof node.source?.value === 'string') {
          checkSpecifier(node as unknown as Rule.Node, node.source.value);
        }
      },
      ExportAllDeclaration(node) {
        if (typeof node.source?.value === 'string') {
          checkSpecifier(node as unknown as Rule.Node, node.source.value);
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
