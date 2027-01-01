import type { Rule } from 'eslint';
import { isArchitectureIndex, isSharedPath } from './index-utils.js';

const DECLARATION_TYPES = new Set([
  'VariableDeclaration',
  'FunctionDeclaration',
  'ClassDeclaration',
  'TSEnumDeclaration',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
]);

const ALLOWED_DECLARATION_CALLS = new Set(['Domain', 'Module', 'SubModule']);

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Keep business logic out of module, domain, and submodule index files.',
      recommended: true,
    },
    messages: {
      declaration: 'Move declarations and implementation out of this index file.',
      executable: 'Move executable logic out of this index file.',
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename;
    if (!isArchitectureIndex(filename) || isSharedPath(filename)) return {};

    return {
      Program(program: any) {
        for (const statement of program.body ?? []) {
          const declaration =
            statement.type === 'ExportNamedDeclaration'
              ? statement.declaration
              : statement;
          if (declaration && DECLARATION_TYPES.has(declaration.type)) {
            context.report({ node: statement, messageId: 'declaration' });
            continue;
          }

          if (statement.type !== 'ExpressionStatement') continue;
          const expression = statement.expression;
          const isAllowedCall =
            expression?.type === 'CallExpression' &&
            expression.callee?.type === 'Identifier' &&
            ALLOWED_DECLARATION_CALLS.has(expression.callee.name);
          if (!isAllowedCall) {
            context.report({ node: statement, messageId: 'executable' });
          }
        }
      },
    };
  },
};

export default rule;
