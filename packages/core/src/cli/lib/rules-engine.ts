import path from 'node:path';
import { findCircularDependencies } from '../../core/utils/cycle-detector.js';
import { buildModuleKey } from '../../core/registry.js';
import { detectDepthViolations } from './depth-checker.js';
import { detectSizeViolations } from './size-checker.js';
import { detectUnusedExports, detectEmptyModules, detectTooManyExports } from './export-checker.js';
import {
  detectCouplingWarnings,
  ViolationType,
  type Violation,
  type StandardViolation,
} from './violations.js';
import { getCheckSeverity } from '../../core/severity-table.js';
import type { ModuleGraph } from './graph-builder.js';
import type { ResolvedQualityRules } from '../../config/rules.types.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Safely runs a detector. If it throws, returns an empty array and emits a
 * warning so the rest of the engine continues unaffected.
 */
function safeRun(name: string, fn: () => Violation[]): Violation[] {
  try {
    return fn();
  } catch (err) {
    // Engine is pure — no external logger injected.
    // Emit to stderr so it doesn't pollute structured output.
    process.stderr.write(`[rules-engine] ${name} detector failed: ${err}\n`);
    return [];
  }
}

/**
 * Adapts ResolvedQualityRules to the coupling config shape that
 * detectCouplingWarnings currently expects (legacy API from Parte 4).
 * Returns only the warnings array — fanInMap/fanOutMap are reporter concerns.
 */
function runCouplingDetector(
  graph: ModuleGraph,
  rules: ResolvedQualityRules
): Violation[] {
  const fanOutThreshold = rules.fanOutThreshold ?? Number.MAX_SAFE_INTEGER;
  const fanInThreshold  = rules.fanInThreshold  ?? Number.MAX_SAFE_INTEGER;

  const { warnings } = detectCouplingWarnings(graph, {
    coupling: {
      fanOut: { threshold: fanOutThreshold === null ? Number.MAX_SAFE_INTEGER : fanOutThreshold },
      fanIn:  { threshold: fanInThreshold  === null ? Number.MAX_SAFE_INTEGER : fanInThreshold  },
    },
  });

  return warnings;
}

/**
 * Detects circular dependency cycles between modules and returns them as
 * Violation objects with severity 'warn'.
 *
 * Extracted from the inline logic in detectViolations() — the engine owns
 * this check independently so it can be skipped via rules.circularDependency.
 */
