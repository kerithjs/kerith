import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const sourceRoot = path.resolve(import.meta.dirname, '../../src');

function exportedStatements(entrypoint: string): Array<{ statement: ts.Statement; source: ts.SourceFile }> {
  const filePath = path.join(sourceRoot, entrypoint);
  const text = fs.readFileSync(filePath, 'utf8');
  const source = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return source.statements
    .filter((statement) => {
      if (ts.isExportDeclaration(statement)) return true;
      return (
        ts.canHaveModifiers(statement) &&
        ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true
      );
    })
    .map((statement) => ({ statement, source }));
}

function leadingDocumentation(statement: ts.Statement, source: ts.SourceFile): string {
  return (ts.getLeadingCommentRanges(source.text, statement.getFullStart()) ?? [])
    .map((range) => source.text.slice(range.pos, range.end))
    .join('\n');
}

describe('public API release annotations', () => {
  it.each(['index.ts', 'extension/index.ts', 'cli/api.ts'])(
    'marks every %s export as @public or @unstable',
    (entrypoint) => {
      const statements = exportedStatements(entrypoint);
      expect(statements.length).toBeGreaterThan(0);

      for (const { statement, source } of statements) {
        const documentation = leadingDocumentation(statement, source);
        expect(
          documentation,
          `${entrypoint}:${source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1}`,
        ).toMatch(/@public|@unstable/);
      }
    },
  );
});
