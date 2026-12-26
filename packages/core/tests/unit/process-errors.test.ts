import { describe, it, expect, vi, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerShutdown } from '../../src/core/shutdown.js';
import type { Logger } from '../../src/types/index.js';

const require = createRequire(import.meta.url);
const tsxLoaderUrl = pathToFileURL(require.resolve('tsx')).href;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const coreEntryUrl = pathToFileURL(path.resolve(__dirname, '../../src/internal/index.ts')).href;
const corePublicUrl = pathToFileURL(path.resolve(__dirname, '../../src/index.ts')).href;
const shutdownUrl = pathToFileURL(path.resolve(__dirname, '../../src/core/shutdown.ts')).href;
const errorsUrl = pathToFileURL(path.resolve(__dirname, '../../src/core/errors.ts')).href;

function runChildScript(scriptContent: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-proc-err-'));
  const scriptPath = path.join(tmpDir, 'child.mts');
  fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
  fs.writeFileSync(scriptPath, scriptContent);

  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--import', tsxLoaderUrl, scriptPath],
      {
        cwd: tmpDir,
        env: { ...process.env, KERITH_LOG_FORMAT: 'pretty', NO_COLOR: '1' },
      },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      resolve({ code, stdout, stderr });
    });
  });
}

describe('Block F: Process errors (L-5)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('F1: handleProcessErrors defaults to false in loadConfig and does not attach process error listeners', async () => {
    const { loadConfig } = await import('../../src/core/config.js');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-f1-cfg-'));
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
    fs.writeFileSync(path.join(tmpDir, 'kerith.config.js'), `export default {};\n`);
    vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);

    try {
      const cfg = await loadConfig();
      expect((cfg as any).handleProcessErrors).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const beforeUncaught = process.listenerCount('uncaughtException');
    const beforeRejection = process.listenerCount('unhandledRejection');

    const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
    const hook = registerShutdown({ logger: mockLogger });

    try {
      expect(process.listenerCount('uncaughtException')).toBe(beforeUncaught);
      expect(process.listenerCount('unhandledRejection')).toBe(beforeRejection);
    } finally {
      hook.unregister();
    }
  });

  it('F2: installs uncaughtException and unhandledRejection without replacing existing listeners, and removes them on unregister', () => {
    const appListener = vi.fn();
    process.on('uncaughtException', appListener);

    const beforeUncaught = process.listenerCount('uncaughtException');
    const beforeRejection = process.listenerCount('unhandledRejection');

    const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
    const hook = (registerShutdown as any)({ logger: mockLogger, handleProcessErrors: true });

    try {
      expect(process.listenerCount('uncaughtException')).toBe(beforeUncaught + 1);
      expect(process.listenerCount('unhandledRejection')).toBe(beforeRejection + 1);
      expect(process.listeners('uncaughtException')).toContain(appListener);
    } finally {
      hook.unregister();
      expect(process.listenerCount('uncaughtException')).toBe(beforeUncaught);
      expect(process.listenerCount('unhandledRejection')).toBe(beforeRejection);
      process.removeListener('uncaughtException', appListener);
    }
  });

  it('F3/F4/F5: child process handles uncaughtException from app code, logs under [app], runs shutdown, and exits with 1', async () => {
    const result = await runChildScript(`
      import { createLogger } from ${JSON.stringify(corePublicUrl)};
      import { defaultLogHandler } from ${JSON.stringify(coreEntryUrl)};
      import { registerShutdown } from ${JSON.stringify(shutdownUrl)};

      const logger = createLogger(defaultLogHandler, 'info', 'boot');
      registerShutdown({
        logger,
        handleProcessErrors: true,
        timeoutMs: 2000,
        onShutdown: async () => {
          console.log('ON_SHUTDOWN_RAN');
        },
      });

      setTimeout(() => {
        throw new Error('app boom');
      }, 20);
    `);

    const output = result.stdout + result.stderr;
    expect(result.code).toBe(1);
    expect(output).toContain('ON_SHUTDOWN_RAN');
    expect(output).toContain('[app]');
    expect(output).toContain('app boom');
  });

  it('F3/F4/F5: child process handles unhandledRejection of KerithError, logs under [system], runs shutdown, and exits with 1', async () => {
    const result = await runChildScript(`
      import { createLogger } from ${JSON.stringify(corePublicUrl)};
      import { defaultLogHandler } from ${JSON.stringify(coreEntryUrl)};
      import { registerShutdown } from ${JSON.stringify(shutdownUrl)};
      import { KerithError } from ${JSON.stringify(errorsUrl)};

      const logger = createLogger(defaultLogHandler, 'info', 'boot');
      registerShutdown({
        logger,
        handleProcessErrors: true,
        timeoutMs: 2000,
        onShutdown: async () => {
          console.log('ON_SHUTDOWN_SYSTEM_RAN');
        },
      });

      setTimeout(() => {
        Promise.reject(new KerithError('MODULE_NOT_FOUND', 'system rejection boom'));
      }, 20);
    `);

    const output = result.stdout + result.stderr;
    expect(result.code).toBe(1);
    expect(output).toContain('ON_SHUTDOWN_SYSTEM_RAN');
    expect(output).toContain('[system]');
    expect(output).toContain('system rejection boom');
  });
});
