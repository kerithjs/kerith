import { Command } from 'commander';
import path from 'node:path';
import fs from 'node:fs';
import pc from 'picocolors';
import { KerithError } from '../../core/errors.js';
import { loadConfig } from '../../core/config.js';
import { buildModuleGraph } from '../lib/graph-builder.js';
import {
  detectViolations,
  detectAliasViolations,
  ViolationType,
  type StandardViolation,
} from '../lib/violations.js';
import {
  getCheckSeverity,
  getSeverity,
  VIOLATION_TO_SEVERITY_CODE,
} from '../../core/severity-table.js';
import { runQualityRules } from '../lib/rules-engine.js';
import { printCheckReport, summarize, AYU, type CheckReportData } from '../lib/check-reporter.js';
import { loadNitsRegistry, saveNitsRegistry, initNitsRegistry, inferProjectName, scanShadowFiles } from '../../nits/nits-store.js';
import { createLogger, defaultLogHandler } from '../../core/logger.js';
import { reconcile, buildUpdatedNitsRegistry, buildNitsIdMap } from '../../nits/nits-reconciler.js';
import { computeModuleHash } from '../../nits/nits-hash.js';
import type { DiscoveredModule, NitsModuleRecord } from '../../types/nits.js';
import { checkSharedAccess } from '../lib/shared-checker.js';
import { createRegistry, registryContext, buildModuleKey } from '../../core/registry.js';
import { registerEntitiesFromScan } from '../../bootstrap/register-from-scan.js';
import { scanFromConfig } from '../../bootstrap/scanner.js';
import { loadDomainRegistry } from '../../nits/domain-store.js';
import { scanAliasDeclarations, type AliasScanResult } from '../../bootstrap/alias-scan.js';

function resolveCorePkgVersion(): string | null {
  const depths = [
    '../../package.json',      // dist/cli/ → packages/core/ (dev/local link)
    '../../../package.json',   // dist/cli/ → node_modules/@vlynk-studios/Kerith-core/ (prod)
    '../../../../package.json',
  ];
  for (const depth of depths) {
    try {
      const url = new URL(depth, import.meta.url);
      if (fs.existsSync(url)) {
        const pkg = JSON.parse(fs.readFileSync(url, 'utf8'));
        if (pkg.name?.includes('kerith')) return pkg.version;
      }
    } catch {
      // Ignore error and try the next depth
    }
  }
  return null;
}

/**
 * Converts a fatal static-alias-scan error into a reportable `kerith check`
 * violation, so a broken declaration never crashes the CLI with a stack trace.
 */
export function aliasScanErrorToViolation(err: unknown): StandardViolation {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? (err as { code?: string }).code
      : undefined;
  const isCycle = code === 'ALIAS_CIRCULAR';
  const message = err instanceof Error ? err.message : String(err);
  const cycleMatch = isCycle ? /:\s*(@[^\n]+)$/.exec(message) : null;
  const details =
    err && typeof err === 'object' && 'details' in err
      ? (err as { details?: string }).details
      : undefined;

  const type = isCycle ? ViolationType.ALIAS_CYCLE : ViolationType.ALIAS_SCAN_ERROR;
  const violation: StandardViolation = {
    type,
    severity: getCheckSeverity(type),
    module: '',
    message,
    suggestion: details
      ? String(details).replace(/\s*\n\s*/g, ' | ')
      : isCycle
        ? 'Break the circular dependency between aliases.'
        : 'Fix the static alias declaration before running `kerith check`.',
  };
  if (cycleMatch) violation.cycle = cycleMatch[1].split(' → ');
  return violation;
}

