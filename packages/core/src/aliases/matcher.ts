/**
 * @file aliases/matcher.ts
 *
 * Pure alias-matcher factory — precomputes three lookup structures so that
 * every `resolve()` call is O(1) or O(k) with k << n, and, crucially,
 * **the resolution order is deterministic regardless of insertion order**:
 *
 *   1. Exact match            – O(1) via Map
 *   2. Wildcard (`alias/*`)   – longest base first
 *   3. Implicit prefix        – longest prefix first (bare alias used as dir)
 *   4. nextResolve pass-through
 *
 * This is the provisional replacement for the inline `for…of` loop that was
 * causing BUG-02 (prefix match winning over exact match).  It will be
 * superseded by the B1 rewrite but is the minimal, testable fix for A1.2.
 *
 * @see SECURITY.md §BUG-02, A1.2
 */

import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { KerithError } from '../core/errors.js';

// ── Types re-exported from resolver so callers need only one import ───────────
export type ResolveContext = { conditions: string[]; parentURL?: string };
export type NextResolveFn = (
  specifier: string,
  context?: ResolveContext
) => { shortCircuit?: boolean; url: string; format?: string | null };

export type ResolveHookFn = (
  specifier: string,
  context: ResolveContext,
  nextResolve: NextResolveFn
) => ReturnType<NextResolveFn>;

// ── Internal structures ───────────────────────────────────────────────────────

interface WildcardEntry {
  /** The alias without the trailing `/*`, e.g. `@billing/orders` */
  base: string;
  /** The filesystem target without the trailing `/*` */
  target: string;
}

interface PrefixEntry {
  /** The bare alias with a trailing `/`, e.g. `@billing/` */
  prefix: string;
  /** The filesystem directory target */
  target: string;
}

// ── Factory ───────────────────────────────────────────────────────────────────

/**
 * Creates a pure alias-resolver function from a flat alias map.
 *
 * @param aliases - Combined alias map (`{ '@billing/orders': '/abs/path', ... }`)
 * @returns A `resolve(specifier, context, nextResolve)` function suitable for
 *          use as a Node.js ESM customization hook.
 *
 * @example
 * ```ts
 * const resolve = createAliasMatcher({
 *   '@billing':        '/src/billing',
 *   '@billing/*':      '/src/billing/*',
 *   '@billing/orders': '/src/billing/orders/index.ts',
 * });
 * resolve('@billing/orders', ctx, next); // → /src/billing/orders/index.ts ✓
 * resolve('@billing/foo',    ctx, next); // → /src/billing/foo            ✓
 * ```
 */
export interface ContextualModuleEntry {
  name: string;
  domain?: string;
  indexPath: string;
  dirPath: string;
}

export interface ContextualAliasOptions {
  domains?: ReadonlyArray<{ name: string; path: string }>;
  modules?: ReadonlyArray<ContextualModuleEntry>;
  /**
   * Explicit list/set of manual alias keys from `kerith.config`.
   * When provided, ONLY these aliases act as implicit prefixes (AIE-041).
   */
  manualAliases?: ReadonlySet<string> | ReadonlyArray<string>;
}

const RESERVED_NO_PREFIX_RE = /^@(?:modules(?:\/.*)?|shared|[a-zA-Z0-9-]+\/shared)$/;

function normalizePosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function resolveContextualModuleSpecifier(
  specifier: string,
  parentURL: string | undefined,
  contextual: ContextualAliasOptions,
): { targetPath: string; aliasLabel: string } | undefined {
  if (!specifier.startsWith('@modules/') || !contextual.modules?.length) {
    return undefined;
  }

  const rest = specifier.slice('@modules/'.length);
  const slashIdx = rest.indexOf('/');
  const modName = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  const subPath = slashIdx === -1 ? '' : rest.slice(slashIdx + 1);
  if (!modName || subPath) return undefined;

  let importerDomain: string | undefined;
  if (parentURL && parentURL.startsWith('file://') && contextual.domains?.length) {
    try {
      const parentPath = normalizePosix(fileURLToPath(parentURL));
      const sortedDomains = [...contextual.domains]
        .map((d) => ({ name: d.name, normPath: normalizePosix(d.path) }))
        .sort((a, b) => b.normPath.length - a.normPath.length);
      const matchedDomain = sortedDomains.find(
        (d) => parentPath === d.normPath || parentPath.startsWith(`${d.normPath}/`),
      );
      importerDomain = matchedDomain?.name;
    } catch {
      // ignore invalid parentURL
    }
  }

  const matchingModules = contextual.modules.filter((m) => m.name === modName);
  if (matchingModules.length > 1) {
    const paths = matchingModules.map((m) => m.indexPath).join(' and ');
    throw new KerithError(
      'CONFLICTING_ALIAS_NAME',
      `Ambiguous module alias "@modules/${modName}" matches multiple modules (${paths}). Use a relative path or rename one of the modules.`,
      `Colliding modules: ${paths}`,
    );
  }

  const sameDomainMatch = contextual.modules.find(
    (m) => m.name === modName && m.domain === importerDomain,
  );
  const flatMatch =
    importerDomain !== undefined
      ? contextual.modules.find((m) => m.name === modName && m.domain === undefined)
      : undefined;
  const matched = sameDomainMatch ?? flatMatch;
  if (!matched) return undefined;

  return {
    targetPath: matched.indexPath,
    aliasLabel: `@modules/${modName}`,
  };
}

