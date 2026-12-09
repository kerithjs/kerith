import type { Rule } from 'eslint';
import path from 'node:path';
import { getDomainFromFilePath, getModuleImports } from '../utils/module-resolver.js';

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow declaring or importing a module own-domain facade.',
      recommended: true,
    },
    messages: {
      domainBypass:
        'Code within domain "{{domain}}" declares or imports its own domain facade. Declare the specific module dependency instead.',
    },
    schema: [],
  },
  create(context) {
    const filename =
      context.filename ||
      (context as { physicalFilename?: string }).physicalFilename ||
      (context as { getFilename?: () => string }).getFilename?.();
    if (typeof filename !== 'string') return {};

    const cwd = context.cwd ?? process.cwd();
    const domain = getDomainFromFilePath(filename);
    if (!domain) return {};

    const ownDomainFacade = `@${domain}`;
    const declaredImports = getModuleImports(filename, { cwd });
    if (declaredImports === null) return {};
    let importedFacade = false;

    const report = (node: Rule.Node) => {
      context.report({
        node,
        messageId: 'domainBypass',
        data: { domain },
      });
    };

    return {
      ImportDeclaration(node: { source?: { value?: unknown } }) {
        if (node.source?.value !== ownDomainFacade) return;
        importedFacade = true;
        report(node as Rule.Node);
      },
      'Program:exit'() {
        if (
          path.basename(filename).startsWith('index.') &&
          declaredImports.includes(ownDomainFacade) &&
          !importedFacade
        ) {
          context.report({
            loc: { line: 1, column: 0 },
            messageId: 'domainBypass',
            data: { domain },
          });
        }
      },
    };
  },
};

export default rule;
