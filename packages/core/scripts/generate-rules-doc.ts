import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEVERITY_TABLE, getSeverity, type SeverityCode } from '../src/core/severity-table.js';
import { RULE_METADATA, type RuleFamily } from '../src/core/rule-metadata.js';

const FAMILY_ORDER: RuleFamily[] = [
  'shared',
  'boundary',
  'declaration',
  'alias',
  'config',
  'lifecycle',
  'extension',
  'cli',
  'quality',
  'other',
];

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

export function renderRulesAndErrorsMarkdown(): string {
  const codes = Object.keys(SEVERITY_TABLE) as SeverityCode[];
  const lines: string[] = [
    '# Rules and Errors Reference',
    '',
    '> This reference is auto-generated from the Kerith severity table and rule metadata. Do not edit manually.',
    '',
    '## Severity scale',
    '',
    '- **`error`** — Blocking failure: aborts bootstrap or exits `kerith check` with code `1`.',
    '- **`warn`** — Non-blocking diagnostic: logged/reported; blocks `kerith check` when warnings exceed `--max-warnings` (default: unlimited). `--strict` is a deprecated alias for `--max-warnings 0`.',
    '- **`off`** — Disabled in that context. Never allowed for `tier: invariant` rules.',
    '',
    'Policy overrides are configured as `rules.<CODE>: "off" | "warn" | "error"` in `kerith.config`; invariant and operational codes ignore overrides.',
    '',
    '> **What `lint: off` means:** Either no ESLint rule exists for that code in `@kerith/eslint-plugin` yet, or the rule is not enabled in the recommended ESLint config.',
    '',
    '## Tiers',
    '',
    '- **`invariant`** — Structural or boundary guarantee that cannot be `off` or downgraded by config.',
    '- **`policy`** — Advisory, heuristic, or configurable rule (for example, `CIRCULAR_DEPENDENCY`, which defaults to `error`).',
    '- **`operational`** — Non-rule operational error (CLI, config, lifecycle, extensions, runtime failures).',
    '',
  ];

  const grouped = new Map<RuleFamily, SeverityCode[]>();
  for (const family of FAMILY_ORDER) {
    grouped.set(family, []);
  }
  for (const code of codes) {
    const family = RULE_METADATA[code].family;
    grouped.get(family)!.push(code);
  }

  for (const family of FAMILY_ORDER) {
    const familyCodes = grouped.get(family)!;
    if (familyCodes.length === 0) continue;
    familyCodes.sort((a, b) => a.localeCompare(b));

    lines.push(`## Family: \`${family}\``);
    lines.push('');
    lines.push('| Code | Tier | normal | strict | check | checkStrict | build | lint | Emitted in | Rule ID |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');

    for (const code of familyCodes) {
      const rule = SEVERITY_TABLE[code];
      const meta = RULE_METADATA[code];
      const emitted = meta.emittedIn === 'unknown' ? '—' : meta.emittedIn;
      const ruleId = meta.ruleId ? escapeCell(meta.ruleId) : '—';
      lines.push(
        `| \`${code}\` | \`${rule.tier}\` | \`${getSeverity(code, 'normal')}\` | \`${getSeverity(code, 'strict')}\` | \`${getSeverity(code, 'check')}\` | \`${getSeverity(code, 'checkStrict')}\` | \`${getSeverity(code, 'build')}\` | \`${getSeverity(code, 'lint')}\` | ${emitted} | ${ruleId} |`,
      );
    }

    lines.push('');

    const detailedCodes = familyCodes.filter((c) => RULE_METADATA[c].message !== undefined);
    for (const code of detailedCodes) {
      const meta = RULE_METADATA[code];
      lines.push(`### \`${code}\``);
      lines.push('');
      lines.push(`- **Emitted in:** ${meta.emittedIn}`);
      lines.push(`- **Rule ID:** ${meta.ruleId ?? 'none'}`);
      lines.push(`- **Message:** ${meta.message}`);
      if (meta.cause) lines.push(`- **Cause:** ${meta.cause}`);
      if (meta.fix) lines.push(`- **Fix:** ${meta.fix}`);
      if (meta.badExample) {
        lines.push('');
        lines.push('**Invalid:**');
        lines.push('');
        lines.push('```ts');
        lines.push(meta.badExample);
        lines.push('```');
      }
      if (meta.goodExample) {
        lines.push('');
        lines.push('**Valid:**');
        lines.push('');
        lines.push('```ts');
        lines.push(meta.goodExample);
        lines.push('```');
      }
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile)) {
  const repoRoot = path.resolve(path.dirname(currentFile), '../../..');
  const outPath = path.join(repoRoot, 'docs', 'rules-and-errors.md');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, renderRulesAndErrorsMarkdown(), 'utf8');
  console.log(`Generated ${path.relative(repoRoot, outPath)}`);
}
