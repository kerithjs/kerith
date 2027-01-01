import type { Rule } from 'eslint';
import { isArchitectureIndex } from './index-utils.js';

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid export-star declarations from architecture index files.',
      recommended: true,
    },
    messages: {
      starForbidden: 'export * is forbidden in an architecture index; use explicit named exports.',
    },
    schema: [],
  },
  create(context) {
    if (!isArchitectureIndex(context.filename)) return {};

    return {
      ExportAllDeclaration(node: Rule.Node) {
        context.report({ node, messageId: 'starForbidden' });
      },
    };
  },
};

export default rule;
