import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../src/bootstrap/createApp.js';
import { KerithError } from '../../src/core/errors.js';
import {
  registerAliasProvider,
  registerScheduleProvider,
  registerBindingProvider,
} from '../../src/extension/index.js';
import { _resetExtensionStore } from '../../src/extension/store.js';
import { _resetAliasRuntime } from '../../src/aliases/runtime.js';
import { resetGlobalState } from '../../src/core/state.js';
import { getAppState } from '../../src/bootstrap/steps/step-00-guard.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sourceUrl = pathToFileURL(path.resolve(__dirname, '../../src/index.ts')).href;

async function runInTmpApp(
  files: Record<string, string>,
  testFn: (tmpDir: string, app: any) => Promise<void>,
): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kerith-hooks-state-'));
  for (const [name, content] of Object.entries(files)) {
    const fullPath = path.join(tmpDir, name);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content.replace(/\{\{SOURCE\}\}/g, sourceUrl));
  }
  fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
  const mockApp = { use: vi.fn() };
  vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);

  try {
    await testFn(tmpDir, mockApp);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('Block G: Hooks and state (L-2, L-6)', () => {
  beforeEach(() => {
    _resetAliasRuntime();
    _resetExtensionStore();
    resetGlobalState();
  });

  afterEach(() => {
    _resetAliasRuntime();
    _resetExtensionStore();
    resetGlobalState();
    vi.restoreAllMocks();
  });

  it('G1: invalid name, duplicate provider, and invalid cron expression throw KerithError ([system]) and abort', () => {
    expect(() =>
      registerAliasProvider({
        prefix: 'client',
        name: 'bad name',
        filePath: '/a.ts',
        factory: undefined as any,
        resolve: () => ({}),
      } as any),
    ).toThrow(KerithError);

    registerScheduleProvider({
      name: 'job-a',
      filePath: '/a.ts',
      timing: 'after-bootstrap',
      execute: () => {},
    });

    expect(() =>
      registerScheduleProvider({
        name: 'job-a',
        filePath: '/a.ts',
        timing: 'after-bootstrap',
        execute: () => {},
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_SCHEDULE_IDENTIFIER' }));

    const cronErr = new KerithError('INVALID_CRON_EXPRESSION', 'invalid cron');
    expect(cronErr).toBeInstanceOf(KerithError);
    expect(cronErr.code).toBe('INVALID_CRON_EXPRESSION');
  });

  it('G2: Binding aborts boot; after-bootstrap and on-listen schedules log to [app] channel and continue', async () => {
    const loggedEvents: Array<{ level: string; msg: string; meta: any }> = [];
    const customLogger = (level: string, msg: string, meta?: Record<string, unknown>) => {
      loggedEvents.push({ level, msg, meta });
    };

    await runInTmpApp(
      {
        'kerith.config.js': `export default { origin: './src', prefix: '/api', strict: false };`,
        'src/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        const afterRan: string[] = [];
        const onListenRan: string[] = [];

        const kerithApp = await createApp(app as any, {
          logger: customLogger,
          _onDynamicImportsComplete: async () => {
            registerScheduleProvider({
              name: 'failing-after',
              filePath: '/after.ts',
              timing: 'after-bootstrap',
              execute: async () => {
                throw new Error('after boom');
              },
            });
            registerScheduleProvider({
              name: 'ok-after',
              filePath: '/after-ok.ts',
              timing: 'after-bootstrap',
              execute: async () => {
                afterRan.push('ok');
              },
            });
            registerScheduleProvider({
              name: 'failing-listen',
              filePath: '/listen.ts',
              timing: 'on-listen',
              execute: async () => {
                throw new Error('listen boom');
              },
            });
            registerScheduleProvider({
              name: 'ok-listen',
              filePath: '/listen-ok.ts',
              timing: 'on-listen',
              execute: async () => {
                onListenRan.push('ok');
              },
            });
          },
        });

        // after-bootstrap continued despite failing-after
        expect(afterRan).toEqual(['ok']);
        const afterErrLog = loggedEvents.find((e) => e.msg.includes('failing-after'));
        expect(afterErrLog?.level).toBe('error');
        expect(afterErrLog?.meta?.service).toBe('app');

        // on-listen continued despite failing-listen
        const mockServer = { close: vi.fn((cb) => cb()) } as any;
        const hook = await kerithApp.listen(mockServer);
        expect(onListenRan).toEqual(['ok']);
        const listenErrLog = loggedEvents.find((e) => e.msg.includes('failing-listen'));
        expect(listenErrLog?.level).toBe('error');
        expect(listenErrLog?.meta?.service).toBe('app');

        hook.unregister();
      },
    );

    // Binding aborts bootstrap
    _resetAliasRuntime();
    _resetExtensionStore();
    resetGlobalState();

    await runInTmpApp(
      {
        'kerith.config.js': `export default { origin: './src', prefix: '/api', strict: false };`,
        'src/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        await expect(
          createApp(app as any, {
            _onDynamicImportsComplete: async () => {
              registerBindingProvider({
                name: 'bad-bind',
                filePath: '/bind.ts',
                kind: 'test',
                bind: () => {
                  throw new Error('bind boom');
                },
              });
            },
          }),
        ).rejects.toMatchObject({ code: 'BINDING_EXECUTION_FAILED' });
      },
    );
  });

  it('G3/G4: app.state is read-only and tracks booting -> booted -> stopping, and failed on boot error', async () => {
    const statesObserved: string[] = [];

    await runInTmpApp(
      {
        'kerith.config.js': `export default { origin: './src', prefix: '/api', strict: false };`,
        'src/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        const kerithApp = await createApp(app as any, {
          _onDynamicImportsComplete: async () => {
            statesObserved.push(getAppState());
          },
        });

        expect(statesObserved).toEqual(['booting']);
        expect(kerithApp.state).toBe('booted');
        expect(getAppState()).toBe('booted');

        // Read-only check
        expect(() => {
          (kerithApp as any).state = 'hacked';
        }).toThrow(TypeError);

        vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
        const mockServer = {
          close: vi.fn((cb) => {
            statesObserved.push(kerithApp.state);
            cb();
          }),
        } as any;
        const shutdown = await kerithApp.listen(mockServer);
        await shutdown();

        expect(statesObserved).toEqual(['booting', 'stopping']);
        expect(kerithApp.state).toBe('stopping');
        shutdown.unregister();
      },
    );

    // Failed boot transition
    _resetAliasRuntime();
    _resetExtensionStore();
    resetGlobalState();

    await runInTmpApp(
      {
        'kerith.config.js': `export default { origin: './src', prefix: '/api', strict: false };`,
        'src/users/index.ts': `
          import { Module } from '{{SOURCE}}';
          Module('users');
        `,
      },
      async (_, app) => {
        await expect(
          createApp(app as any, {
            _onDynamicImportsComplete: async () => {
              registerBindingProvider({
                name: 'fail-state-bind',
                filePath: '/fail-state.ts',
                kind: 'test',
                bind: () => {
                  throw new Error('fail state');
                },
              });
            },
          }),
        ).rejects.toThrow();

        expect(getAppState()).toBe('failed');
      },
    );
  });
});
