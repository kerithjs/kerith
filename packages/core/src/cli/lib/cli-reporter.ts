import { formatDiagnostic, supportsColor, type FormatDiagnosticOptions } from '../../core/diagnostic-formatter.js';
import type { Diagnostic } from '../../core/diagnostic.js';

export interface CliReporter {
  /** Writes machine-readable or primary output strictly to `stdout`. */
  stdout(line: string): void;
  /** Writes human-readable warnings, progress, or errors strictly to `stderr`. */
  stderr(line: string): void;
  /** Formats and writes a structured `Diagnostic` strictly to `stderr`. */
  diagnostic(diag: Diagnostic, options?: FormatDiagnosticOptions): void;
}

/**
 * Creates a CLI reporter that enforces strict `stdout` vs `stderr` separation
 * and respects `NO_COLOR`, `FORCE_COLOR`, and TTY detection.
 */
export function createCliReporter(streams?: {
  stdout?: { write(chunk: string): unknown; isTTY?: boolean };
  stderr?: { write(chunk: string): unknown; isTTY?: boolean };
}): CliReporter {
  const out = streams?.stdout ?? process.stdout;
  const err = streams?.stderr ?? process.stderr;

  return {
    stdout(line: string) {
      out.write(line.endsWith('\n') ? line : `${line}\n`);
    },
    stderr(line: string) {
      err.write(line.endsWith('\n') ? line : `${line}\n`);
    },
    diagnostic(diag: Diagnostic, options?: FormatDiagnosticOptions) {
      const color = options?.color ?? supportsColor(err);
      const formatted = formatDiagnostic(diag, { ...options, color });
      err.write(`${formatted}\n`);
    },
  };
}
