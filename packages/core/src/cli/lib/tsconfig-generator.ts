import fs from 'node:fs';
import path from 'node:path';
import fg from 'fast-glob';
import type { KerithConfig } from '../../config/kerith-config.types.js';
import { scanFromConfig } from '../../bootstrap/scanner.js';

export async function generatePathAliases(config: KerithConfig, cwd: string, logger?: any): Promise<Record<string, string[]>> {
  const pathsObj: Record<string, string[]> = {};
  const seenAliases = new Map<string, string>();
  const collidedModuleKeys = new Set<string>();

  const emitCollisionWarning = (message: string): void => {
    if (logger?.warn) {
      logger.warn(message, { _module: 'alias' });
    } else {
      console.warn(`[Kerith] ${message}`);
    }
  };

  const setPathAlias = (key: string, relPath: string): void => {
    if (collidedModuleKeys.has(key)) {
      return;
    }

    const existingPath = seenAliases.get(key);
    if (existingPath !== undefined) {
      if (existingPath === relPath) {
        return;
      }

      if (key.startsWith('@modules/')) {
        collidedModuleKeys.add(key);
        delete pathsObj[key];
        emitCollisionWarning(
          `[Kerith] Ambiguous module alias "${key}" matches multiple modules (${existingPath} and ${relPath}). ` +
          `Omitting "${key}" from tsconfig paths; rename one of the modules or expose symbols through its domain facade.`,
        );
        return;
      }

      emitCollisionWarning(
        `[Kerith] Alias "${key}" collision between "${existingPath}" and "${relPath}". ` +
        `Keeping "${existingPath}" and ignoring "${relPath}".`,
      );
      return;
    }

    seenAliases.set(key, relPath);
    pathsObj[key] = [relPath];
  };

  const scanResult = await scanFromConfig(config, cwd);
  const domainDirSet = new Set(scanResult.domains.map((d) => path.resolve(d.dirPath)));
  const sharedDirSet = new Set(scanResult.shared.map((s) => path.resolve(s.path)));

  // 1. Register base modules generated paths (AIE-056: exact @modules/<name> to index only, no /* wildcard)
  let moduleDirs: string[] = [];
  if (config.origin) {
    const globPattern = `${config.origin.replace(/\\/g, '/')}/**/index.{ts,js,mts,mjs}`;
    const indexFiles = await fg(globPattern, { absolute: true, cwd });
    moduleDirs = Array.from(new Set(indexFiles.map((f) => path.dirname(f))));
  } else if (config.modules) {
    const globPattern = config.modules.replace(/\\/g, '/');
    moduleDirs = await fg(globPattern, {
      onlyDirectories: true,
      absolute: true,
      cwd
    });
  }

    moduleDirs.sort();

    for (const dirPath of moduleDirs) {
      const resolvedDir = path.resolve(dirPath);
      if (domainDirSet.has(resolvedDir) || sharedDirSet.has(resolvedDir)) continue;

      const modName = path.basename(dirPath);
      const aliasKey = `@modules/${modName}`;

      const indexPath =
        ['index.ts', 'index.js', 'index.mts', 'index.mjs']
          .map((file) => path.join(dirPath, file))
          .find((candidate) => fs.existsSync(candidate)) ?? path.join(dirPath, 'index.ts');

      if (fs.existsSync(indexPath)) {
        let relativeIndexPath = path.relative(cwd, indexPath).replace(/\\/g, '/');
        if (!relativeIndexPath.startsWith('./') && !relativeIndexPath.startsWith('../')) {
          relativeIndexPath = './' + relativeIndexPath;
        }
        setPathAlias(aliasKey, relativeIndexPath);
      }
    }

    // 2. Detect domains using scanner (Fase 7 — AIE-057: exact @<domain> to index only, no /* wildcard)
    let packageJson: any = null;
    try {
      packageJson = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf-8'));
    } catch (_e) {
      // Ignorar si no hay package.json
    }

    const allDependencies = new Set([
      ...Object.keys(packageJson?.dependencies || {}),
      ...Object.keys(packageJson?.devDependencies || {}),
      ...Object.keys(packageJson?.peerDependencies || {})
    ]);

    for (const domain of scanResult.domains) {
      const aliasKey = `@${domain.name}`;

      if (allDependencies.has(aliasKey)) {
        if (logger) {
          logger.warn(`[Kerith] Alias "${aliasKey}" conflicts with npm package. Consider renaming your domain.`, { _module: 'alias' });
        } else {
          console.warn(`[Kerith] Alias "${aliasKey}" conflicts with npm package. Consider renaming your domain.`);
        }
      }

      const indexPath =
        ['index.ts', 'index.js', 'index.mts', 'index.mjs']
          .map((file) => path.join(domain.dirPath, file))
          .find((candidate) => fs.existsSync(candidate)) ?? path.join(domain.dirPath, 'index.ts');

      if (fs.existsSync(indexPath)) {
        let relativeIndexPath = path.relative(cwd, indexPath).replace(/\\/g, '/');
        if (!relativeIndexPath.startsWith('./') && !relativeIndexPath.startsWith('../')) {
          relativeIndexPath = './' + relativeIndexPath;
        }
        setPathAlias(aliasKey, relativeIndexPath);
      }
    }

    // 3. Add shared aliases from scanResult
    // Only generate entries for folders that actually exist on disk — spec requirement.
    for (const sharedEntry of scanResult.shared) {
      if (!fs.existsSync(sharedEntry.path)) continue;

      const aliasKey = sharedEntry.alias;

      let relativeDirPath = path.relative(cwd, sharedEntry.path).replace(/\\/g, '/');
      if (!relativeDirPath.startsWith('./') && !relativeDirPath.startsWith('../')) {
        relativeDirPath = './' + relativeDirPath;
      }

      const indexPath =
        ['index.ts', 'index.js', 'index.mts', 'index.mjs']
          .map((file) => path.join(sharedEntry.path, file))
          .find((candidate) => fs.existsSync(candidate)) ?? path.join(sharedEntry.path, 'index.ts');

      if (fs.existsSync(indexPath)) {
        let relativeIndexPath = path.relative(cwd, indexPath).replace(/\\/g, '/');
        if (!relativeIndexPath.startsWith('./') && !relativeIndexPath.startsWith('../')) {
          relativeIndexPath = './' + relativeIndexPath;
        }
        setPathAlias(aliasKey, relativeIndexPath);
      } else {
        // Folder exists but no index file — map to the directory itself
        setPathAlias(aliasKey, relativeDirPath);
      }
    }
  // 3. Register manual custom aliases 
  if (config.aliases) {
    for (const [alias, target] of Object.entries(config.aliases)) {
      const absoluteTarget = path.isAbsolute(target) ? target : path.resolve(cwd, target);
      const cleanAlias = alias.replace(/\/\*$/, '');
      
      let relativeTarget = path.relative(cwd, absoluteTarget).replace(/\\/g, '/');
      if (!relativeTarget.startsWith('./') && !relativeTarget.startsWith('../')) {
        relativeTarget = './' + relativeTarget;
      }

      const exists = fs.existsSync(absoluteTarget);
      const isDir = exists ? fs.statSync(absoluteTarget).isDirectory() : !path.extname(absoluteTarget);

      if (isDir) {
        const tsIndex = path.join(absoluteTarget, 'index.ts');
        const jsIndex = path.join(absoluteTarget, 'index.js');
        
        // Base mapping: prioritize index file for better IDE resolution
        if (fs.existsSync(tsIndex)) {
            const relIndex = path.relative(cwd, tsIndex).replace(/\\/g, '/');
            setPathAlias(cleanAlias, relIndex.startsWith('.') ? relIndex : './' + relIndex);
        } else if (fs.existsSync(jsIndex)) {
            const relIndex = path.relative(cwd, jsIndex).replace(/\\/g, '/');
            setPathAlias(cleanAlias, relIndex.startsWith('.') ? relIndex : './' + relIndex);
        } else {
            setPathAlias(cleanAlias, relativeTarget);
        }
        
        // Wildcard mapping for sub-path resolution
        setPathAlias(`${cleanAlias}/*`, `${relativeTarget}/*`);
      } else {
        // It's a file or doesn't exist yet (we still map it for TS)
        setPathAlias(cleanAlias, relativeTarget);
      }
    }
  }

  return pathsObj;
}

