import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

describe('alias identifier type signatures', () => {
  let tmpDir: string;

  afterEach(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('accepts factories returning inferred values or promises and rejects non-factories', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-identifier-types-'));
    const clientPath = fileURLToPath(
      new URL('../src/infrastructure/client.js', import.meta.url),
    ).replace(/\\/g, '/');
    const consumerPath = path.join(tmpDir, 'consumer.mts');
    fs.writeFileSync(
      consumerPath,
      `import { Client } from ${JSON.stringify(clientPath)};
interface Pool { query(sql: string): Promise<void> }
declare const pool: Pool;
Client('sync', () => pool);
Client('async', async () => pool);
// @ts-expect-error factories must be callable
Client('invalid', 42);
`,
    );

    const program = ts.createProgram([consumerPath], {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
    });
    const errors = ts.getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));

    expect(errors).toEqual([]);
  });
});
