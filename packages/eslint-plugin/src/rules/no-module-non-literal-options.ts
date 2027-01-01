import type { Rule } from 'eslint';
import { isArchitectureIndex } from './index-utils.js';

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require literal arrays in Module() and Domain() architecture options.',
      recommended: true,
    },
    messages: {
      nonLiteralOptions: '{{callee}}() option "{{key}}" must be a literal array of text values.',
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename;
    if (!isArchitectureIndex(filename)) return {};

    return {
      CallExpression(node: any) {
        const calleeName = node.callee?.type === 'Identifier' ? node.callee.name : null;
        if (calleeName !== 'Module' && calleeName !== 'Domain') return;

        const options = node.arguments?.[1];
        if (options?.type !== 'ObjectExpression') return;
        const allowedKeys = calleeName === 'Domain' ? ['exports'] : ['imports', 'exports', 'shared'];

        for (const property of options.properties ?? []) {
          if (property.type !== 'Property') continue;
          const key = property.key?.type === 'Identifier'
            ? property.key.name
            : property.key?.type === 'Literal'
              ? String(property.key.value)
              : null;
          if (!key || !allowedKeys.includes(key)) continue;

          const value = property.value;
          const invalid =
            value?.type !== 'ArrayExpression' ||
            value.elements.some((element: any) =>
              !element ||
              !(
                (element.type === 'Literal' && typeof element.value === 'string') ||
                (element.type === 'TemplateLiteral' && element.expressions.length === 0)
              ),
            );
          if (invalid) {
            context.report({
              node: property,
              messageId: 'nonLiteralOptions',
              data: { callee: calleeName, key },
            });
          }
        }
      },
    };
  },
};

export default rule;
