import path from 'node:path';
import type { Rule } from 'eslint';
import {
  findModuleRoot,
  getConfiguredAliasTargets,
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

    const checkSpecifier = (node: Rule.Node, specifier: string) => {
      const filePath = getFilePath();
      if (!filePath) return;

      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const moduleRoot = findModuleRoot(filePath, cwd, modulesDir);
        if (!moduleRoot) return;

        if (isRelativeBoundaryCrossing(specifier, filePath, moduleRoot)) {
          const resolved = path.resolve(path.dirname(path.resolve(filePath)), specifier);
          const target = inferCrossModuleTarget(resolved, moduleRoot, modulesDir, cwd);
          context.report({
            node,
            messageId: 'relativeBoundary',
            data: { path: specifier, target },
          });
        }
        return;
      }

      if (specifier.startsWith('@modules/')) {
        const parts = specifier.split('/');
        if (parts.length > 2) {
          context.report({
            node,
            messageId: 'noPrivateImport',
            data: { path: specifier },
          });
        }
        return;
      }

      // R302: @<domain>/shared/<subpath> is a private subpath import into domain shared
      if (/^@[^/]+\/shared\/.+/.test(specifier)) {
        context.report({
          node,
          messageId: 'noPrivateImport',
          data: { path: specifier },
        });
        return;
      }

      // SHD-066: Configured aliases targeting _shared internals bypass @<domain>/shared index
      const configuredAliases = getConfiguredAliasTargets(cwd);
      if (specifier.startsWith('@') && configuredAliases.size > 0) {
        for (const [aliasKey, absTarget] of configuredAliases.entries()) {
          if (specifier !== aliasKey && !specifier.startsWith(`${aliasKey}/`)) continue;
          const subpath = specifier === aliasKey ? '' : specifier.slice(aliasKey.length + 1);
          const resolved = (subpath ? path.resolve(absTarget, subpath) : absTarget).replace(/\\/g, '/');
          if (/\/_shared(?:\/|$)/.test(resolved)) {
            context.report({
              node,
              messageId: 'noPrivateImport',
              data: { path: specifier },
            });
            return;
          }
        }
      }
    };

    return {
      ImportDeclaration(node: { source?: { value?: unknown } }) {
        if (node.source && typeof node.source.value === 'string') {
          checkSpecifier(node as Rule.Node, node.source.value);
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
      undeclaredExport: 'Symbol "{{symbol}}" is exported by the module index but is not declared in exports[].',
      missingExport: 'Symbol "{{symbol}}" is declared in exports[] but is not exported by the module index.',
    },
    schema: [],
  },
  create(context) {
    const declaredExports: string[] = [];
    const actualExports = new Set<string>();
    let hasModuleDeclaration = false;
    let isDomainDeclaration = false;
    let hasInvalidExports = false;
    let contractLine = 1;

    function getName(node: any): string | null {
      if (typeof node?.name === 'string') return node.name;
      if (typeof node?.value === 'string') return node.value;
      return null;
    }

    function addBindingNames(node: any): void {
      if (node?.type === 'Identifier' && typeof node.name === 'string') {
        actualExports.add(node.name);
      } else if (node?.type === 'ObjectPattern' || node?.type === 'ArrayPattern') {
        for (const element of node.properties ?? node.elements ?? []) {
          addBindingNames(element?.type === 'Property' ? element.value : element);
        }
      } else if (node?.type === 'RestElement') {
        addBindingNames(node.argument);
      } else if (node?.type === 'AssignmentPattern') {
        addBindingNames(node.left);
      }
    }

    function addDeclarationNames(node: any): void {
      const declaration = node?.declaration;
      if (declaration?.type === 'VariableDeclaration') {
        for (const declarator of declaration.declarations ?? []) {
          addBindingNames(declarator.id);
        }
      } else if (
        ['FunctionDeclaration', 'ClassDeclaration', 'TSEnumDeclaration', 'TSInterfaceDeclaration', 'TSTypeAliasDeclaration']
          .includes(declaration?.type) &&
        typeof declaration.id?.name === 'string'
      ) {
        actualExports.add(declaration.id.name);
      }
    }

    const filename = context.filename ||
      (context as { physicalFilename?: string }).physicalFilename ||
      (context as { getFilename?: () => string }).getFilename?.() || '';

    if (!/[/\\]index\.(?:ts|tsx|js|jsx|mts|mjs)$/.test(filename)) {
      return {};
    }

    return {
      Program(node: any) {
        isDomainDeclaration = (node.body ?? []).some((stmt: any) =>
          stmt?.type === 'ExpressionStatement' &&
          stmt.expression?.type === 'CallExpression' &&
          stmt.expression.callee?.type === 'Identifier' &&
          stmt.expression.callee.name === 'Domain'
        );
      },
      CallExpression(node: any) {
        const calleeName = node.callee?.type === 'Identifier' ? node.callee.name : null;
        if (calleeName !== 'Module' && calleeName !== 'Domain') return;
        hasModuleDeclaration = true;
        if (calleeName === 'Domain') isDomainDeclaration = true;
        contractLine = node.loc?.start?.line ?? contractLine;
        const options = node.arguments?.[1];
        if (!options) return;
        if (options.type !== 'ObjectExpression') {
          hasInvalidExports = true;
          return;
        }

        const allowedKeys = calleeName === 'Domain' ? ['exports'] : ['imports', 'exports', 'shared'];
        for (const prop of options.properties) {
          if (prop.type !== 'Property') continue;
          const key = prop.key?.type === 'Identifier'
            ? prop.key.name
            : prop.key?.type === 'Literal'
              ? String(prop.key.value)
              : null;
          if (!key || !allowedKeys.includes(key)) continue;

          if (prop.value?.type !== 'ArrayExpression') {
            context.report({ node: prop, messageId: 'nonLiteralOptions', data: { key } });
            if (key === 'exports') hasInvalidExports = true;
            continue;
          }

          const invalidElements = prop.value.elements.some((element: any) =>
            !element || element.type !== 'Literal' || typeof element.value !== 'string'
          );
          if (invalidElements) {
            context.report({ node: prop, messageId: 'nonLiteralOptions', data: { key } });
            if (key === 'exports') hasInvalidExports = true;
          }
          if (key === 'exports' && !invalidElements) {
            declaredExports.splice(0, declaredExports.length, ...prop.value.elements.map((element: any) => element.value));
          }
        }
      },
      ExportDefaultDeclaration(node: any) {
        actualExports.add('default');
        context.report({ node, messageId: 'defaultForbidden' });
      },
      ExportAllDeclaration(node: any) {
        const exported = getName(node.exported);
        if (exported) actualExports.add(exported);
        context.report({ node, messageId: 'starForbidden' });
      },
      ExportNamedDeclaration(node: any) {
        addDeclarationNames(node);
        for (const specifier of node.specifiers ?? []) {
          const exported = getName(specifier.exported);
          if (exported) actualExports.add(exported);
        }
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
        if (!isDomainDeclaration) {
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
        }
      },
      'Program:exit'() {
        if (!hasModuleDeclaration || hasInvalidExports) return;

        for (const symbol of actualExports) {
          if (declaredExports.includes(symbol)) continue;
          context.report({
            loc: { line: contractLine, column: 0 },
            messageId: 'undeclaredExport',
            data: { symbol },
          });
        }
        for (const symbol of declaredExports) {
          if (actualExports.has(symbol)) continue;
          context.report({
            loc: { line: contractLine, column: 0 },
            messageId: 'missingExport',
            data: { symbol },
          });
        }
      },
    };
  },
};

export default rule;
