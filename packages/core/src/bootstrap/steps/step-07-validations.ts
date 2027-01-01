/**
 * @file bootstrap/steps/step-07-validations.ts
 *
 * Step 07 — Validate Dependencies
 *
 * This step applies strict runtime validations when `profile: 'ai'` is enabled.
 * It checks that:
 * 1. Modules declared in `imports[]` actually exist.
 * 2. Shared declarations and aliases are valid.
 * 3. Files inside a module only import from modules declared in `imports[]`.
 * 4. Modules declared in `imports[]` are actually used in code.
 * 5. There are no circular dependencies.
 *
 * It mutates `ctx.modulePathMap` and `ctx.sortedModulePaths` to cache lookups
 * for step-08.
 */

import fs from "node:fs";
import path from "node:path";
import fg from "fast-glob";
import type { KerithErrorCode } from "../../core/errors.js";
import { getRuntimeSeverity } from "../../core/severity-table.js";
import { createDiagnostic } from "../../core/diagnostic.js";
import { DiagnosticCollector } from "../../core/diagnostic-collector.js";
import {
  extractModuleImportsAsync,
  extractRelativeCrossModuleImports,
} from "../../nits/import-scanner.js";
import { extractAstImportsAsync } from "../../cli/lib/import-scanner.js";
import { normalizePath, groupFilesByModulePath } from "../../core/utils/paths.js";
import { buildModuleKey } from "../../core/registry.js";
import {
  buildClassifierIndexFromRegistry,
  classifyImportTarget,
  isCrossDomainImport,
  describeDomainBoundaryViolation,
  findConfigAliasDomainBypass,
  findSharedBusinessImportTarget,
  type BusinessTargetDir,
} from "../../core/utils/import-classifier.js";

import type { BootstrapContext } from "../context.js";