function runCircularDetector(graph: ModuleGraph): Violation[] {
  const dependencyMap = new Map<string, string[]>();
  const domainNames = new Set((graph.domains ?? []).map(d => d.name));
  const domainDepMap = new Map<string, Set<string>>();

  for (const node of graph.modules) {
    const key = buildModuleKey(node.name, node.domain);
    dependencyMap.set(
      key,
      (node.declaredImports ?? [])
        .filter(imp => !imp.startsWith('@'))
        .map(imp => buildModuleKey(imp, node.domain))
    );

    if (node.domain) {
      for (const imp of node.declaredImports ?? []) {
        if (!imp.startsWith('@')) continue;
        const targetDomain = imp.slice(1);
        if (targetDomain !== node.domain && domainNames.has(targetDomain)) {
          let set = domainDepMap.get(node.domain);
          if (!set) {
            set = new Set<string>();
            domainDepMap.set(node.domain, set);
          }
          set.add(targetDomain);
        }
      }
    }
  }

  const moduleViolations = findCircularDependencies(dependencyMap).map((cycle): StandardViolation => {
    const firstKey = cycle[0];
    const slashIdx = firstKey.indexOf('/');
    const domain = slashIdx !== -1 ? firstKey.slice(0, slashIdx) : undefined;
    const moduleName = slashIdx !== -1 ? firstKey.slice(slashIdx + 1) : firstKey;

    return {
      type: ViolationType.CIRCULAR_DEPENDENCY,
      severity: getCheckSeverity(ViolationType.CIRCULAR_DEPENDENCY),
      module: moduleName,
      domain,
      message: `Circular dependency detected: ${cycle.join(' -> ')}`,
      suggestion: 'Extract shared logic into a separate module to break the cycle.',
      cycle,
    };
  });

  const domainCyclesInput = new Map<string, string[]>();
  for (const [domain, targets] of domainDepMap.entries()) {
    domainCyclesInput.set(domain, [...targets]);
  }

  const domainViolations = findCircularDependencies(domainCyclesInput).map((cycle): StandardViolation => ({
    type: ViolationType.CIRCULAR_DEPENDENCY,
    severity: getCheckSeverity(ViolationType.CIRCULAR_DEPENDENCY),
    module: cycle[0],
    domain: cycle[0],
    message: `Circular dependency detected between domains: ${cycle.map(d => `@${d}`).join(' -> ')}`,
    suggestion: 'Break the cycle between domain facades by extracting shared contracts.',
    cycle,
  }));

  // SUB-056: Sibling SubModule cycles inside each parent module (via relative imports)
  const subModuleViolations: StandardViolation[] = [];
  const subsByParent = new Map<string, NonNullable<ModuleGraph['submodules']>>();
  for (const sub of graph.submodules ?? []) {
    const parentKey = buildModuleKey(sub.parentModule, sub.domain);
    const list = subsByParent.get(parentKey) ?? [];
    list.push(sub);
    subsByParent.set(parentKey, list);
  }

  for (const siblings of subsByParent.values()) {
    if (siblings.length < 2) continue;
    const subDepMap = new Map<string, string[]>();
    const siblingByName = new Map(siblings.map(s => [s.name, s]));

    for (const sub of siblings) {
      const targets = new Set<string>();
      for (const imp of sub.actualImports ?? []) {
        if (!imp.specifier.startsWith('./') && !imp.specifier.startsWith('../')) continue;
        const resolved = path.resolve(path.dirname(imp.file), imp.specifier).replace(/\\/g, '/');
        for (const candidate of siblings) {
          if (candidate.name === sub.name) continue;
          const candDir = path.resolve(candidate.dirPath).replace(/\\/g, '/');
          if (resolved === candDir || resolved.startsWith(`${candDir}/`)) {
            targets.add(candidate.name);
          }
        }
      }
      subDepMap.set(sub.name, [...targets]);
    }

    for (const cycle of findCircularDependencies(subDepMap)) {
      const first = siblingByName.get(cycle[0]);
      subModuleViolations.push({
        type: ViolationType.CIRCULAR_DEPENDENCY,
        severity: getCheckSeverity(ViolationType.CIRCULAR_DEPENDENCY),
        module: cycle[0],
        domain: first?.domain,
        message: `Circular dependency detected between sibling submodules of "${first?.parentModule ?? 'unknown'}": ${cycle.join(' -> ')}`,
        suggestion: 'Extract shared logic into the parent module or another internal file to break the cycle.',
        cycle,
      });
    }
  }

  return [...moduleViolations, ...domainViolations, ...subModuleViolations];
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Runs all configured quality rules against the module graph.
 *
 * - Pure: no side effects, no file writes, no external logging.
 * - Isolated: each detector runs inside safeRun() so a single failure
 *   does not abort the rest of the analysis.
 * - Extensible: new detectors are added here, not in the check command.
 */
export function runQualityRules(
  graph: ModuleGraph,
  rules: ResolvedQualityRules
): Violation[] {
  const results: Violation[] = [];

  // Depth
  results.push(...safeRun('depth', () => detectDepthViolations(graph.modules, rules)));

  // Size (files + submodules count)
  results.push(...safeRun('size', () => detectSizeViolations(graph.modules, graph.submodules, rules)));

  // Exports
  results.push(...safeRun('unusedExports',  () => detectUnusedExports(graph, rules)));
  results.push(...safeRun('tooManyExports', () => detectTooManyExports(graph, rules)));
  results.push(...safeRun('emptyModule',    () => detectEmptyModules(graph, rules)));

  // Coupling (fan-out / fan-in)
  results.push(...safeRun('coupling', () => runCouplingDetector(graph, rules)));

  // Circular dependencies — optional, controlled by rules.circularDependency
  if (rules.circularDependency) {
    results.push(...safeRun('circular', () => runCircularDetector(graph)));
  }

  return results;
}
