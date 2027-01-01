import type { Rule } from 'eslint';
import { isArchitectureIndex } from './index-utils.js';

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid default exports from architecture index files.',
      recommended: true,
    },
    messages: {
      defaultForbidden: 'Default exports are forbidden in an architecture index.',
    },
    schema: [],
  },
  create(context) {
    if (!isArchitectureIndex(context.filename)) return {};

    return {
      ExportDefaultDeclaration(node: Rule.Node) {
        context.report({ node, messageId: 'defaultForbidden' });
      },
      ExportNamedDeclaration(node: any) {
        if (
          node.specifiers?.some((specifier: any) => {
            const name = specifier.exported?.name ?? specifier.exported?.value;
            return name === 'default';
          })
        ) {
          context.report({ node, messageId: 'defaultForbidden' });
        }
      },
    };
  },
};

export default rule;
