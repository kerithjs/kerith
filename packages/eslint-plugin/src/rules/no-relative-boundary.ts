import path from 'node:path';
import type { Rule } from 'eslint';
import { findModuleRoot } from '../utils/module-resolver.js';

interface RuleOptions {
  modulesDir?: string;
  projectRoot?: string;
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function targetsDirectoryIndex(resolvedPath: string, dirPath: string): boolean {
  const root = normalizePath(dirPath);
  if (resolvedPath === root) return true;
  if (!resolvedPath.startsWith(`${root}/`)) return false;
  const rel = resolvedPath.slice(root.length + 1);
  return /^index(\.(ts|js|mts|mjs|tsx|jsx))?$/i.test(rel);
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow relative imports/requires that escape the module boundary.',
      recommended: true,
    },
    messages: {
      relativeBoundary:
        'Relative import "{{specifier}}" escapes the module boundary. Use the module\'s public alias instead.',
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

    const moduleRoot = findModuleRoot(filename, cwd, options.modulesDir);
    if (!moduleRoot) {
      return {};
    }

    const normFile = normalizePath(path.resolve(cwd, filename));
    const normRoot = normalizePath(moduleRoot);
    const parentModuleName = path.basename(moduleRoot);
    const submoduleMarker = '/submodules/';
    const subIdx = normFile.indexOf(submoduleMarker);
    const isInSubmodule = subIdx !== -1 && normFile.startsWith(`${normRoot}/`);
    const fileDir = path.dirname(path.resolve(cwd, filename));

    const checkSpecifier = (node: Rule.Node, specifier: string) => {
      if (isInSubmodule && specifier === `@modules/${parentModuleName}`) {
        context.report({
          node,
          messageId: 'relativeBoundary',
          data: { specifier },
        });
        return;
      }
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        return;
      }
      const resolved = normalizePath(path.resolve(fileDir, specifier));
      const isInside = resolved === normRoot || resolved.startsWith(`${normRoot}/`);
      const hitsParentIndex = isInSubmodule && targetsDirectoryIndex(resolved, normRoot);

      if (!isInside || hitsParentIndex) {
        context.report({
          node,
          messageId: 'relativeBoundary',
          data: { specifier },
        });
      }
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