export interface DomainTsconfigEntry {
  domain: string;
  domainDir: string;
  tsconfigPath: string;
  extendsPath: string;
  paths: Record<string, string[]>;
}

/**
 * Generates per-domain `tsconfig.json` path overrides when multiple domains share
 * a module name (e.g. `billing/orders` and `shipping/orders`). Root `tsconfig.json`
 * omits the ambiguous `@modules/<name>` key, while each domain's `tsconfig.json`
 * extends the root tsconfig and maps `@modules/<name>` to its own module index.
 */
export async function generateDomainTsconfigs(
  config: KerithConfig,
  cwd: string,
  rootTsconfigPath: string = 'tsconfig.json',
): Promise<DomainTsconfigEntry[]> {
  const scanResult = await scanFromConfig(config, cwd);
  const nameCounts = new Map<string, number>();
  for (const mod of scanResult.modules) {
    nameCounts.set(mod.name, (nameCounts.get(mod.name) ?? 0) + 1);
  }

  const collidingNames = new Set(
    Array.from(nameCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([name]) => name),
  );

  if (collidingNames.size === 0) {
    return [];
  }

  const absRootTsconfig = path.resolve(cwd, rootTsconfigPath);
  const entriesByDomain = new Map<string, DomainTsconfigEntry>();

  for (const domain of scanResult.domains) {
    const domainModules = scanResult.modules.filter(
      (m) => m.domain === domain.name && collidingNames.has(m.name),
    );
    if (domainModules.length === 0) continue;

    const domainPaths: Record<string, string[]> = {};
    for (const mod of domainModules) {
      let relIndex = path.relative(domain.dirPath, mod.indexPath).replace(/\\/g, '/');
      if (!relIndex.startsWith('./') && !relIndex.startsWith('../')) {
        relIndex = './' + relIndex;
      }
      domainPaths[`@modules/${mod.name}`] = [relIndex];
    }

    let extendsPath = path.relative(domain.dirPath, absRootTsconfig).replace(/\\/g, '/');
    if (!extendsPath.startsWith('./') && !extendsPath.startsWith('../')) {
      extendsPath = './' + extendsPath;
    }

    entriesByDomain.set(domain.name, {
      domain: domain.name,
      domainDir: domain.dirPath,
      tsconfigPath: path.join(domain.dirPath, 'tsconfig.json'),
      extendsPath,
      paths: domainPaths,
    });
  }

  return Array.from(entriesByDomain.values());
}
