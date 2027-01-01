import type { Diagnostic } from './diagnostic.js';
import { formatDiagnostic } from './diagnostic-formatter.js';
import { KerithError, type KerithErrorCode } from './errors.js';

/**
 * Accumulates multiple validation diagnostics so callers can report all
 * errors in a single pass instead of aborting on the first failure.
 */
export class DiagnosticCollector {
  private readonly items: Diagnostic[] = [];

  add(diagnostic: Diagnostic): this {
    this.items.push(diagnostic);
    return this;
  }

  addMany(diagnostics: Iterable<Diagnostic>): this {
    for (const d of diagnostics) {
      this.items.push(d);
    }
    return this;
  }

  all(): readonly Diagnostic[] {
    return this.items;
  }

  errors(): Diagnostic[] {
    return this.items.filter((d) => d.severity === 'error');
  }

  warnings(): Diagnostic[] {
    return this.items.filter((d) => d.severity === 'warn');
  }

  hasErrors(): boolean {
    return this.items.some((d) => d.severity === 'error');
  }

  /**
   * Throws a `KerithError` carrying the first error diagnostic and a formatted
   * summary of every collected error when one or more errors are present.
   */
  throwIfErrors(options?: { cwd?: string; color?: boolean; debug?: boolean }): void {
    const errs = this.errors();
    if (errs.length === 0) return;

    const first = errs[0];
    const summary = errs
      .map((d) => formatDiagnostic(d, { ...options, color: options?.color ?? false }))
      .join('\n\n');

    throw new KerithError(
      first.code as KerithErrorCode,
      errs.length === 1
        ? first.message
        : `Found ${errs.length} validation errors. ${first.message}`,
      summary,
      { diagnostic: first },
    );
  }
}
