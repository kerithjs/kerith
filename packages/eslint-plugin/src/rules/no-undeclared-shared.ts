import path from 'node:path';
import type { Rule } from 'eslint';
import { getModuleShared, getModuleName, getConfiguredAliasTargets } from '../utils/module-resolver.js';

interface RuleOptions {
  modulesDir?: string;
  projectRoot?: string;
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function isInsideDir(targetPath: string, dirPath: string): boolean {
  const normTarget = normalizePath(path.resolve(targetPath));
  const normDir = normalizePath(path.resolve(dirPath));
  return normTarget === normDir || normTarget.startsWith(`${normDir}/`);
}

function resolveGlobalSharedDir(cwd: string, modulesDir?: string): string {
  if (modulesDir) {
    const cleanRoot = path.resolve(cwd, modulesDir.replace(/[*{}]/g, '').replace(/\/$/, ''));
    const parent = path.basename(cleanRoot) === 'modules' ? path.dirname(cleanRoot) : cleanRoot;
    return path.join(parent, 'shared');
  }
  return path.join(path.resolve(cwd), 'src', 'shared');
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Ensure @shared is declared in the shared[] array of the module.',
      recommended: true,
    },
    messages: {
      undeclaredShared: "'@shared' is not declared in Module('{{module}}'). Add it to shared[].",
      invalidSharedDeclaration:
        "Invalid shared declaration '{{entry}}' in Module('{{module}}'). Only a single exact '@shared' entry is allowed.",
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

    const declaredShared = getModuleShared(filename, { modulesDir, cwd });
    const moduleName = declaredShared !== null
      ? getModuleName(filename, { modulesDir, cwd }) || 'unknown'
      : 'unknown';
    const isRealFile = filename !== '<input>' && filename !== '<text>';
    const globalSharedDir = resolveGlobalSharedDir(cwd, modulesDir);
    const isInsideGlobalShared = isRealFile && isInsideDir(path.resolve(cwd, filename), globalSharedDir);
    const configuredAliasTargets = getConfiguredAliasTargets(cwd);

    const checkSpecifier = (node: Rule.Node, specifier: string) => {
      if (specifier.startsWith('@shared/')) {
        context.report({
          node,
          messageId: 'undeclaredShared',
          data: { module: moduleName },
        });
        return;
      }

      if (specifier === '@shared') {
        if (declaredShared !== null && !declaredShared.includes('@shared')) {
          context.report({
            node,
            messageId: 'undeclaredShared',
            data: { module: moduleName },
          });
        }
        return;
      }

      // R284: Non-module files outside src/shared cannot bypass @shared via relative path
      if (
        declaredShared === null &&
        isRealFile &&
        !isInsideGlobalShared &&
        (specifier.startsWith('./') || specifier.startsWith('../'))
      ) {
        const resolved = path.resolve(path.dirname(path.resolve(cwd, filename)), specifier);
        if (isInsideDir(resolved, globalSharedDir)) {
          context.report({
            node,
            messageId: 'undeclaredShared',
            data: { module: moduleName },
          });
        }
        return;
      }

      // SHG-045: Configured aliases cannot be used to bypass @shared index
      if (!isInsideGlobalShared && specifier.startsWith('@') && configuredAliasTargets.size > 0) {
        for (const [aliasKey, absTarget] of configuredAliasTargets.entries()) {
          if (aliasKey === '@shared') continue;
          if (specifier !== aliasKey && !specifier.startsWith(`${aliasKey}/`)) continue;
          const subpath = specifier === aliasKey ? '' : specifier.slice(aliasKey.length + 1);
          const resolved = subpath ? path.resolve(absTarget, subpath) : absTarget;
          if (isInsideDir(resolved, globalSharedDir)) {
            context.report({
              node,
              messageId: 'undeclaredShared',
              data: { module: moduleName },
            });
            return;
          }
        }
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
        // require('@shared/...') or require('@shared')
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'require' &&
          node.arguments.length === 1 &&
          node.arguments[0]?.type === 'Literal' &&
          typeof node.arguments[0].value === 'string'
        ) {
          checkSpecifier(node as unknown as Rule.Node, node.arguments[0].value);
          return;
        }

        // R276: Module('name', { shared: [...] }) only accepts a single exact '@shared'
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'Module' &&
          node.arguments.length >= 2 &&
          node.arguments[1]?.type === 'ObjectExpression'
        ) {
          const modNameArg = node.arguments[0];
          const modLabel =
            modNameArg?.type === 'Literal' && typeof modNameArg.value === 'string'
              ? modNameArg.value
              : moduleName;

          for (const prop of node.arguments[1].properties) {
            if (prop.type !== 'Property') continue;
            const key =
              prop.key.type === 'Identifier'
                ? prop.key.name
                : prop.key.type === 'Literal'
                  ? String(prop.key.value)
                  : null;
            if (key !== 'shared' || prop.value.type !== 'ArrayExpression') continue;

            let seenGlobalShared = false;
            for (const elem of prop.value.elements) {
              if (!elem || elem.type !== 'Literal' || typeof elem.value !== 'string') continue;
              if (elem.value !== '@shared' || seenGlobalShared) {
                context.report({
                  node: elem as unknown as Rule.Node,
                  messageId: 'invalidSharedDeclaration',
                  data: { entry: elem.value, module: modLabel },
                });
              } else {
                seenGlobalShared = true;
              }
            }
          }
        }
      },
    };
  },
};

export default rule;