export async function runValidations(ctx: BootstrapContext): Promise<void> {
  const { config, log, registry, allModules, allProjectFiles } = ctx;

  if (!config || !log || !allModules || !allProjectFiles) {
    throw new Error("runValidations requires config, log, allModules, and allProjectFiles in context");
  }

  const classifierIndex = buildClassifierIndexFromRegistry(registry);

  // Generate lookup structures needed for validations and step-08
  const modulePathMap = new Map<string, { name: string; domain?: string }>();
  for (const mod of allModules) {
    const rawMod = registry.getRawModule(mod.name, mod.domain);
    if (rawMod) {
      modulePathMap.set(normalizePath(rawMod.path), {
        name: mod.name,
        domain: mod.domain,
      });
    }
  }

  const sortedModulePaths = Array.from(modulePathMap.keys()).sort(
    (a, b) => b.length - a.length,
  );

  const isStrict = Boolean(config.strict);
  const diagnostics = new DiagnosticCollector();
  const reportBySeverity = (
    code: KerithErrorCode,
    message: string,
    details: string,
  ): void => {
    const sev = getRuntimeSeverity(code, isStrict, config.severityOverrides);
    if (sev === 'error') {
      diagnostics.add(createDiagnostic({
        code,
        context: isStrict ? 'strict' : 'normal',
        message,
        hint: details,
      }));
    } else if (sev === 'warn') {
      log.warn(message, { _module: "bootstrap", code, details });
    }
  };
  const reportedDomainBypassModules = new Set<string>();
  const reportOwnDomainFacade = (
    mod: { name: string; domain?: string },
    facade: string,
    details: string,
  ): void => {
    const key = buildModuleKey(mod.name, mod.domain);
    if (reportedDomainBypassModules.has(key)) return;
    reportedDomainBypassModules.add(key);
    reportBySeverity(
      "SUBMODULE_DOMAIN_BYPASS",
      `Module "${mod.name}" cannot depend on its own domain facade "${facade}".`,
      details,
    );
  };

  // Step 7.0a — Validate DOM-029 (domain name cannot conflict with a configured alias)
  if (getRuntimeSeverity("CONFLICTING_ALIAS_NAME", isStrict, config.severityOverrides) !== 'off') {
    for (const domainEntry of registry.getAllDomains()) {
      const domainAlias = `@${domainEntry.name}`;
      if (config.resolvedAliases.has(domainAlias) || config.resolvedAliases.has(domainEntry.name)) {
        reportBySeverity(
          "CONFLICTING_ALIAS_NAME",
          `Domain "${domainEntry.name}" conflicts with configured alias "${domainAlias}".`,
          `Rename domain "${domainEntry.name}" or the configured alias in kerith.config.`,
        );
      }
    }
  }

  // Step 7.0b — Validate R081 (module _shared folder)
  if (getRuntimeSeverity("MODULE_SHARED_FOLDER", isStrict, config.severityOverrides) === 'error') {
    for (const mod of allModules) {
      const modSharedDir = path.join(mod.path, '_shared');
      if (fs.existsSync(modSharedDir) && fs.statSync(modSharedDir).isDirectory()) {
        reportBySeverity(
          "MODULE_SHARED_FOLDER",
          `Module "${mod.name}" has its own "_shared" folder.`,
          `Remove "${modSharedDir}" or move shared resources to domain or global _shared.`,
        );
      }
    }
  }

  const isSharedImportIdentifier = (entry: string): boolean =>
    entry === '_shared' ||
    entry === '@shared' ||
    entry.startsWith('@shared/') ||
    /^@[a-z0-9-]+\/shared(?:\/.*)?$/.test(entry);

  // Step 7.0 — Validate bare domain in imports[] (AIE-066) and missing imports
  const checkDomainInImports = getRuntimeSeverity("DOMAIN_IN_IMPORTS", isStrict, config.severityOverrides) !== 'off';
  const checkMissingImport = getRuntimeSeverity("MISSING_IMPORT", isStrict, config.severityOverrides) !== 'off';
  if (checkDomainInImports || checkMissingImport) {
    for (const mod of allModules) {
      for (const importName of mod.imports) {
        if (isSharedImportIdentifier(importName)) {
          continue;
        }
        if (mod.domain && importName === `@${mod.domain}`) {
          reportOwnDomainFacade(
            mod,
            importName,
            `Remove "${importName}" from Module("${mod.name}") imports[] and declare the specific module dependency instead.`,
          );
        }
        if (checkDomainInImports && registry.hasDomain(importName)) {
          reportBySeverity(
            "DOMAIN_IN_IMPORTS",
            `Module "${mod.name}" cannot declare bare domain "${importName}" in imports[]. Use "@${importName}" instead.`,
            `Replace "${importName}" with "@${importName}" in Module("${mod.name}") imports[].`,
          );
        }
        const isDomainFacade = importName.startsWith('@') && registry.hasDomain(importName.slice(1));
        if (checkMissingImport && !isDomainFacade && !registry.hasModule(importName, mod.domain)) {
          reportBySeverity(
            "MISSING_IMPORT",
            `A module declared in imports does not exist in the registry.`,
            `Module "${mod.name}" is trying to import missing module "${importName}"`,
          );
        }
      }
    }
  }

  // Step 7.0c — Validate Domain facade exports[] (R445, R446, R449)
  if (getRuntimeSeverity("FACADE_EXPORT_MISMATCH", isStrict, config.severityOverrides) !== 'off') {
    for (const domainEntry of registry.getAllDomains()) {
      const facadeExports = domainEntry.exports ?? [];
      if (facadeExports.length === 0) continue;

      const ownDomainModuleExports = new Set<string>();
      for (const mod of allModules) {
        if (mod.domain !== domainEntry.name) continue;
        for (const exp of mod.exports) {
          ownDomainModuleExports.add(exp);
        }
      }

      for (const symbol of facadeExports) {
        if (!ownDomainModuleExports.has(symbol)) {
          reportBySeverity(
            "FACADE_EXPORT_MISMATCH",
            `Domain "${domainEntry.name}" facade declares "${symbol}" in exports[] but no module in "${domainEntry.name}" exports it.`,
            `Ensure a module inside "${domainEntry.name}" declares "${symbol}" in its Module() exports[] or remove "${symbol}" from Domain("${domainEntry.name}") exports[].`,
          );
        }
      }
    }
  }

  // Step 7.1 — Validate shared[] declarations
  for (const mod of allModules) {
    const rawMod = registry.getRawModule(mod.name, mod.domain);
    if (!rawMod || !rawMod.shared || rawMod.shared.length === 0) {
      continue;
    }

    let seenGlobalShared = false;
    for (const sharedAlias of rawMod.shared) {
      const error = (
        code: KerithErrorCode,
        message: string,
        details: string,
      ) => {
        reportBySeverity(code, message, details);
      };

      // Check if it's a Kerith module alias (should be in imports[], not shared[])
      if (registry.hasModule(sharedAlias, mod.domain)) {
        error(
          "MODULE_IN_SHARED",
          `Module "${mod.name}" declares "${sharedAlias}" in shared[] but it is a Kerith module alias.`,
          `Move "${sharedAlias}" from shared[] to imports[] in Module() for "${mod.name}".`,
        );
        continue;
      }

      // R267 / R269 / R270: shared[] only accepts exact '@shared' (no subpaths, wildcards, or duplicates)
      if (sharedAlias !== "@shared") {
        error(
          "UNDECLARED_SHARED",
          `Module "${mod.name}" declares "${sharedAlias}" in shared[] but it is not a valid shared alias; only exact "@shared" is valid.`,
          `Global shared only accepts "@shared"; subpaths and wildcards are not allowed. Replace "${sharedAlias}" with "@shared" or remove it from shared[] in Module() for "${mod.name}".`,
        );
        continue;
      }

      if (seenGlobalShared) {
        error(
          "UNDECLARED_SHARED",
          `Module "${mod.name}" declares "@shared" multiple times in shared[].`,
          `Declare "@shared" at most once in shared[] in Module() for "${mod.name}".`,
        );
        continue;
      }
      seenGlobalShared = true;

      // Check if '@shared' is registered (folder exists)
      const sharedEntry = registry.getShared("@shared");
      if (!sharedEntry) {
        error(
          "UNDECLARED_SHARED",
          `Module "${mod.name}" declares "@shared" in shared[] but @shared is not registered.`,
          `Ensure a shared folder exists or remove "@shared" from shared[] in Module() for "${mod.name}".`,
        );
      }
    }
  }

  const indexOwners = new Map<string, { name: string; domain?: string }>();
  for (const mod of allModules) {
    const rawMod = registry.getRawModule(mod.name, mod.domain);
    if (rawMod) {
      indexOwners.set(normalizePath(path.resolve(rawMod.path)), {
        name: mod.name,
        domain: mod.domain,
      });
    }
  }
  for (const sub of registry.getAllSubModules()) {
    indexOwners.set(normalizePath(path.resolve(sub.path)), {
      name: sub.name,
      domain: sub.domain,
    });
  }

  const indexFilesByDirectory = new Map<string, string>();
  for (const file of allProjectFiles) {
    if (/^index\.(?:[cm]?[jt]sx?)$/i.test(path.basename(file))) {
      indexFilesByDirectory.set(normalizePath(path.resolve(path.dirname(file))), file);
    }
  }

  if (
    getRuntimeSeverity('GLOBAL_SHARED_REEXPORT', isStrict, config.severityOverrides) !== 'off' ||
    getRuntimeSeverity('DOMAIN_SHARED_REEXPORT', isStrict, config.severityOverrides) !== 'off'
  ) {
    for (const [directory, owner] of indexOwners) {
      const indexFile = indexFilesByDirectory.get(directory);
      if (!indexFile) continue;

      const reexports = await extractAstImportsAsync(indexFile);
      for (const reexport of reexports) {
        if (reexport.kind !== 'reexport' && reexport.kind !== 'export-star') continue;

        if (reexport.specifier === '@shared' || reexport.specifier.startsWith('@shared/')) {
          reportBySeverity(
            'GLOBAL_SHARED_REEXPORT',
            `The index of module "${owner.name}" reexports global shared symbols from "${reexport.specifier}".`,
            `File: ${path.normalize(indexFile)}:${reexport.line} — Do not expose global shared symbols as part of this module contract.`,
          );
        }

        if (/^@[^/]+\/shared(?:\/.*)?$/.test(reexport.specifier)) {
          reportBySeverity(
            'DOMAIN_SHARED_REEXPORT',
            `The index of module "${owner.name}" reexports shared symbols from its domain facade "${reexport.specifier}".`,
            `File: ${path.normalize(indexFile)}:${reexport.line} — Remove the domain shared symbols from the module contract.`,
          );
        }
      }
    }
  }

  // Step 7.2 — Validate that imports[] doesn't contain shared aliases
  for (const mod of allModules) {
    const rawMod = registry.getRawModule(mod.name, mod.domain);
    if (!rawMod || !rawMod.imports || rawMod.imports.length === 0) {
      continue;
    }

    for (const importEntry of rawMod.imports) {
      if (isSharedImportIdentifier(importEntry)) {
        reportBySeverity(
          "SHARED_IN_IMPORTS",
          `Module "${mod.name}" declares "${importEntry}" in imports[] but it is a shared alias.`,
          `Move "${importEntry}" from imports[] to shared[] in Module() for "${mod.name}".`,
        );
      }
    }
  }

  const subModulesByPath = registry
    .getAllSubModules()
    .map((sub) => ({
      sub,
      normPath: normalizePath(sub.path),
      parentPath: registry.getModule(sub.parentModule, sub.domain)?.path,
    }))
    .sort((a, b) => b.normPath.length - a.normPath.length);

  // Step 7.4 — Validate relative boundary violations (R225, R229)
  if (getRuntimeSeverity("RELATIVE_BOUNDARY_VIOLATION", isStrict, config.severityOverrides) !== 'off') {
    const allSourceFiles = allProjectFiles.filter((f) => !f.endsWith(".cjs"));
    const groupedForRelative = groupFilesByModulePath(
      allSourceFiles,
      sortedModulePaths,
    );

    for (const [modPath, files] of groupedForRelative) {
      const modRef = modulePathMap.get(modPath);
      if (!modRef) continue;

      for (const file of files) {
        const normFile = normalizePath(file);
        const subMatch = subModulesByPath.find(
          (entry) =>
            normFile === entry.normPath ||
            normFile.startsWith(`${entry.normPath}/`),
        );

        const boundaryDir = subMatch?.parentPath ?? modPath;
        const relViolations = extractRelativeCrossModuleImports(
          file,
          boundaryDir,
          undefined,
          subMatch?.parentPath
            ? { forbiddenRootIndexDir: subMatch.parentPath }
            : undefined,
        );

        for (const { specifier, line } of relViolations) {
          const ownerName = subMatch ? subMatch.sub.name : modRef.name;
          reportBySeverity(
            "RELATIVE_BOUNDARY_VIOLATION",
            `Relative import "${specifier}" in "${ownerName}" escapes module boundary.`,
            `File: ${path.normalize(file)}:${line} — Use the module's public alias and declare it in imports[] instead of relative paths outside the module.`,
          );
        }
      }
    }
  }

  // Step 7.5 — Undeclared / unused imports
  const runImportValidations =
    getRuntimeSeverity("DOMAIN_BOUNDARY_VIOLATION", isStrict, config.severityOverrides) !== 'off' ||
    getRuntimeSeverity("SHARED_SCOPE_VIOLATION", isStrict, config.severityOverrides) !== 'off' ||
    getRuntimeSeverity("UNDECLARED_IMPORT", isStrict, config.severityOverrides) !== 'off' ||
    getRuntimeSeverity("UNUSED_IMPORT", isStrict, config.severityOverrides) !== 'off' ||
    getRuntimeSeverity("SUBMODULE_DOMAIN_BYPASS", isStrict, config.severityOverrides) !== 'off' ||
    getRuntimeSeverity("SUBMODULE_DIRECT_SIBLING", isStrict, config.severityOverrides) !== 'off';
  const domainEntries = registry.getAllDomains().map((d) => ({
    name: d.name,
    dirPath: d.path,
  }));
  const configuredAliases = config.resolvedAliases ?? new Map<string, string>();
  if (runImportValidations) {
    // Reuse cached files (R146: module index.* counts as a regular non-test file for import/shared usage)
    const allSourceFiles = allProjectFiles.filter((f) => !f.endsWith(".cjs"));

    // Build a Map of module -> source files
    const filesByModule = new Map<string, string[]>();
    for (const mod of allModules) {
      filesByModule.set(buildModuleKey(mod.name, mod.domain), []);
    }

    const groupedSourceFiles = groupFilesByModulePath(
      allSourceFiles,
      sortedModulePaths,
    );
    for (const [modPath, files] of groupedSourceFiles) {
      const modRef = modulePathMap.get(modPath);
      if (modRef) {
        const key = buildModuleKey(modRef.name, modRef.domain);
        filesByModule.get(key)?.push(...files);
      }
    }

    for (const registeredMod of allModules) {
      const rawMod = registry.getRawModule(
        registeredMod.name,
        registeredMod.domain,
      );
      if (!rawMod) continue;

      const sourceFiles =
        filesByModule.get(
          buildModuleKey(registeredMod.name, registeredMod.domain),
        ) ?? [];
      const usedImports = new Set<string>();
      const registeredAliases = registry.getRegisteredAliases();

      const allActualImports = await Promise.all(
        sourceFiles.map(async (file) => {
          const actualImports = await extractModuleImportsAsync(
            file,
            registeredAliases,
          );
          return { file, actualImports };
        })
      );

      for (const { file, actualImports } of allActualImports) {
        const normFile = normalizePath(file);
        const currentSubMatch = subModulesByPath.find(
          (entry) =>
            normFile === entry.normPath ||
            normFile.startsWith(`${entry.normPath}/`),
        );

        for (const imp of actualImports) {
          // SUB-055b: SubModule cannot import its parent module's index via @modules/<parent>
          if (
            currentSubMatch &&
            imp.specifier === `@modules/${currentSubMatch.sub.parentModule}` &&
            getRuntimeSeverity("RELATIVE_BOUNDARY_VIOLATION", isStrict, config.severityOverrides) !== 'off'
          ) {
            reportBySeverity(
              "RELATIVE_BOUNDARY_VIOLATION",
              `SubModule "${currentSubMatch.sub.name}" cannot import parent module "${currentSubMatch.sub.parentModule}" via "${imp.specifier}" (PARENT_INDEX).`,
              `File: ${path.normalize(file)}:${imp.line} — Import internal files of "${currentSubMatch.sub.parentModule}" via relative paths instead of its root index.`,
            );
          }

          // AIE-104 / AIE-106: Detect SUBMODULE_DIRECT_SIBLING via specifier or physical path
          if (
            currentSubMatch &&
            getRuntimeSeverity("SUBMODULE_DIRECT_SIBLING", isStrict, config.severityOverrides) !== 'off'
          ) {
            let siblingName: string | null = null;
            if (imp.specifier.includes('/submodules/')) {
              siblingName = imp.specifier.split('/submodules/')[1] || null;
            } else if (imp.specifier.startsWith('@') && configuredAliases.size > 0) {
              for (const [aliasKey, absTarget] of configuredAliases.entries()) {
                const base = aliasKey.endsWith('/*') ? aliasKey.slice(0, -2) : aliasKey;
                const cleanTarget = absTarget.replace(/[/\\]\*$/, '');
                if (imp.specifier !== base && !imp.specifier.startsWith(`${base}/`)) continue;
                const subpath = imp.specifier === base ? '' : imp.specifier.slice(base.length + 1);
                const resolved = normalizePath(subpath ? path.resolve(cleanTarget, subpath) : cleanTarget);
                if (
                  resolved !== currentSubMatch.normPath &&
                  !resolved.startsWith(`${currentSubMatch.normPath}/`)
                ) {
                  const subMatch = resolved.match(/\/submodules\/([^/]+)/);
                  if (subMatch?.[1]) {
                    siblingName = subMatch[1];
                    break;
                  }
                }
              }
            }
            if (siblingName) {
              log.warn(
                `Direct sibling access: submodule "${currentSubMatch.sub.name}" directly imports sibling submodule "${siblingName}".`,
                {
                  _module: "bootstrap",
                  code: "SUBMODULE_DIRECT_SIBLING",
                  details: `File: ${path.normalize(file)}:${imp.line} — Access '${siblingName}' through parent module "@modules/${currentSubMatch.sub.parentModule}" or via relative path.`,
                },
              );
            }
          }

          const classified = classifyImportTarget(imp.specifier, classifierIndex);
          const isDeclaredFacade =
            classified.kind === 'domain-root' &&
            registeredMod.imports.includes(`@${classified.domain}`);
          if (classified.kind === 'domain-root' && classified.domain === registeredMod.domain) {
            reportOwnDomainFacade(
              registeredMod,
              imp.specifier,
              `Import the required sibling module directly and declare it in Module("${registeredMod.name}") imports[]. File: ${path.normalize(file)}:${imp.line}`,
            );
          }
          if (isDeclaredFacade) {
            usedImports.add(`@${classified.domain}`);
            const targetDomainEntry = registry.getDomain(classified.domain);
            const facadeExports = targetDomainEntry?.exports ?? [];
            if (targetDomainEntry) {
              for (const importedSymbol of imp.symbols ?? []) {
                if (importedSymbol.name === '*' || importedSymbol.name === 'default') continue;
                if (!facadeExports.includes(importedSymbol.name)) {
                  reportBySeverity(
                    "UNDECLARED_IMPORT",
                    `Module "${registeredMod.name}" imports symbol "${importedSymbol.name}" from domain facade "@${classified.domain}" but it is not declared in Domain("${classified.domain}") exports[].`,
                    `File: ${path.normalize(file)}:${imp.line} — Declare "${importedSymbol.name}" in exports[] of Domain("${classified.domain}") or remove the import.`,
                  );
                }
              }
            }
          }
          if (!isDeclaredFacade && isCrossDomainImport(registeredMod.domain, classified)) {
            const targetDomain =
              classified.kind === 'domain-module' || classified.kind === 'domain-root'
                ? classified.domain
                : (classified.kind === 'modules-alias' && classified.candidates.length > 0
                    ? classified.candidates[0].domain ?? 'none'
                    : 'none');

            const { message, details } = describeDomainBoundaryViolation(
              registeredMod.name,
              registeredMod.domain,
              imp.specifier,
              targetDomain,
            );

            const fullDetails = `File: ${path.normalize(file)}:${imp.line} — ${details}`;
            reportBySeverity("DOMAIN_BOUNDARY_VIOLATION", message, fullDetails);
          } else {
            let reportedSharedScope = false;
            if (imp.specifier.startsWith('@') && configuredAliases.size > 0) {
              const domainSharedEntries = registry.getAllShared().filter((e) => e.type === 'domain-scoped');
              if (domainSharedEntries.length > 0) {
                for (const [aliasKey, absTarget] of configuredAliases.entries()) {
                  if (imp.specifier !== aliasKey && !imp.specifier.startsWith(`${aliasKey}/`)) continue;
                  const subpath = imp.specifier === aliasKey ? '' : imp.specifier.slice(aliasKey.length + 1);
                  const resolved = normalizePath(subpath ? path.resolve(absTarget, subpath) : absTarget);
                  for (const ds of domainSharedEntries) {
                    const normDsDir = normalizePath(path.resolve(ds.path));
                    if (resolved === normDsDir || resolved.startsWith(`${normDsDir}/`)) {
                      reportedSharedScope = true;
                      if (registeredMod.domain !== ds.domain) {
                        reportBySeverity(
                          "SHARED_SCOPE_VIOLATION",
                          `'@${ds.domain}/shared' is only available within the '${ds.domain}' domain.`,
                          `File: ${path.normalize(file)}:${imp.line} — Configured alias "${imp.specifier}" resolves inside "${ds.alias}". Move this resource to '@shared' global if it needs to be cross-domain.`,
                        );
                      } else {
                        reportBySeverity(
                          "UNDECLARED_SHARED",
                          `Module "${registeredMod.name}" imports "${imp.specifier}" which bypasses "${ds.alias}" index via a configured alias.`,
                          `File: ${path.normalize(file)}:${imp.line} — Import from "${ds.alias}" instead of "${imp.specifier}".`,
                        );
                      }
                      break;
                    }
                  }
                }
              }
            }

            if (!reportedSharedScope) {
              const configAliasDomain = findConfigAliasDomainBypass(
                imp.specifier,
                registeredMod.domain,
                configuredAliases,
                domainEntries,
              );
              if (configAliasDomain) {
                const { message, details } = describeDomainBoundaryViolation(
                  registeredMod.name,
                  registeredMod.domain,
                  imp.specifier,
                  configAliasDomain,
                );
                const fullDetails = `File: ${path.normalize(file)}:${imp.line} — ${details}`;
                reportBySeverity("DOMAIN_BOUNDARY_VIOLATION", message, fullDetails);
              }
            }
          }

          if (imp.specifier.startsWith('@shared/')) {
            reportBySeverity(
              "UNDECLARED_SHARED",
              `Module "${registeredMod.name}" imports subpath "${imp.specifier}" from @shared, which is not allowed.`,
              `File: ${path.normalize(file)}:${imp.line} — Global shared has no public subpaths; import from "@shared" instead.`,
            );
          } else if (imp.specifier.startsWith('@') && configuredAliases.size > 0) {
            const globalShared = registry.getShared('@shared');
            if (globalShared) {
              const normGlobalShared = normalizePath(path.resolve(globalShared.path));
              for (const [aliasKey, absTarget] of configuredAliases.entries()) {
                if (aliasKey === '@shared') continue;
                if (imp.specifier !== aliasKey && !imp.specifier.startsWith(`${aliasKey}/`)) continue;
                const subpath = imp.specifier === aliasKey ? '' : imp.specifier.slice(aliasKey.length + 1);
                const resolved = normalizePath(subpath ? path.resolve(absTarget, subpath) : absTarget);
                if (resolved === normGlobalShared || resolved.startsWith(`${normGlobalShared}/`)) {
                  reportBySeverity(
                    "UNDECLARED_SHARED",
                    `Module "${registeredMod.name}" imports "${imp.specifier}" which bypasses @shared via a configured alias.`,
                    `File: ${path.normalize(file)}:${imp.line} — Import from "@shared" instead of "${imp.specifier}".`,
                  );
                  break;
                }
              }
            }
          }

          if (
            classified.kind === 'domain-shared' &&
            registry.hasDomain(classified.domain)
          ) {
            if (registeredMod.domain !== classified.domain) {
              reportBySeverity(
                "SHARED_SCOPE_VIOLATION",
                `'@${classified.domain}/shared' is only available within the '${classified.domain}' domain.`,
                `File: ${path.normalize(file)}:${imp.line} — Move this resource to '@shared' global if it needs to be cross-domain.`,
              );
            } else if (imp.specifier !== `@${classified.domain}/shared`) {
              reportBySeverity(
                "UNDECLARED_SHARED",
                `Module "${registeredMod.name}" imports subpath "${imp.specifier}" from "@${classified.domain}/shared", which is not allowed.`,
                `File: ${path.normalize(file)}:${imp.line} — Domain shared has no public subpaths; import from "@${classified.domain}/shared" instead.`,
              );
            }
          }

          let targetModuleName: string | undefined;
          let targetDomain: string | undefined;

          if (classified.kind === 'domain-module') {
            targetModuleName = classified.name;
            targetDomain = classified.domain;
          } else if (classified.kind === 'modules-alias') {
            targetModuleName = classified.name;
            const sameDomain = classified.candidates.find((c) => c.domain === registeredMod.domain);
            const flatCandidate = classified.candidates.find((c) => c.domain === undefined);
            targetDomain = sameDomain
              ? registeredMod.domain
              : (flatCandidate ? undefined : classified.candidates[0]?.domain);
          } else if (classified.kind === 'other') {
            if (imp.specifier.startsWith('@') && configuredAliases.size > 0) {
              let bestMatch: { base: string; target: string } | null = null;
              for (const [aliasKey, absTarget] of configuredAliases.entries()) {
                const base = aliasKey.endsWith('/*') ? aliasKey.slice(0, -2) : aliasKey;
                const cleanTarget = absTarget.replace(/[/\\]\*$/, '');
                if (imp.specifier === base || imp.specifier.startsWith(`${base}/`)) {
                  if (!bestMatch || base.length > bestMatch.base.length) {
                    bestMatch = { base, target: cleanTarget };
                  }
                }
              }
              if (bestMatch) {
                const sub = imp.specifier === bestMatch.base ? '' : imp.specifier.slice(bestMatch.base.length + 1);
                const resolved = normalizePath(sub ? path.resolve(bestMatch.target, sub) : path.resolve(bestMatch.target));
                const matchedMod = allModules.find((m) => {
                  const normModDir = normalizePath(path.resolve(m.path));
                  return resolved === normModDir || resolved.startsWith(`${normModDir}/`);
                });
                if (matchedMod) {
                  targetModuleName = matchedMod.name;
                  targetDomain = matchedMod.domain;
                }
              }
            }
            if (!targetModuleName) {
              const parts = imp.specifier.split('/');
              const fallbackName = (parts[1] || parts[0]).replace(/^@/, '');
              if (registry.hasModule(fallbackName, registeredMod.domain)) {
                targetModuleName = fallbackName;
                targetDomain = registeredMod.domain;
              }
            }
          }

          if (!targetModuleName) continue;

          const targetKey = buildModuleKey(targetModuleName, targetDomain);
          const currentKey = buildModuleKey(registeredMod.name, registeredMod.domain);
          if (targetKey === currentKey) continue;

          if (!registry.hasModule(targetModuleName, registeredMod.domain)) continue;

          const targetRaw = registry.getRawModule(targetModuleName, targetDomain);
          const importIsDeclared = registeredMod.imports.includes(targetModuleName) ||
            registeredMod.imports.includes(`@modules/${targetModuleName}`) ||
            (targetDomain ? registeredMod.imports.includes(`@${targetDomain}/${targetModuleName}`) : false);
          if (importIsDeclared && targetRaw && (targetRaw.exports ?? []).length > 0) {
            for (const importedSymbol of imp.symbols ?? []) {
              if (importedSymbol.name === '*' || importedSymbol.name === 'default') continue;
              if (!(targetRaw.exports ?? []).includes(importedSymbol.name)) {
                const message = `Module "${registeredMod.name}" imports symbol "${importedSymbol.name}" from "${targetModuleName}" but it is not declared in exports[].`;
                const details = `File: ${path.normalize(file)}:${imp.line} — Declare "${importedSymbol.name}" in exports[] of Module("${targetModuleName}") or remove the import.`;
                reportBySeverity("UNDECLARED_IMPORT", message, details);
              }
            }
          }

          usedImports.add(targetModuleName);

          if (!registeredMod.imports.includes(targetModuleName)) {
            const message = `Module "${registeredMod.name}" imports from "${targetModuleName}" but it is not declared in imports[].`;
            const details = `File: ${path.normalize(file)}:${imp.line} — Add "${targetModuleName}" to Module() imports array for "${registeredMod.name}".`;

            reportBySeverity("UNDECLARED_IMPORT", message, details);
          }
        }
      }

      for (const declared of registeredMod.imports) {
        const isOwnDomainFacade =
          registeredMod.domain && declared === `@${registeredMod.domain}`;
        if (!usedImports.has(declared) && !isOwnDomainFacade) {
          const message = `Module "${registeredMod.name}" declares import "${declared}" but never uses it.`;
          reportBySeverity(
            "UNUSED_IMPORT",
            message,
            `Remove "${declared}" from imports[] in "${registeredMod.name}".`,
          );
        }
      }
    }
  }

  if (
    config.resolvedRules?.circularDependency !== false &&
    getRuntimeSeverity("CIRCULAR_DEPENDENCY", isStrict, config.severityOverrides) !== 'off'
  ) {
    const cycles = registry.findCircularDependencies();
    if (cycles.length > 0) {
      const cycleStrings = cycles.map((cycle) => cycle.join(" -> ")).join(" | ");
      reportBySeverity(
        "CIRCULAR_DEPENDENCY",
        `Circular dependency detected. Extract the shared dependency into a separate module.`,
        `Cycles found: ${cycleStrings}`,
      );
    }
  }

  if (getRuntimeSeverity("SHARED_IMPORTS_BUSINESS", isStrict, config.severityOverrides) !== 'off') {
    const sharedEntries = registry.getAllShared();
    if (sharedEntries.length > 0) {
      const classifierIndex = buildClassifierIndexFromRegistry(registry);
      const businessDirs: BusinessTargetDir[] = [
        ...registry.getAllSubModules().filter((s) => Boolean(s.path)).map((s) => ({ label: `submodule "${s.name}"`, dirPath: s.path })),
        ...registry.getAllModules().filter((m) => Boolean(m.path)).map((m) => ({ label: `module "${m.name}"`, dirPath: m.path })),
        ...registry.getAllDomains().filter((d) => Boolean(d.path)).map((d) => ({ label: `domain "${d.name}"`, dirPath: d.path })),
      ].sort((a, b) => b.dirPath.length - a.dirPath.length);

      for (const sharedEntry of sharedEntries) {
        const normSharedDir = normalizePath(path.resolve(sharedEntry.path));
        let sharedFiles = allProjectFiles.filter((f) => {
          if (f.endsWith(".cjs")) return false;
          const normF = normalizePath(path.resolve(f));
          return normF === normSharedDir || normF.startsWith(`${normSharedDir}/`);
        });

        if (sharedFiles.length === 0 && fs.existsSync(sharedEntry.path)) {
          sharedFiles = fg.sync("**/*.{ts,js,mts,mjs}", {
            cwd: sharedEntry.path,
            absolute: true,
            onlyFiles: true,
            ignore: ["**/*.test.*", "**/*.spec.*", "**/*.d.ts", "**/node_modules/**"],
          });
        }

        const scopeLabel = sharedEntry.type === 'global' ? 'Global shared' : `Domain shared "${sharedEntry.alias}"`;
        for (const file of sharedFiles) {
          const imports = await extractAstImportsAsync(file);
          for (const imp of imports) {
            const targetLabel = findSharedBusinessImportTarget({
              filePath: file,
              specifier: imp.specifier,
              sharedDir: sharedEntry.path,
              classifierIndex,
              businessDirs,
              configuredAliases,
              currentSharedAlias: sharedEntry.alias,
            });
            if (targetLabel) {
              reportBySeverity(
                "SHARED_IMPORTS_BUSINESS",
                `${scopeLabel} imports business target ${targetLabel} via "${imp.specifier}".`,
                `File: ${path.normalize(file)}:${imp.line} — Shared cannot depend on business modules. Move shared contracts into "${sharedEntry.alias}" or invert the dependency.`,
              );
            }
          }
        }
      }
    }
  }

  // Mutate context
  diagnostics.throwIfErrors({ cwd: ctx.cwd });
  ctx.modulePathMap = modulePathMap;
  ctx.sortedModulePaths = sortedModulePaths;
}