export function createAliasMatcher(
  aliases: Record<string, string>,
  contextual?: ContextualAliasOptions,
): ResolveHookFn {
  // -- Step 1: Precompute the three structures ---------------------------------

  const exactMap = new Map<string, string>();
  const wildcards: WildcardEntry[] = [];
  const prefixes: PrefixEntry[] = [];

  // Sort entries by alias length descending so that more-specific aliases are
  // processed first when building the arrays (wildcards / prefixes inherit this
  // ordering, which means we iterate longest-first during resolution).
  const sortedEntries = Object.entries(aliases).sort(
    ([a], [b]) => b.length - a.length
  );

  const manualAliasSet: ReadonlySet<string> | null = contextual?.manualAliases
    ? contextual.manualAliases instanceof Set
      ? contextual.manualAliases
      : new Set(contextual.manualAliases)
    : null;

  for (const [alias, rawTarget] of sortedEntries) {
    // Normalise target: strip trailing `/*` or `\*` from the filesystem path.
    const target = rawTarget.replace(/[/\\]\*$/, '');

    if (alias.endsWith('/*')) {
      // Wildcard alias: `@billing/*` → base = `@billing`
      wildcards.push({ base: alias.slice(0, -2), target });
    } else {
      // Exact alias: `@billing/orders` or `@billing`
      exactMap.set(alias, target);
      // Level 3 (AIE-041): ONLY manual config aliases act as implicit prefixes
      // (and never for reserved automatic namespaces or file targets).
      const isManual = manualAliasSet !== null
        ? manualAliasSet.has(alias)
        : !RESERVED_NO_PREFIX_RE.test(alias);
      if (isManual && !/\.(?:ts|tsx|js|jsx|mts|mjs|cjs)$/i.test(target)) {
        prefixes.push({ prefix: alias + '/', target });
      }
    }
  }

  // -- Step 2: Return the resolver closure ------------------------------------

  return function resolve(
    specifier: string,
    context: ResolveContext,
    nextResolve: NextResolveFn
  ): ReturnType<NextResolveFn> {
    // 0. Contextual @modules/<name> resolution (DOM-036b / R248)
    if (contextual) {
      const contextualHit = resolveContextualModuleSpecifier(specifier, context.parentURL, contextual);
      if (contextualHit) {
        return attemptResolve(
          pathToFileURL(contextualHit.targetPath).href,
          context,
          nextResolve,
          contextualHit.aliasLabel,
        );
      }
    }

    // 1. Exact match — O(1)
    const exactTarget = exactMap.get(specifier);
    if (exactTarget !== undefined) {
      return attemptResolve(
        pathToFileURL(exactTarget).href,
        context,
        nextResolve,
        specifier
      );
    }

    // 2. Wildcard aliases — longest base first
    for (const { base, target } of wildcards) {
      if (specifier === base || specifier.startsWith(base + '/')) {
        const subPath = specifier.slice(base.length);
        const resolvedPath = path.resolve(
          target,
          subPath.startsWith('/') ? subPath.slice(1) : subPath
        );
        if (!isPathWithin(target, resolvedPath)) {
          continue;
        }
        assertBoundarySafe(resolvedPath, context.parentURL, specifier, contextual);
        return attemptResolve(
          pathToFileURL(resolvedPath).href,
          context,
          nextResolve,
          base + '/*'
        );
      }
    }

    // 3. Implicit prefix — longest prefix first (manual config aliases only, AIE-041)
    for (const { prefix, target } of prefixes) {
      if (specifier.startsWith(prefix)) {
        const subPath = specifier.slice(prefix.length);
        const resolvedPath = path.resolve(target, subPath);
        if (!isPathWithin(target, resolvedPath)) {
          continue;
        }
        assertBoundarySafe(resolvedPath, context.parentURL, specifier, contextual);
        return attemptResolve(
          pathToFileURL(resolvedPath).href,
          context,
          nextResolve,
          prefix.slice(0, -1) // alias without trailing '/'
        );
      }
    }

    // 4. Pass-through
    return attemptResolve(specifier, context, nextResolve);
  };
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function isPathWithin(baseDir: string, candidatePath: string): boolean {
  const rel = path.relative(baseDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertBoundarySafe(
  resolvedPath: string,
  parentURL: string | undefined,
  specifier: string,
  contextual?: ContextualAliasOptions,
): void {
  if (!contextual?.modules?.length) return;
  let parentPath: string | undefined;
  if (parentURL && parentURL.startsWith('file://')) {
    try {
      parentPath = fileURLToPath(parentURL);
    } catch {
      parentPath = undefined;
    }
  }
  for (const mod of contextual.modules) {
    if (isPathWithin(mod.dirPath, resolvedPath)) {
      if (parentPath && isPathWithin(mod.dirPath, parentPath)) {
        return;
      }
      throw new KerithError(
        'ALIAS_INVALID',
        `Alias "${specifier}" resolves inside private module "${mod.name}" (${resolvedPath}).`,
        `Use "@modules/${mod.name}" (or the domain facade) instead of a manual wildcard/prefix alias.`,
      );
    }
  }
}

function attemptResolve(
  specifier: string,
  context: ResolveContext,
  nextResolve: NextResolveFn,
  originalAlias?: string
): ReturnType<NextResolveFn> {
  try {
    return nextResolve(specifier, context);
  } catch (err: any) {
    // Retry with .ts extension when .js was requested (tsx / source-mapped runs)
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && specifier.endsWith('.js')) {
      try {
        return nextResolve(specifier.slice(0, -3) + '.ts', context);
      } catch {
        // Fallback failed — fall through to original error enrichment
      }
    }

    // Enrich the error with the original alias name for actionable DX
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && originalAlias) {
      let displayPath = specifier;
      if (specifier.startsWith('file://')) {
        try {
          displayPath = fileURLToPath(specifier);
        } catch {
          // ignore conversion errors
        }
      }
      err.message =
        `Cannot resolve alias '${originalAlias}' → ${displayPath} not found. ` +
        `Run: kerith sync-preload\n\nOriginal error:\n${err.message}`;
    }

    throw err;
  }
}
