import fs from 'node:fs';
import path from 'node:path';
import type { Diagnostic } from './diagnostic.js';

export interface FormatDiagnosticOptions {
  /** Project root used to turn absolute paths into clickable relative paths. */
  cwd?: string;
  /** Include ANSI color codes. Defaults to `supportsColor()`. */
  color?: boolean;
  /** Include a 2–3 line source code frame when the file is readable on disk. */
  codeFrame?: boolean;
  /** Show internal stack traces (e.g. `node_modules/`, `dist/`, `node:`). */
  debug?: boolean;
  /** Optional raw error stack to append when `debug` is enabled. */
  stack?: string;
}

/**
 * Determines whether ANSI colors should be emitted, honoring:
 * 1. `NO_COLOR` (disables color when present and non-empty)
 * 2. `FORCE_COLOR` (enables color unless `'0'`)
 * 3. `stream.isTTY` (defaults to `process.stdout`)
 */
export function supportsColor(
  stream: { isTTY?: boolean } = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') {
    return false;
  }
  if (env.FORCE_COLOR !== undefined) {
    return env.FORCE_COLOR !== '0';
  }
  return Boolean(stream?.isTTY);
}

/**
 * Formats a file location as a project-relative, clickable `path:line:column` string.
 */
export function formatDiagnosticLocation(
  file?: string,
  line?: number,
  column?: number,
  cwd: string = process.cwd(),
): string | undefined {
  if (!file) return undefined;
  const rel = path.isAbsolute(file)
    ? path.relative(cwd, file)
    : file;
  const posixRel = rel.replace(/\\/g, '/') || file.replace(/\\/g, '/');
  if (line === undefined) return posixRel;
  if (column === undefined) return `${posixRel}:${line}`;
  return `${posixRel}:${line}:${column}`;
}

/**
 * Renders a compact 2–3 line code frame around `line` (1-indexed).
 * Returns `undefined` when the file cannot be read or `line` is out of range.
 */
export function renderCodeFrame(
  file: string,
  line: number,
  column?: number,
  cwd: string = process.cwd(),
): string | undefined {
  if (line < 1) return undefined;
  const absPath = path.isAbsolute(file) ? file : path.resolve(cwd, file);
  let content: string;
  try {
    content = fs.readFileSync(absPath, 'utf8');
  } catch {
    return undefined;
  }

  const lines = content.split(/\r?\n/);
  if (line > lines.length) return undefined;

  const start = Math.max(1, line - 1);
  const end = Math.min(lines.length, line + 1);
  const gutterWidth = String(end).length;
  const out: string[] = [];

  for (let n = start; n <= end; n++) {
    const isTarget = n === line;
    const prefix = isTarget ? '>' : ' ';
    const num = String(n).padStart(gutterWidth, ' ');
    out.push(`${prefix} ${num} | ${lines[n - 1]}`);
    if (isTarget && column !== undefined && column >= 1) {
      out.push(`  ${' '.repeat(gutterWidth)} | ${' '.repeat(column - 1)}^`);
    }
  }

  return out.join('\n');
}

function filterStack(stack: string, debug: boolean): string {
  if (debug) return stack;
  return stack
    .split('\n')
    .filter((line, idx) => {
      if (idx === 0) return true;
      return !/(\bnode:|[/\\]node_modules[/\\]|[/\\]dist[/\\])/.test(line);
    })
    .join('\n');
}

/**
 * Shared diagnostic formatter used across bootstrap, `check`, `build`, and `dev`.
 */
export function formatDiagnostic(
  diag: Diagnostic,
  options: FormatDiagnosticOptions = {},
): string {
  const cwd = options.cwd ?? process.cwd();
  const useColor = options.color ?? supportsColor();
  const red = useColor ? '\x1b[31m' : '';
  const yellow = useColor ? '\x1b[33m' : '';
  const dim = useColor ? '\x1b[2m' : '';
  const reset = useColor ? '\x1b[0m' : '';

  const color = diag.severity === 'error' ? red : yellow;
  const badge = diag.severity === 'error' ? 'ERROR' : diag.severity === 'warn' ? 'WARN' : 'OFF';
  const lines: string[] = [];

  lines.push(`${color}${badge}${reset} [${diag.code}] ${diag.message}`);

  const loc = formatDiagnosticLocation(diag.file, diag.line, diag.column, cwd);
  if (loc) {
    lines.push(`  ${dim}at ${loc}${reset}`);
  }

  if (diag.specifier) {
    lines.push(`  ${dim}specifier: ${diag.specifier}${reset}`);
  }

  for (const related of diag.related ?? []) {
    const relatedLoc = formatDiagnosticLocation(
      related.file,
      related.line,
      related.column,
      cwd,
    );
    lines.push(
      `  ${dim}related: ${related.message}${relatedLoc ? ` (${relatedLoc})` : ''}${reset}`,
    );
  }

  if (options.codeFrame && diag.file && diag.line !== undefined) {
    const frame = renderCodeFrame(diag.file, diag.line, diag.column, cwd);
    if (frame) {
      lines.push(frame.split('\n').map((l) => `  ${l}`).join('\n'));
    }
  }

  if (diag.hint) {
    lines.push(`  ${dim}hint: ${diag.hint}${reset}`);
  }

  if (diag.docsUrl) {
    lines.push(`  ${dim}docs: ${diag.docsUrl}${reset}`);
  }

  if (options.stack && options.debug) {
    lines.push(filterStack(options.stack, true).split('\n').map((l) => `  ${dim}${l}${reset}`).join('\n'));
  }

  return lines.join('\n');
}
