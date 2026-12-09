import path from 'node:path';
import type { Rule } from 'eslint';
import {
  findModuleRoot,
  inferCrossModuleTarget,
  isRelativeBoundaryCrossing,
} from '../utils/module-resolver.js';

interface RuleOptions {
  modulesDir?: string;
  /** Project root for resolving modules and config. Defaults to ESLint cwd. */
  projectRoot?: string;
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow deep @-alias imports and relative imports that cross module boundaries.',
      recommended: true,
    },
    messages: {
      noPrivateImport:
        'Private import detected: "{{path}}". Use the public index of the module.',
      relativeBoundary:
        'Relative path "{{path}}" crosses the module boundary. Use @modules/{{target}} instead.',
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

    function getFilePath(): string | null {
      const filepath =
        context.filename ||
        (context as { physicalFilename?: string }).physicalFilename ||
        (context as { getFilename?: () => string }).getFilename?.();
      return typeof filepath === 'string' ? filepath : null;
    }

    return {
      ImportDeclaration(node: { source?: { value?: unknown } }) {
        if (!node.source || typeof node.source.value !== 'string') {
          return;
        }

        const specifier = node.source.value;
        const filePath = getFilePath();
        if (!filePath) return;

        if (specifier.startsWith('./') || specifier.startsWith('../')) {
          const moduleRoot = findModuleRoot(filePath, cwd, modulesDir);
          if (!moduleRoot) return;

          if (isRelativeBoundaryCrossing(specifier, filePath, moduleRoot)) {
            const resolved = path.resolve(path.dirname(path.resolve(filePath)), specifier);
            const target = inferCrossModuleTarget(resolved, moduleRoot, modulesDir, cwd);
            context.report({
              node: node as Rule.Node,
              messageId: 'relativeBoundary',
              data: { path: specifier, target },
            });
          }
          return;
        }

        if (!specifier.startsWith('@modules/')) {
          return;
        }

        const parts = specifier.split('/');
        if (parts.length > 2) {
          context.report({
            node: node as Rule.Node,
            messageId: 'noPrivateImport',
            data: { path: specifier },
          });
        }
      },
    };
  },
};

export const noIndexHygiene: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Enforce static, declarative module index files.',
      recommended: true,
    },
    messages: {
      nonLiteralOptions: 'Module() option "{{key}}" must be a literal array of text values.',
      defaultForbidden: 'export default is forbidden in a module index.',
      starForbidden: 'export * is forbidden in a module index.',
      crossModuleReexport: 'A module index cannot reexport symbols from another module via "{{specifier}}".',
      globalSharedReexport: 'A module index cannot reexport global shared symbols via "{{specifier}}".',
      domainSharedReexport: 'A module index cannot reexport domain shared symbols via "{{specifier}}".',
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename ||
      (context as { physicalFilename?: string }).physicalFilename ||
      (context as { getFilename?: () => string }).getFilename?.() || '';

    if (!/[/\\]index\.(?:ts|tsx|js|jsx|mts|mjs)$/.test(filename)) {
      return {};
    }

    return {
      CallExpression(node: any) {
        if (node.callee?.type !== 'Identifier' || node.callee.name !== 'Module') return;
        const options = node.arguments?.[1];
        if (options?.type !== 'ObjectExpression') return;

        for (const prop of options.properties) {
          if (prop.type !== 'Property') continue;
          const key = prop.key?.type === 'Identifier'
            ? prop.key.name
            : prop.key?.type === 'Literal'
              ? String(prop.key.value)
              : null;
          if (!key || !['imports', 'exports', 'shared'].includes(key)) continue;

          if (prop.value?.type !== 'ArrayExpression') {
            context.report({ node: prop, messageId: 'nonLiteralOptions', data: { key } });
            continue;
          }

          if (prop.value.elements.some((element: any) =>
            !element || element.type !== 'Literal' || typeof element.value !== 'string'
          )) {
            context.report({ node: prop, messageId: 'nonLiteralOptions', data: { key } });
          }
        }
      },
      ExportDefaultDeclaration(node: any) {
        context.report({ node, messageId: 'defaultForbidden' });
      },
      ExportAllDeclaration(node: any) {
        context.report({ node, messageId: 'starForbidden' });
      },
      ExportNamedDeclaration(node: any) {
        if (node.specifiers?.some((specifier: any) =>
          specifier.exported?.name === 'default'
        )) {
          context.report({ node, messageId: 'defaultForbidden' });
        }
        if (!node.source) return;
        const specifier = String(node.source.value ?? '');

        if (specifier === '@shared' || specifier.startsWith('@shared/')) {
          context.report({ node, messageId: 'globalSharedReexport', data: { specifier } });
        }
        if (/^@[^/]+\/shared(?:\/.*)?$/.test(specifier)) {
          context.report({ node, messageId: 'domainSharedReexport', data: { specifier } });
        }
        if (specifier.startsWith('@modules/') || specifier.startsWith('@')) {
          if (!specifier.match(/^@[^/]+\/shared(?:\/.*)?$/)) {
            context.report({ node, messageId: 'crossModuleReexport', data: { specifier } });
          }
        } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
          const dir = path.dirname(path.resolve(filename));
          const resolved = path.resolve(dir, specifier);
          if (!resolved.startsWith(dir + path.sep)) {
            context.report({ node, messageId: 'crossModuleReexport', data: { specifier } });
          }
        }
      },
    };
  },
};

export default rule;
