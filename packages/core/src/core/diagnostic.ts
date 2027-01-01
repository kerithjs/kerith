import {
  SEVERITY_TABLE,
  getSeverity,
  type SeverityCode,
  type SeverityContext,
  type SeverityLevel,
  type SeverityTier,
} from './severity-table.js';

export interface DiagnosticRelated {
  message: string;
  file?: string;
  line?: number;
  column?: number;
}

/**
 * Unified diagnostic contract shared across bootstrap errors, `kerith check`,
 * build checks, and formatters (E4-2).
 */
export interface Diagnostic {
  code: SeverityCode;
  severity: SeverityLevel;
  tier: SeverityTier;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  specifier?: string;
  hint?: string;
  docsUrl?: string;
  related?: DiagnosticRelated[];
}

export const DIAGNOSTIC_DOCS_BASE_URL = 'https://kerithjs.dev/docs/rules-and-errors';

/** Builds the canonical documentation URL for a diagnostic code. */
export function buildDocsUrl(code: SeverityCode): string {
  return `${DIAGNOSTIC_DOCS_BASE_URL}#${code.toLowerCase()}`;
}

export interface CreateDiagnosticInput {
  code: SeverityCode;
  context?: SeverityContext;
  severity?: SeverityLevel;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  specifier?: string;
  hint?: string;
  related?: DiagnosticRelated[];
}

/**
 * Constructs a `Diagnostic` whose `tier` and default `severity` are always
 * derived from `SEVERITY_TABLE`.
 */
export function createDiagnostic(input: CreateDiagnosticInput): Diagnostic {
  const rule = SEVERITY_TABLE[input.code];
  const severity =
    input.severity ?? getSeverity(input.code, input.context ?? 'normal');
  return {
    code: input.code,
    severity,
    tier: rule.tier,
    message: input.message,
    ...(input.file !== undefined ? { file: input.file } : {}),
    ...(input.line !== undefined ? { line: input.line } : {}),
    ...(input.column !== undefined ? { column: input.column } : {}),
    ...(input.specifier !== undefined ? { specifier: input.specifier } : {}),
    ...(input.hint !== undefined ? { hint: input.hint } : {}),
    docsUrl: buildDocsUrl(input.code),
    ...(input.related && input.related.length > 0 ? { related: input.related } : {}),
  };
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

/**
 * Returns up to `maxResults` candidate strings within edit distance `maxDistance`
 * of `target`, sorted by closeness (used for "Did you mean?" hints across
 * modules, exports, config keys, and aliases).
 */
export function findSimilar(
  target: string,
  candidates: Iterable<string>,
  maxDistance = 2,
  maxResults = 3,
): string[] {
  const lower = target.toLowerCase();
  const scored: Array<{ candidate: string; distance: number }> = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (seen.has(candidate) || candidate === target) continue;
    seen.add(candidate);
    const distance = levenshtein(lower, candidate.toLowerCase());
    if (distance <= maxDistance) {
      scored.push({ candidate, distance });
    }
  }

  return scored
    .sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate))
    .slice(0, maxResults)
    .map((entry) => entry.candidate);
}

/** Formats a `" Did you mean: ...?"` suffix, or `""` when no close match exists. */
export function formatDidYouMean(
  target: string,
  candidates: Iterable<string>,
  maxDistance = 2,
  maxResults = 3,
): string {
  const matches = findSimilar(target, candidates, maxDistance, maxResults);
  if (matches.length === 0) return '';
  return ` Did you mean: ${matches.map((m) => `"${m}"`).join(', ')}?`;
}
