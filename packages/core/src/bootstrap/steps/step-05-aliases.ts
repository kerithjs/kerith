/**
 * @file bootstrap/steps/step-05-aliases.ts
 *
 * Step 05 — Alias Activation
 *
 * This step registers all dynamically discovered aliases (from domains,
 * modules, and shared roots) into the Kerith registry, and then activates
 * the ESM import hook (`activateAliasResolver`) so that dynamic imports
 * executed in subsequent steps can correctly resolve them.
 *
 * It must run strictly after entity registration (step 03) and NITS
 * reconciliation (step 04) so that all paths are known, but strictly before
 * dynamic imports (step 06).
 */

import fs from "node:fs";
import path from "node:path";
import { activateAliasResolver } from "../../aliases/resolver.js";
import { updateAliasCache } from "../../aliases/cache.js";
import { KerithError } from "../../core/errors.js";
import type { BootstrapContext } from "../context.js";

const INDEX_CANDIDATES = ["index.ts", "index.js", "index.mts", "index.mjs"] as const;

function resolveIndexTarget(dirPath: string): string {
  for (const fileName of INDEX_CANDIDATES) {
    const candidate = path.join(dirPath, fileName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return dirPath;
}

/**
 * Executes the alias activation phase of the bootstrap pipeline.
 *
 * @param ctx - The shared bootstrap context containing config, log, registry, and resolved modules.
 */
export async function runAliasActivation(ctx: BootstrapContext): Promise<void> {
  // If alias resolution is disabled in config, skip entirely.
  if (ctx.config?.resolveAliases === false) {
    return;
  }

  // Ensure required context variables exist.
  // config and log are guaranteed to be defined at this point by step-01,
  // resolvedModules by step-02.
  const { config, log, registry, resolvedModules, cwd } = ctx;
  if (!config || !resolvedModules || !log) return;

  const pureModuleAliases: Record<string, string> = {};

  for (const domain of registry.getAllDomains()) {
    const domainAlias = `@${domain.name}`;
    if (config.resolvedAliases.has(domainAlias) || config.resolvedAliases.has(domain.name)) {
      throw new KerithError(
        "CONFLICTING_ALIAS_NAME",
        `Domain "${domain.name}" conflicts with configured alias "${domainAlias}".`,
        `Rename domain "${domain.name}" or the configured alias in kerith.config.`,
      );
    }
    const domainTarget = resolveIndexTarget(domain.path);
    pureModuleAliases[domainAlias] = domainTarget;
    registry.registerAlias(domainAlias, domainTarget);
  }

  const moduleNameGroups = new Map<string, typeof resolvedModules>();
  for (const mod of resolvedModules) {
    const list = moduleNameGroups.get(mod.name) ?? [];
    list.push(mod);
    moduleNameGroups.set(mod.name, list);
  }

  for (const [modName, mods] of moduleNameGroups) {
    const aliasKey = `@modules/${modName}`;
    if (mods.length > 1) {
      log.warn(
        `[Kerith] Ambiguous module alias "${aliasKey}" matches multiple modules (${mods.map((m) => m.indexPath).join(' and ')}). Omitting "${aliasKey}"; use a relative path or rename one of the modules.`,
        { _module: "alias" },
      );
      continue;
    }
    const mod = mods[0]!;
    pureModuleAliases[aliasKey] = mod.indexPath;
    registry.registerAlias(aliasKey, mod.indexPath);
  }

  // Shared aliases — same priority as domain aliases (before @modules/*)
  // @shared global
  const globalShared = registry.getShared("@shared");
  if (globalShared) {
    const sharedTarget = globalShared.indexPath ?? resolveIndexTarget(globalShared.path);
    pureModuleAliases["@shared"] = sharedTarget;
    registry.registerAlias("@shared", sharedTarget);
  }

  // Domain-scoped shared (DOM-043 / R302) — exact @<domain>/shared only, no subpaths
  for (const entry of registry
    .getAllShared()
    .filter((e) => e.type === "domain-scoped")) {
    const sharedTarget = entry.indexPath ?? resolveIndexTarget(entry.path);
    pureModuleAliases[entry.alias] = sharedTarget;
    registry.registerAlias(entry.alias, sharedTarget);
  }

  const normalizedConfigAliases: Record<string, string> = {};
  for (const [alias, absPath] of config.resolvedAliases) {
    registry.registerAlias(alias, absPath);
    normalizedConfigAliases[alias] = absPath;
    if (log) {
      log.debug(`Alias registered: ${alias} → ${absPath}`, {
        alias,
        finalTargetPath: absPath,
        source: "config",
        _module: "alias",
      });
    }
  }

  // Registrar @modules como alias built-in
  if (config.modules) {
    const modulesDir = config.modules.replace(/\/\*$/, "");
    registry.registerAlias("@modules", path.resolve(cwd, modulesDir));
  } else if (config.origin) {
    registry.registerAlias("@modules", path.resolve(cwd, config.origin));
  }

  await activateAliasResolver(pureModuleAliases, normalizedConfigAliases, log, {
    domains: registry.getAllDomains().map((d) => ({ name: d.name, path: d.path })),
    modules: resolvedModules.map((m) => ({
      name: m.name,
      domain: m.domain,
      indexPath: m.indexPath,
      dirPath: m.dirPath,
    })),
  });
  updateAliasCache(registry.getAllAliases());
}