export function checkCommand(): Command {
  const check = new Command('check');

  check
    .description('Analyzes the project structural integrity to detect architectural violations')
    .option('--strict', 'Deprecated alias for --max-warnings 0', false)
    .option('--max-warnings <number>', 'Exit with code 1 when warnings exceed this number', (value) => Number(value))
    .option('--module <moduleName>', 'Filter analysis by a specific module')
    .option('--level <level>', 'Filter output section: domain | module | submodule | flat')
    .option('--format <format>', 'Output format: text or json', 'text')
    .option('--no-circular', 'Skip circular dependency detection')
    .option('--write', 'Persist NITS identity registry and shadow files (check is read-only by default)', false)
    .option('--verbose', 'Show verbose output including internal NITS IDs')
    .action(async (options) => {
        const VALID_LEVELS = new Set(['domain', 'module', 'submodule', 'flat']);
        const VALID_FORMATS = new Set(['text', 'json']);

        if (options.level !== undefined && !VALID_LEVELS.has(options.level)) {
          throw new KerithError(
            'CLI_ERROR',
            `Invalid --level "${options.level}". Expected one of: domain, module, submodule, flat.`,
          );
        }
        if (!VALID_FORMATS.has(options.format)) {
          throw new KerithError(
            'CLI_ERROR',
            `Invalid --format "${options.format}". Expected one of: text, json.`,
          );
        }
        if (
          options.maxWarnings !== undefined &&
          (!Number.isInteger(options.maxWarnings) || options.maxWarnings < 0)
        ) {
          throw new KerithError('CLI_ERROR', `Invalid --max-warnings "${options.maxWarnings}". Expected a non-negative integer.`);
        }
        if (options.strict && options.maxWarnings !== undefined) {
          throw new KerithError('CLI_ERROR', 'Use either --strict or --max-warnings, not both.');
        }

        const isJson = options.format === 'json';
        const maxWarnings = options.maxWarnings ?? (options.strict ? 0 : Number.POSITIVE_INFINITY);
        if (options.strict) {
          process.stderr.write('[DEPRECATED_CLI_OPTION] --strict is deprecated; use --max-warnings 0.\n');
        }
        const logHandler = isJson
          ? (_level: string, message: string) => { process.stderr.write(`${message}\n`); }
          : defaultLogHandler;
        const warnOutput = (msg: string) => (isJson ? console.error(msg) : console.log(msg));

        const cwd = process.cwd();
        const config = await loadConfig({ logger: logHandler });

        const logger = createLogger(logHandler, 'info', 'check');

        // Pre-loader verification
        const preloadPath = path.join(cwd, '.kerith', 'preload.js');
        if (!fs.existsSync(preloadPath)) {
            warnOutput(`\n  ${AYU.orange}⚠  Pre-loader not detected. Run "npx kerith sync-preload" to optimize alias resolution.\x1b[0m\n`);
        } else {
            try {
                const content = fs.readFileSync(preloadPath, 'utf8');
                const versionMatch = content.match(/_version:\s*'([^']+)'/);
                if (versionMatch) {
                    const preloadVersion = versionMatch[1];
                    const currentVersion = resolveCorePkgVersion();
                    
                    if (currentVersion && preloadVersion !== currentVersion) {
                        warnOutput(`\n  ${AYU.orange}⚠  Pre-loader version mismatch (found v${preloadVersion}, core is v${currentVersion}). Run "npx kerith sync-preload" to update.\x1b[0m\n`);
                    }
                }
            } catch (err: any) {
                warnOutput(`\n  ${AYU.orange}⚠  Failed to read pre-loader: ${err.message}\x1b[0m\n`);
            }
        }
        
        const scanResult = await scanFromConfig(
          { ...config, strict: false },
          cwd,
          undefined,
          undefined,
          config.severityOverrides,
          { collectSharedIdentifierFindings: true },
        );
        const graph = await buildModuleGraph(config, cwd, scanResult);
        
        // Load domain IDs from their registries
        for (const domain of graph.domains) {
          try {
            const domainRegistry = await loadDomainRegistry(domain.dirPath);
            if (domainRegistry) {
              domain.id = domainRegistry.domain.id;
            }
          } catch (err: any) {
            logger.warn(`Failed to load domain registry for "${domain.name}": ${err.message}`);
          }
        }
        
        let nitsResult: any = null;

        // NITS Reconciliation (Identity Tracking)
        if (config.nits.enabled) {
          try {
            // Read-only shadow file scan — same migration-safe approach as createApp.
            const shadowFileMap = scanShadowFiles(graph.modules.map(n => ({ name: n.name, dirPath: n.dirPath })));

            const discovered: DiscoveredModule[] = [];
            for (const node of graph.modules) {
              const { hash, identifiers } = await computeModuleHash(node.dirPath);
              discovered.push({
                name: node.name,
                dirPath: node.dirPath,
                domain: node.domain,
                identifiers,
                hash,
                shadowFile: shadowFileMap.get(node.dirPath),
              });
            }

            const oldRegistry = await loadNitsRegistry(cwd) || initNitsRegistry(inferProjectName(cwd));

            let modulesRoots: string[] = [];
            if (config.origin) {
              modulesRoots = [path.resolve(cwd, config.origin).replace(/\\/g, '/')];
            } else if (config.modules) {
              const rawGlobs = Array.isArray(config.modules) ? config.modules : 
                (typeof config.modules === 'string' && config.modules.startsWith('{') && config.modules.endsWith('}')) 
                  ? config.modules.slice(1, -1).split(',') 
                  : [config.modules];
                  
              modulesRoots = rawGlobs.map(g => path.resolve(cwd, g.split('*')[0]).replace(/\\/g, '/'));
            }
            
            const persist = !!options.write;
            if (persist) {
              for (const [id, mod] of Object.entries(oldRegistry.modules)) {
                const absPath = path.resolve(cwd, mod.path).replace(/\\/g, '/');
                const isWithinRoots = modulesRoots.some(root => absPath.startsWith(root));
                if (!isWithinRoots) {
                  logger.warn(`[NITS] Purging artifact from registry: ${mod.path}`);
                  delete oldRegistry.modules[id];
                }
              }
            }

            const result = reconcile(discovered, oldRegistry, cwd, {
              similarityThreshold: config.nits.similarityThreshold,
              stalePurgeCycles: config.resolvedRules.stalePurgeCycles,
              persist,
            });
            nitsResult = result;
            if (persist) {
              const updatedRegistry = buildUpdatedNitsRegistry(result, oldRegistry.project);
              await saveNitsRegistry(updatedRegistry, cwd);
            }
            
            const idMap = buildNitsIdMap(result, cwd);

            // Build a lookup from dirPath -> full reconciliation record
            // to populate resolvedBy on the graph nodes.
            const allRecords: NitsModuleRecord[] = [
              ...result.confirmed,
              ...result.moved.map(m => m.record),
              ...result.candidates.map(m => m.record),
              ...result.newModules,
            ];
            const recordByAbsPath = new Map<string, NitsModuleRecord>();
            for (const rec of allRecords) {
              const absPath = path.isAbsolute(rec.path)
                ? rec.path
                : path.resolve(cwd, rec.path);
              recordByAbsPath.set(absPath, rec);
            }

            // Map IDs and resolvedBy back to the graph nodes for reporting
            for (const node of graph.modules) {
              const absPath = path.resolve(node.dirPath);
              node.id = idMap.get(absPath);
              node.resolvedBy = recordByAbsPath.get(absPath)?.resolvedBy;
            }


          } catch (err: any) {
            logger.warn(`NITS reconciliation failed: ${err.message}. Analysis will continue...`);
          }
        }

        let nodes = graph.modules;

        if (options.module) {
          graph.modules = graph.modules.filter(n => n.name === options.module);
          nodes = graph.modules;
          if (nodes.length === 0) {
            throw new Error(pc.red(`✗ Error: Module "${options.module}" does not exist.`));
          }
        }

        // Build registry for shared checking
        const registry = createRegistry();
        registryContext.run(registry, () => {
          registerEntitiesFromScan(registry, scanResult);
        });

        let systemViolations = detectViolations(graph, cwd, config.aliases);
        for (const finding of scanResult.sharedIdentifierFindings ?? []) {
          systemViolations.push({
            type: ViolationType.SHARED_CONTAINS_IDENTIFIER,
            severity: getCheckSeverity(ViolationType.SHARED_CONTAINS_IDENTIFIER),
            module: finding.scope,
            message: `${finding.scope} cannot contain Kerith identifier ${finding.type}("${finding.name}").`,
            suggestion: `Remove ${finding.type}() from the shared directory or move the file outside shared.`,
            location: {
              file: path.relative(cwd, finding.file).replace(/\\/g, '/'),
              line: finding.line ?? 1,
              column: finding.column,
            },
          });
        }

        const globalSharedDirHint = config.origin
          ? path.resolve(cwd, config.origin, 'shared')
          : config.modules
            ? path.resolve(cwd, path.dirname(config.modules.split('*')[0].replace(/\/$/, '')) || '.', 'shared')
            : undefined;

        // Add shared access violations (system level)
        const sharedViolations = await checkSharedAccess(
          graph,
          registry,
          cwd,
          config.aliases,
          globalSharedDirHint,
        );
        systemViolations = [...systemViolations, ...sharedViolations];

        // Add alias-channel violations (Fase 3 / 7.1). When `resolveAliases`
        // is disabled the scan and its rules do not apply at all.
        if (config.resolveAliases !== false) {
          const originPath = config.origin
            ? path.resolve(cwd, config.origin)
            : path.resolve(cwd, 'src');

          let aliasScan: AliasScanResult | undefined;
          try {
            aliasScan = await scanAliasDeclarations({ originPath });
          } catch (err: unknown) {
            systemViolations.push(aliasScanErrorToViolation(err));
          }

          if (aliasScan) {
            const aliasViolations = detectAliasViolations({
              aliasScan,
              graph,
              cwd,
            });
            systemViolations = [...systemViolations, ...aliasViolations];
          }
        }

        // Run all quality rules via the unified engine
        const qualityWarnings = runQualityRules(graph, config.resolvedRules);

        // Build coupling maps for reporter (fan-in/fan-out display)
        const fanInMap = new Map<string, string[]>();
        const fanOutMap = new Map<string, number>();
        for (const node of graph.modules) {
          const nodeKey = buildModuleKey(node.name, node.domain);
          if (!fanInMap.has(nodeKey)) fanInMap.set(nodeKey, []);
          fanOutMap.set(nodeKey, node.declaredImports.length);
          for (const imp of node.declaredImports) {
            const impKey = buildModuleKey(imp, node.domain);
            if (!fanInMap.has(impKey)) fanInMap.set(impKey, []);
            fanInMap.get(impKey)!.push(nodeKey);
          }
        }

        // Build sharedInfo: alias → module names that declare it in shared[]
        const sharedInfo: Record<string, string[]> = {};
        for (const entry of registry.getAllShared()) {
          sharedInfo[entry.alias] = [];
        }
        for (const mod of graph.modules) {
          const rawMod = registry.getRawModule(mod.name, mod.domain);
          for (const sharedAlias of rawMod?.shared ?? []) {
            if (sharedInfo[sharedAlias] !== undefined) {
              sharedInfo[sharedAlias].push(mod.name);
            }
          }
        }

        if (options.circular === false) { 
          // Remove circular from quality warnings if --no-circular passed
          const filtered = qualityWarnings.filter(v => v.type !== ViolationType.CIRCULAR_DEPENDENCY);
          if (filtered.length !== qualityWarnings.length) {
            qualityWarnings.length = 0;
            qualityWarnings.push(...filtered);
          }
        }

        const applyCheckSeverities = (violations: typeof systemViolations): typeof systemViolations =>
          violations.filter((violation) => {
            const code = VIOLATION_TO_SEVERITY_CODE[violation.type];
            const severity = getSeverity(
              code,
              maxWarnings === 0 ? 'checkStrict' : 'check',
              config.severityOverrides,
            );
            if (severity === 'off') return false;
            violation.severity = severity;
            return true;
          });
        systemViolations = applyCheckSeverities(systemViolations);
        const resolvedQualityWarnings = applyCheckSeverities(qualityWarnings);

        const { blocked: hasBlockingViolations } = summarize(
          [...systemViolations, ...resolvedQualityWarnings],
          maxWarnings === 0,
          maxWarnings,
        );

        if (options.format === 'json') {
          const couplingJson: Record<string, { fanOut: number; fanIn: number }> = {};
          for (const node of graph.modules) {
            const nodeKey = buildModuleKey(node.name, node.domain);
            couplingJson[nodeKey] = {
              fanOut: fanOutMap.get(nodeKey) ?? 0,
              fanIn:  (fanInMap.get(nodeKey) ?? []).length,
            };
          }
          console.log(JSON.stringify({ 
            domains: graph.domains, 
            modules: nodes, 
            violations: systemViolations,
            qualityWarnings: resolvedQualityWarnings,
            rules: config.resolvedRules,
            severityOverrides: config.severityOverrides,
            coupling: couplingJson
          }, null, 2));
          if (hasBlockingViolations) {
            throw new Error('Structural integrity violations found (JSON format)');
          }
          return;
        }

        const reportData: CheckReportData = {
          version:     resolveCorePkgVersion() ?? 'unknown',
          projectName: inferProjectName(cwd),
          domains:     graph.domains,
          modules:     nodes,
          submodules:  graph.submodules || [],
          violations:  systemViolations,
          qualityWarnings: resolvedQualityWarnings,
          resolvedRules: config.resolvedRules,
          nitsResult,
          sharedInfo,
          coupling: { fanInMap, fanOutMap },
          options: {
            verbose:      options.verbose ?? false,
            strict:       maxWarnings === 0,
            moduleFilter: options.module,
            levelFilter:  options.level,
          },
        };

        printCheckReport(reportData);

        if (hasBlockingViolations) {
          throw new Error('Structural integrity violations found.');
        }
    });

  return check;
}
