import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { KerithConfig } from '../../config/kerith-config.types.js';

// Default package specifier — used as fallback when the file path cannot be resolved.
const HOOK_URL = '@kerith/core/preload-hook';


import { scanFromConfig } from '../../bootstrap/scanner.js';
import {
  generateAliasTable,
  writeAliasTableFile,
  type AliasTableFile,
} from '../../bootstrap/alias-table.js';

export interface GeneratePreloadOptions {
  warn?: (msg: string) => void;
  writeTable?: boolean;
  tableFile?: AliasTableFile;
}

export async function generatePreloadFile(
  config: KerithConfig,
  version: string,
  cwd: string,
  options?: GeneratePreloadOptions,
): Promise<string> {
  const originPath = config.origin
    ? path.resolve(cwd, config.origin)
    : path.resolve(cwd, 'src');

  const warnCollision = (msg: string): void => {
    if (options?.warn) {
      options.warn(msg);
    } else {
      console.warn(msg);
    }
  };

  let tableFile: AliasTableFile;
  try {
    tableFile =
      options?.tableFile ??
      (await generateAliasTable({ cwd, originPath, warn: options?.warn }));
    if (options?.writeTable !== false) {
      writeAliasTableFile(cwd, tableFile);
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    warnCollision(
      `[Kerith] Failed to generate alias table: ${message}. Writing empty alias table to preload.js.`,
    );
    tableFile = { version, entries: {} };
  }

  let modulesBase = '';
  if (config.origin) {
    modulesBase = config.origin.replace(/\\/g, '/');
  } else if (config.modules) {
    modulesBase = config.modules.replace(/\\/g, '/');
  }
  
  if (modulesBase.endsWith('/*')) {
      modulesBase = modulesBase.slice(0, -2);
    }

  const kerithDir = path.join(cwd, '.kerith');

  function getRelativePathStr(targetRelToCwd: string) {
    const targetAbs = path.resolve(cwd, targetRelToCwd);
    const rel = path.relative(kerithDir, targetAbs).replace(/\\/g, '/');
    // Ensure it starts with '.' or '..' 
    if (!rel.startsWith('.')) {
        return './' + rel;
    }
    return rel;
  }

  const escapeStr = (str: string) => str.replace(/'/g, "\\'");
  
  const modulesDirRel = escapeStr(getRelativePathStr(modulesBase));

  const aliases: Record<string, string> = {
    '@modules': `resolve(__dirname, '${modulesDirRel}')`
  };
  const seenAliasPaths = new Map<string, string>();
  const collidedModuleAliases = new Set<string>();

  const setPreloadAlias = (key: string, expr: string, displayPath: string): void => {
    if (collidedModuleAliases.has(key)) {
      return;
    }

    const existingPath = seenAliasPaths.get(key);
    if (existingPath !== undefined) {
      if (existingPath === displayPath) {
        return;
      }

      if (key.startsWith('@modules/')) {
        collidedModuleAliases.add(key);
        delete aliases[key];
        warnCollision(
          `[Kerith] Ambiguous module alias "${key}" matches multiple modules (${existingPath} and ${displayPath}). ` +
          `Omitting "${key}" from preload; rename one of the modules or expose symbols through its domain facade.`,
        );
        return;
      }

      warnCollision(
        `[Kerith] Alias "${key}" collision between "${existingPath}" and "${displayPath}". ` +
        `Keeping "${existingPath}" and ignoring "${displayPath}".`,
      );
      return;
    }

    seenAliasPaths.set(key, displayPath);
    aliases[key] = expr;
  };

  if (config.aliases) {
    for (const [alias, target] of Object.entries(config.aliases)) {
      const relTarget = getRelativePathStr(target);
      setPreloadAlias(
        escapeStr(alias),
        `resolve(__dirname, '${escapeStr(relTarget)}')`,
        relTarget,
      );
    }
  }

  // 2. Detect domains from origin
  const scanResult = await scanFromConfig(config, cwd);
  for (const domain of scanResult.domains) {
    const alias = escapeStr(`@${domain.name}`);
    const targetPath = domain.indexPath ?? domain.dirPath;
    const relTarget = getRelativePathStr(targetPath);
    setPreloadAlias(
      alias,
      `resolve(__dirname, '${escapeStr(relTarget)}')`,
      relTarget,
    );
  }

  // 3. Add shared aliases from scanResult
  for (const sharedEntry of (scanResult.shared ?? [])) {
    const alias = escapeStr(sharedEntry.alias);
    const targetPath = sharedEntry.indexPath ?? sharedEntry.path;
    const relTarget = getRelativePathStr(targetPath);
    setPreloadAlias(
      alias,
      `resolve(__dirname, '${escapeStr(relTarget)}')`,
      relTarget,
    );
  }

  // 4. Add exact per-module aliases (AIE-013 / AIE-047) pointing to indexPath.
  for (const mod of scanResult.modules) {
    const alias = escapeStr(`@modules/${mod.name}`);
    const relTarget = getRelativePathStr(mod.indexPath);
    setPreloadAlias(
      alias,
      `resolve(__dirname, '${escapeStr(relTarget)}')`,
      relTarget,
    );
  }

  const manualAliasesList = config.aliases ? Object.keys(config.aliases) : [];
  const contextualDomains = scanResult.domains.map((d) => ({
    name: d.name,
    relPath: getRelativePathStr(d.dirPath),
  }));
  const contextualModules = scanResult.modules.map((m) => ({
    name: m.name,
    domain: m.domain,
    indexRelPath: getRelativePathStr(m.indexPath),
    dirRelPath: getRelativePathStr(m.dirPath),
  }));


const contextualDomainsEntries = contextualDomains
  .map((d) => `      { name: '${escapeStr(d.name)}', path: resolve(__dirname, '${escapeStr(d.relPath)}') },`)
  .join('\n');
const contextualModulesEntries = contextualModules
  .map(
    (m) =>
      `      { name: '${escapeStr(m.name)}', ${m.domain ? `domain: '${escapeStr(m.domain)}', ` : ''}indexPath: resolve(__dirname, '${escapeStr(m.indexRelPath)}'), dirPath: resolve(__dirname, '${escapeStr(m.dirRelPath)}') },`,
  )
  .join('\n');

  const aliasesEntries = Object.entries(aliases)
    .map(([key, val]) => `    '${key}': ${val},`)
    .join('\n');

  // Resolve the real absolute path of the preload-hook file at generation time.
  // This avoids a Node.js v24 bug on Windows where the ESM loader worker thread
  // does not follow directory junctions (created by `npm install file:...`) when
  // resolving package specifiers, causing ERR_MODULE_NOT_FOUND at runtime.
  let hookUrl: string;
  try {
    const { createRequire } = await import('node:module');
    const cwdPkgPath = path.join(cwd, 'node_modules', '@kerith', 'core', 'package.json');
    const req = createRequire(cwdPkgPath);
    const resolvedHookPath = req.resolve('./dist/preload/preload-hook.js');
    hookUrl = pathToFileURL(resolvedHookPath).href;
  } catch {
    // Fallback to package specifier if resolution fails (e.g., not installed via file:)
    hookUrl = HOOK_URL;
  }

  const resolveAliasesEnabled = config.resolveAliases !== false;

  return `// Auto-generated by kerith sync-preload v${version}. Do not edit.
// To regenerate: npx kerith sync-preload

import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { createResolveHook, initPreloadVirtualAliases } from '${hookUrl}';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Preload configuration
const KERITH_PRELOAD_CONFIG = {
  modulesDir: resolve(__dirname, '${modulesDirRel}'),
  aliases: {
${aliasesEntries}
  },
  contextual: {
    manualAliases: ${JSON.stringify(manualAliasesList)},
    domains: [
${contextualDomainsEntries}
    ],
    modules: [
${contextualModulesEntries}
    ],
  },
  aliasTable: ${JSON.stringify(tableFile.entries, null, 2)},
  preloaded: ${resolveAliasesEnabled},
  _version: '${escapeStr(version)}'
};

globalThis.__KERITH_PRELOAD_CONFIG__ = KERITH_PRELOAD_CONFIG;

${
  resolveAliasesEnabled
    ? `// Create resolve hook with precomputed alias structures at top-level
const resolveHook = createResolveHook(KERITH_PRELOAD_CONFIG.aliases, KERITH_PRELOAD_CONFIG.contextual);

// Register the hook directly with registerHooks()
registerHooks({
  resolve: resolveHook
});

// Initialize virtual alias runtime table and register virtual hooks ({ resolve, load })
initPreloadVirtualAliases(KERITH_PRELOAD_CONFIG.aliasTable, resolve(__dirname, '..'), KERITH_PRELOAD_CONFIG._version);`
    : `// Alias resolution disabled (resolveAliases: false in kerith.config)`
}
`;
}
