import type { Rule } from 'eslint';
import {
  getActiveKerithAliases,
  getModuleImports,
  getModuleExportsByName,
  getDomainExportsByName,
  isKerithAlias,
  getDomainFromFilePath,
} from '../utils/module-resolver.js';

interface RuleOptions {
  modulesDir?: string;
  projectRoot?: string;
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Ensure cross-module imports use declared dependencies (REGLA-22 alias inclusion).',
      recommended: true,
    },
    messages: {
      undeclaredImport:
        'Module "{{target}}" is not declared in the imports array of your module definition.',
      undeclaredDomainImport:
        'Domain/Alias dependency "{{target}}" is not declared. (Will be an error in v2.0)',
      undeclaredSymbol:
        'Symbol "{{symbol}}" is not declared in exports[] of module "{{target}}".',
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
    const modulesDir = options.modulesDir;
    const cwd = options.projectRoot ?? context.cwd ?? process.cwd();

    const filename =
      context.filename ||
      (context as { physicalFilename?: string }).physicalFilename ||
      (context as { getFilename?: () => string }).getFilename?.();
    if (typeof filename !== 'string') {
      return {};
    }

    const declaredImports = getModuleImports(filename, { modulesDir, cwd });

    if (declaredImports === null) {
      return {};
    }

    const activeAliases = getActiveKerithAliases(cwd);
    const domain = getDomainFromFilePath(filename);
    const ownDomainFacade = domain ? `@${domain}` : undefined;

    return {
      ImportDeclaration(node: { source?: { value?: unknown } }) {
        if (!node.source || typeof node.source.value !== 'string') {
          return;
        }

        const specifier = node.source.value;

        if (ownDomainFacade && specifier === ownDomainFacade) {
          return;
        }

        // Domain facade consumption (@<domain>) — AIE-164 / AIE-165
        if (/^@[a-z0-9-]+$/.test(specifier)) {
          const domainName = specifier.slice(1);
          const domainExports = getDomainExportsByName(domainName, { modulesDir, cwd });
          if (domainExports !== null) {
            if (!declaredImports.includes(specifier) && !declaredImports.includes(domainName)) {
              context.report({
                node: node as Rule.Node,
                messageId: 'undeclaredDomainImport',
                data: { target: specifier },
              });
              return;
            }
            if ((node as any).specifiers) {
              for (const specifierNode of (node as any).specifiers) {
                const importedName = specifierNode.type === 'ImportDefaultSpecifier'
                  ? 'default'
                  : specifierNode.type === 'ImportSpecifier'
                    ? (specifierNode.imported?.name ?? specifierNode.imported?.value)
                    : null;
                if (typeof importedName !== 'string') continue;
                if (!domainExports.includes(importedName)) {
                  context.report({
                    node: specifierNode as unknown as Rule.Node,
                    messageId: 'undeclaredSymbol',
                    data: { symbol: importedName, target: specifier },
                  });
                }
              }
            }
            return;
          }
        }

        if (!isKerithAlias(specifier, activeAliases)) {
          return;
        }

        const parts = specifier.split('/');

        // Depth > 2 handled by no-private-imports
        if (parts.length > 2) {
          return;
        }

        const scope = parts[0];
        let targetModule = parts[1];
        let messageId: 'undeclaredImport' | 'undeclaredDomainImport' = 'undeclaredImport';

        if (scope !== '@modules') {
          targetModule = scope.replace(/^@/, '');
          messageId = 'undeclaredDomainImport';
        }

        if (!targetModule) return;

        if (!declaredImports.includes(targetModule)) {
          context.report({
            node: node as Rule.Node,
            messageId,
            data: { target: targetModule },
          });
          return;
        }

        if (scope === '@modules' && (node as any).specifiers) {
          const targetExports = getModuleExportsByName(targetModule, { modulesDir, cwd });
          if (targetExports === null) return;

          for (const specifierNode of (node as any).specifiers) {
            const importedName = specifierNode.type === 'ImportDefaultSpecifier'
              ? 'default'
              : specifierNode.type === 'ImportSpecifier'
                ? (specifierNode.imported?.name ?? specifierNode.imported?.value)
                : null;
            if (typeof importedName !== 'string') continue;
            if (!targetExports.includes(importedName)) {
              context.report({
                node: specifierNode as unknown as Rule.Node,
                messageId: 'undeclaredSymbol',
                data: { symbol: importedName, target: targetModule },
              });
            }
          }
        }
      },
    };
  },
};

export default rule;
