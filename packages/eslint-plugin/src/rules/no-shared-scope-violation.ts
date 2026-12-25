import path from 'node:path';
import type { Rule } from 'eslint';
import { getConfiguredAliasTargets, getDomainFromFilePath } from '../utils/module-resolver.js';

function isGlobalSharedFilePath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/');
  return /(?:^|\/)shared(?:\/|$)/.test(norm) && !/(?:^|\/)_shared(?:\/|$)/.test(norm);
}

function extractDomainFromSharedPath(resolvedPath: string): string | null {
  const norm = resolvedPath.replace(/\\/g, '/');
  const match = norm.match(/\/([^/]+)\/_shared(?:\/|$)/);
  return match ? match[1] : null;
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
    schema: [
      {
        type: 'object',
        properties: {
          projectRoot: { type: 'string' },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = (context.options[0] ?? {}) as { projectRoot?: string };
    const cwd = options.projectRoot ?? context.cwd ?? process.cwd();
    const filename =
      context.filename ||
      (context as { physicalFilename?: string }).physicalFilename ||
      (context as { getFilename?: () => string }).getFilename?.();
    if (typeof filename !== 'string') {
      return {};
    }

    const isRealFile = filename !== '<input>' && filename !== '<text>';
    const fileDomain = isGlobalSharedFilePath(filename) ? null : getDomainFromFilePath(filename);
    const configuredAliasTargets = getConfiguredAliasTargets(cwd);

    const checkSpecifier = (node: Rule.Node, specifier: string) => {
      const match = specifier.match(/^@([^/]+)\/shared(?:\/|$)/);
      if (match) {
        const importedDomain = match[1];
        if (fileDomain !== importedDomain) {
          context.report({
            node,
            messageId: 'scopeViolation',
            data: { domain: importedDomain },
          });
        }
        return;
      }

      if (isRealFile && (specifier.startsWith('./') || specifier.startsWith('../'))) {
        const resolved = path.resolve(path.dirname(path.resolve(cwd, filename)), specifier);
        const targetDomain = extractDomainFromSharedPath(resolved);
        if (targetDomain && fileDomain !== targetDomain) {
          context.report({
            node,
            messageId: 'scopeViolation',
            data: { domain: targetDomain },
          });
        }
        return;
      }

      if (specifier.startsWith('@') && configuredAliasTargets.size > 0) {
        for (const [aliasKey, absTarget] of configuredAliasTargets.entries()) {
          const base = aliasKey.endsWith('/*') ? aliasKey.slice(0, -2) : aliasKey;
          if (specifier !== base && !specifier.startsWith(`${base}/`)) continue;
          const subpath = specifier === base ? '' : specifier.slice(base.length + 1);
          const resolved = subpath ? path.resolve(absTarget, subpath) : absTarget;
          const targetDomain = extractDomainFromSharedPath(resolved);
          if (targetDomain && fileDomain !== targetDomain) {
            context.report({
              node,
              messageId: 'scopeViolation',
              data: { domain: targetDomain },
            });
            return;
          }
        }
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
