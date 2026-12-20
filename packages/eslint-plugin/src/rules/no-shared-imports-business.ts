import fs from 'node:fs';
import path from 'node:path';
import type { Rule } from 'eslint';
import {
  findModuleRoot,
  getActiveKerithAliases,
  getConfiguredAliasTargets,
  getDomainFromFilePath,
} from '../utils/module-resolver.js';

const NON_DOMAIN_SCOPES = new Set([
  'modules',
  'shared',
  'config',
  'client',
  'store',
  'provider',
  'adapter',
]);

const INDEX_CANDIDATES = ['index.ts', 'index.js', 'index.mts', 'index.mjs'] as const;

interface RuleOptions {
  modulesDir?: string;
  projectRoot?: string;
  domains?: string[];
}

interface SharedRootInfo {
  dirPath: string;
  kind: 'global' | 'domain';
  domain?: string;
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function isInsideDir(targetPath: string, dirPath: string): boolean {
  const normTarget = normalizePath(path.resolve(targetPath));
  const normDir = normalizePath(path.resolve(dirPath));
  return normTarget === normDir || normTarget.startsWith(`${normDir}/`);
}

function findSharedRoot(filePath: string, cwd: string): SharedRootInfo | null {
  const resolvedFile = path.resolve(cwd, filePath);
  const resolvedCwd = path.resolve(cwd);
  const rel = path.relative(resolvedCwd, resolvedFile);
  const withinCwd = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  const stopAt = withinCwd ? resolvedCwd : path.parse(resolvedFile).root;

  let dir = path.dirname(resolvedFile);
  while (dir.length >= stopAt.length) {
    const base = path.basename(dir);
    if (base === 'node_modules' || base === 'dist') {
      return null;
    }
    if (base === '_shared') {
      return {
        dirPath: dir,
        kind: 'domain',
        domain: path.basename(path.dirname(dir)),
      };
    }
    if (base === 'shared') {
      return {
        dirPath: dir,
        kind: 'global',
      };
    }
    if (dir === stopAt) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return null;
}

function hasDomainDirOnDisk(scope: string, cwd: string): boolean {
  const candidates = [
    path.join(cwd, 'src', scope),
    path.join(cwd, scope),
  ];
  return candidates.some((dir) =>
    INDEX_CANDIDATES.some((idx) => fs.existsSync(path.join(dir, idx))),
  );
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow shared code from importing business modules or domain facades.',
      recommended: true,
    },
    messages: {
      sharedImportsBusiness:
        'Shared code cannot import business module or domain target "{{specifier}}".',
    },
    schema: [
      {
        type: 'object',
        properties: {
          modulesDir: { type: 'string' },
          projectRoot: { type: 'string' },
          domains: {
            type: 'array',
            items: { type: 'string' },
          },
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

    const sharedRoot = findSharedRoot(filename, cwd);
    if (!sharedRoot) {
      return {};
    }

    const activeAliases = new Set(getActiveKerithAliases(cwd));
    const configuredAliasTargets = getConfiguredAliasTargets(cwd);
    const configuredDomains = new Set(options.domains ?? []);
    const fileDir = path.dirname(path.resolve(cwd, filename));

    const isBusinessTargetPath = (resolved: string): boolean => {
      if (isInsideDir(resolved, sharedRoot.dirPath)) {
        return false;
      }
      const relToCwd = normalizePath(path.relative(path.resolve(cwd), resolved));
      const targetsModulesSegment = /(?:^|\/)modules(?:\/|$)/.test(relToCwd);
      const targetsOwnDomainDir =
        sharedRoot.kind === 'domain' &&
        isInsideDir(resolved, path.dirname(sharedRoot.dirPath));
      const targetsConfiguredDomain = [...configuredDomains].some(
        (d) =>
          relToCwd === d ||
          relToCwd.startsWith(`${d}/`) ||
          relToCwd.startsWith(`src/${d}/`) ||
          relToCwd === `src/${d}`,
      );
      return (
        targetsModulesSegment ||
        targetsOwnDomainDir ||
        targetsConfiguredDomain ||
        findModuleRoot(resolved, cwd, options.modulesDir) !== null ||
        getDomainFromFilePath(resolved) !== null
      );
    };

    const reportViolation = (node: Rule.Node, specifier: string) => {
      context.report({
        node,
        messageId: 'sharedImportsBusiness',
        data: { specifier },
      });
    };

    const checkSpecifier = (node: Rule.Node, specifier: string) => {
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const resolved = path.resolve(fileDir, specifier);
        if (isBusinessTargetPath(resolved)) {
          reportViolation(node, specifier);
        }
        return;
      }

      if (!specifier.startsWith('@')) {
        return;
      }

      if (specifier === '@modules' || specifier.startsWith('@modules/')) {
        reportViolation(node, specifier);
        return;
      }

      const domainSharedMatch = specifier.match(/^@([^/]+)\/shared(?:\/.*)?$/);
      if (domainSharedMatch) {
        const targetDomain = domainSharedMatch[1];
        if (sharedRoot.kind === 'global' || targetDomain !== sharedRoot.domain) {
          reportViolation(node, specifier);
        }
        return;
      }

      for (const [aliasKey, absTarget] of configuredAliasTargets.entries()) {
        if (specifier !== aliasKey && !specifier.startsWith(`${aliasKey}/`)) continue;
        const subpath = specifier === aliasKey ? '' : specifier.slice(aliasKey.length + 1);
        const resolvedTarget = subpath ? path.resolve(absTarget, subpath) : absTarget;
        if (isBusinessTargetPath(resolvedTarget)) {
          reportViolation(node, specifier);
          return;
        }
      }

      const scope = specifier.split('/')[0].slice(1);
      if (!scope || NON_DOMAIN_SCOPES.has(scope)) {
        return;
      }

      if (
        activeAliases.has(`@${scope}`) ||
        configuredDomains.has(scope) ||
        hasDomainDirOnDisk(scope, cwd)
      ) {
        reportViolation(node, specifier);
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
