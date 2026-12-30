import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getAliasRuntime,
  _resetAliasRuntime,
  ALIAS_RUNTIME_KEY,
  normalizeCanonicalFileUrl,
} from '../../src/aliases/runtime.js';
import { KerithError } from '../../src/core/errors.js';
import * as pinoModule from '../../src/core/pino-instance.js';

describe('AliasRuntime (core/src/aliases/runtime.ts)', () => {
  beforeEach(() => {
    getAliasRuntime()._reset();
  });

  // ─── Singleton ────────────────────────────────────────────────────────────

  it('maintains a singleton on globalThis[ALIAS_RUNTIME_KEY]', () => {
    const runtime1 = getAliasRuntime();
    const runtime2 = (globalThis as any)[ALIAS_RUNTIME_KEY];
    expect(runtime1).toBe(runtime2);
  });

  // ─── normalizeCanonicalFileUrl ────────────────────────────────────────────

  it('normalizes file URLs canonically', () => {
    const normal = normalizeCanonicalFileUrl('/some/path/db.ts');
    expect(normal).toBe(pathToFileURL(path.resolve('/some/path/db.ts')).href);

    const withQuery = normalizeCanonicalFileUrl('file:///some/path/db.ts?hash=123#frag');
    expect(withQuery).toBe('file:///some/path/db.ts');
  });

  // ─── declare — happy path ─────────────────────────────────────────────────

  it('declares alias and adds to table', () => {
    const runtime = getAliasRuntime();
    runtime.declare({
      prefix: 'client',
      name: 'db',
      filePath: '/infrastructure/db.client.ts',
      factory: () => ({ pool: 1 }),
      options: { required: true },
    });

    expect(runtime.table.has('client/db')).toBe(true);
    expect(runtime.declarations.has('client/db')).toBe(true);

    const decl = runtime.declarations.get('client/db');
    expect(decl?.prefix).toBe('client');
    expect(decl?.name).toBe('db');
    expect(decl?.key).toBe('client/db');
    expect(decl?.options.required).toBe(true);
  });

  it('applies defaults when options are omitted', () => {
    const runtime = getAliasRuntime();
    runtime.declare({
      prefix: 'client',
      name: 'db',
      filePath: '/infra.ts',
      factory: () => ({}),
    });
    const decl = runtime.declarations.get('client/db');
    expect(decl?.options.lazy).toBe(false);
    expect(decl?.options.required).toBe(true);
    expect(decl?.options.timeout).toBe(30000);
  });

  // ─── declare — name / prefix validation ──────────────────────────────────

  it('throws on invalid identifier name or prefix', () => {
    const runtime = getAliasRuntime();
    expect(() =>
      runtime.declare({
        prefix: 'client',
        name: 'db/invalid',
        filePath: '/test.ts',
        factory: () => ({}),
        options: {},
      }),
    ).toThrow(KerithError);

    expect(() =>
      runtime.declare({
        prefix: 'bad prefix',
        name: 'db',
        filePath: '/test.ts',
        factory: () => ({}),
        options: {},
      }),
    ).toThrow(KerithError);
  });

  // ─── 6.1 — Option validation ──────────────────────────────────────────────

  describe('6.1 — Option validation', () => {
    it('accepts valid options without throwing', () => {
      const runtime = getAliasRuntime();
      expect(() =>
        runtime.declare({
          prefix: 'client',
          name: 'db',
          filePath: '/db.ts',
          factory: () => ({}),
          options: { lazy: false, required: true, timeout: 5000, dispose: () => {} },
        }),
      ).not.toThrow();
    });

    it('accepts timeout: 0 (no timeout)', () => {
      const runtime = getAliasRuntime();
      expect(() =>
        runtime.declare({
          prefix: 'client',
          name: 'noto',
          filePath: '/noto.ts',
          factory: () => ({}),
          options: { timeout: 0 },
        }),
      ).not.toThrow();
    });

    it('throws ALIAS_INVALID when timeout is negative', () => {
      const runtime = getAliasRuntime();
      expect(() =>
        runtime.declare({
          prefix: 'client',
          name: 'db',
          filePath: '/db.ts',
          factory: () => ({}),
          options: { timeout: -1 },
        }),
      ).toThrowError(/ALIAS_INVALID|must be a non-negative integer/);
    });

    it('throws ALIAS_INVALID when timeout is a float', () => {
      const runtime = getAliasRuntime();
      expect(() =>
        runtime.declare({
          prefix: 'client',
          name: 'db',
          filePath: '/db.ts',
          factory: () => ({}),
          options: { timeout: 1.5 },
        }),
      ).toThrowError(/ALIAS_INVALID|must be a non-negative integer/);
    });

    it('throws ALIAS_INVALID when timeout is a string', () => {
      const runtime = getAliasRuntime();
      expect(() =>
        runtime.declare({
          prefix: 'client',
          name: 'db',
          filePath: '/db.ts',
          factory: () => ({}),
          options: { timeout: '5000' as any },
        }),
      ).toThrowError(/ALIAS_INVALID|must be a non-negative integer/);
    });

    it('throws ALIAS_INVALID when lazy is not boolean', () => {
      const runtime = getAliasRuntime();
      expect(() =>
        runtime.declare({
          prefix: 'client',
          name: 'db',
          filePath: '/db.ts',
          factory: () => ({}),
          options: { lazy: 1 as any },
        }),
      ).toThrowError(/ALIAS_INVALID|must be a boolean/);
    });

    it('throws ALIAS_INVALID when required is not boolean', () => {
      const runtime = getAliasRuntime();
      expect(() =>
        runtime.declare({
          prefix: 'client',
          name: 'db',
          filePath: '/db.ts',
          factory: () => ({}),
          options: { required: 'yes' as any },
        }),
      ).toThrowError(/ALIAS_INVALID|must be a boolean/);
    });

    it('throws ALIAS_INVALID when dispose is not a function', () => {
      const runtime = getAliasRuntime();
      expect(() =>
        runtime.declare({
          prefix: 'client',
          name: 'db',
          filePath: '/db.ts',
          factory: () => ({}),
          options: { dispose: 'cleanup' as any },
        }),
      ).toThrowError(/ALIAS_INVALID|must be a function/);
    });
  });

  // ─── declare — duplicate detection ────────────────────────────────────────

  it('throws DUPLICATE_ALIAS_IDENTIFIER for duplicate declaration in same file', () => {
    const runtime = getAliasRuntime();
    runtime.declare({
      prefix: 'client',
      name: 'db',
      filePath: '/same/path.ts',
      factory: () => ({}),
      options: {},
    });

    expect(() =>
      runtime.declare({
        prefix: 'client',
        name: 'db',
        filePath: '/same/path.ts',
        factory: () => ({}),
        options: {},
      }),
    ).toThrowError(/duplicate Alias identifier "client\/db" inside the same file/);
  });

  it('throws DUPLICATE_EXTENSION_PROVIDER for duplicate declaration across different files', () => {
    const runtime = getAliasRuntime();
    runtime.declare({
      prefix: 'client',
      name: 'db',
      filePath: '/file-one.ts',
      factory: () => ({}),
      options: {},
    });

    expect(() =>
      runtime.declare({
        prefix: 'client',
        name: 'db',
        filePath: '/file-two.ts',
        factory: () => ({}),
        options: {},
      }),
    ).toThrowError(/duplicate Alias identifier "client\/db" across different files/);
  });

  // ─── get — memoization ────────────────────────────────────────────────────

  it('memoizes instance on get(key)', async () => {
    const runtime = getAliasRuntime();
    let callCount = 0;
    runtime.declare({
      prefix: 'client',
      name: 'db',
      filePath: '/infra.ts',
      factory: async () => {
        callCount++;
        return { count: callCount };
      },
      options: {},
    });

    const inst1 = await runtime.get('client/db');
    const inst2 = await runtime.get('client/db');

    expect(inst1).toBe(inst2);
    expect(callCount).toBe(1);
    expect((inst1 as any).count).toBe(1);
  });

  // ─── disposeAll ───────────────────────────────────────────────────────────

  it('executes dispose in LIFO order on disposeAll()', async () => {
    const runtime = getAliasRuntime();
    const disposed: string[] = [];

    runtime.declare({
      prefix: 'config',
      name: 'app',
      filePath: '/config.ts',
      factory: () => ({ name: 'AppConfig' }),
      options: {
        dispose: () => {
          disposed.push('config/app');
        },
      },
    });

    runtime.declare({
      prefix: 'client',
      name: 'db',
      filePath: '/db.ts',
      factory: () => ({ name: 'DbClient' }),
      options: {
        dispose: () => {
          disposed.push('client/db');
        },
      },
    });

    await runtime.get('config/app');
    await runtime.get('client/db');

    await runtime.disposeAll();

    expect(disposed).toEqual(['client/db', 'config/app']);
    expect(runtime.instances.size).toBe(0);
    expect(runtime.declarations.size).toBe(0);
  });

  it('disposeAll() does not call dispose for aliases that were not resolved', async () => {
    const runtime = getAliasRuntime();
    const disposed: string[] = [];

    // Resolved alias
    runtime.declare({
      prefix: 'client',
      name: 'resolved',
      filePath: '/resolved.ts',
      factory: () => ({ name: 'resolved' }),
      options: {
        dispose: () => {
          disposed.push('client/resolved');
        },
      },
    });

    // Lazy alias — never resolved
    runtime.declare({
      prefix: 'client',
      name: 'unresolved-lazy',
      filePath: '/lazy.ts',
      factory: () => ({ name: 'lazy' }),
      options: {
        lazy: true,
        dispose: () => {
          disposed.push('client/unresolved-lazy');
        },
      },
    });

    // Non-required alias that throws — never resolved
    runtime.declare({
      prefix: 'client',
      name: 'unresolved-failed',
      filePath: '/failed.ts',
      factory: () => {
        throw new Error('failed');
      },
      options: {
        required: false,
        dispose: () => {
          disposed.push('client/unresolved-failed');
        },
      },
    });

    await runtime.get('client/resolved');
    await runtime.get('client/unresolved-failed'); // returns undefined, does not resolve instance

    await runtime.disposeAll();

    expect(disposed).toEqual(['client/resolved']);
  });

  it('disposeAll() catches errors and continues disposing remaining aliases', async () => {
    const runtime = getAliasRuntime();
    const disposed: string[] = [];

    runtime.declare({
      prefix: 'client',
      name: 'first',
      filePath: '/first.ts',
      factory: () => ({ name: 'first' }),
      options: {
        dispose: () => {
          disposed.push('client/first');
        },
      },
    });

    runtime.declare({
      prefix: 'client',
      name: 'failing',
      filePath: '/failing.ts',
      factory: () => ({ name: 'failing' }),
      options: {
        dispose: () => {
          disposed.push('client/failing-attempted');
          throw new Error('Failed to close client');
        },
      },
    });

    runtime.declare({
      prefix: 'client',
      name: 'last',
      filePath: '/last.ts',
      factory: () => ({ name: 'last' }),
      options: {
        dispose: () => {
          disposed.push('client/last');
        },
      },
    });

    await runtime.get('client/first');
    await runtime.get('client/failing');
    await runtime.get('client/last');

    // Suppress Pino error during test
    const errSpy = vi.fn();
    const pinoSpy = vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({ error: errSpy, warn: vi.fn() } as any);

    await runtime.disposeAll();

    // LIFO order: last, then failing (throws but caught), then first
    expect(disposed).toEqual(['client/last', 'client/failing-attempted', 'client/first']);
    expect(errSpy).toHaveBeenCalledOnce();
    expect(errSpy.mock.calls[0][1]).toMatch(/Failed to close client/);
    pinoSpy.mockRestore();
  });

  it('disposeAll() enforces 5000ms timeout per alias and continues with next', async () => {
    vi.useFakeTimers();
    const runtime = getAliasRuntime();
    const disposed: string[] = [];

    runtime.declare({
      prefix: 'client',
      name: 'fast',
      filePath: '/fast.ts',
      factory: () => ({ name: 'fast' }),
      options: {
        dispose: () => {
          disposed.push('client/fast');
        },
      },
    });

    runtime.declare({
      prefix: 'client',
      name: 'slow',
      filePath: '/slow.ts',
      factory: () => ({ name: 'slow' }),
      options: {
        dispose: () => new Promise(() => {}), // never settles
      },
    });

    await runtime.get('client/fast');
    await runtime.get('client/slow');

    const errSpy = vi.fn();
    const pinoSpy = vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({ error: errSpy, warn: vi.fn() } as any);

    const disposePromise = runtime.disposeAll();

    // Advance 5000ms for the slow alias timeout
    await vi.advanceTimersByTimeAsync(5000);
    await disposePromise;

    // Fast was disposed after slow timed out (LIFO)
    expect(disposed).toEqual(['client/fast']);
    // Check call count and error message
    expect(errSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    const timeoutCall = errSpy.mock.calls.find((call) =>
      typeof call[1] === 'string' && call[1].includes('Dispose timed out after 5000ms')
    );
    expect(timeoutCall).toBeDefined();
    pinoSpy.mockRestore();

    errSpy.mockRestore();
    vi.useRealTimers();
  });

  it('records resolutionOrder by completion time, not declaration order', async () => {
    const runtime = getAliasRuntime();

    runtime.declare({
      prefix: 'client',
      name: 'slow',
      filePath: '/slow-order.ts',
      factory: async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { name: 'slow' };
      },
    });
    runtime.declare({
      prefix: 'client',
      name: 'fast',
      filePath: '/fast-order.ts',
      factory: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return { name: 'fast' };
      },
    });

    // Resolve in parallel: `fast` finishes first even though `slow` was declared first.
    await Promise.all([runtime.get('client/slow'), runtime.get('client/fast')]);

    expect(runtime.resolutionOrder).toEqual(['client/fast', 'client/slow']);
  });

  it('disposeAll() falls back to console.error when the injected logger has no error()', async () => {
    const runtime = getAliasRuntime();
    const disposed: string[] = [];

    // Partial logger: implements warn() but not error().
    runtime.setLogger({ warn: vi.fn() });

    runtime.declare({
      prefix: 'client',
      name: 'after',
      filePath: '/after.ts',
      factory: () => ({ name: 'after' }),
      options: {
        dispose: () => {
          disposed.push('client/after');
        },
      },
    });
    runtime.declare({
      prefix: 'client',
      name: 'throwing',
      filePath: '/throwing.ts',
      factory: () => ({ name: 'throwing' }),
      options: {
        dispose: () => {
          disposed.push('client/throwing-attempted');
          throw new Error('dispose exploded');
        },
      },
    });

    // Resolution order: after, throwing → LIFO disposes throwing first.
    await runtime.get('client/after');
    await runtime.get('client/throwing');

    const errSpy = vi.fn();
    const pinoSpy = vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({ error: errSpy, warn: vi.fn() } as any);

    await expect(runtime.disposeAll()).resolves.toBeUndefined();

    // The failing dispose is logged via defaultLogHandler and does not abort the next one.
    expect(disposed).toEqual(['client/throwing-attempted', 'client/after']);
    expect(errSpy).toHaveBeenCalledOnce();
    expect(errSpy.mock.calls[0][1]).toMatch(/dispose exploded/);

    pinoSpy.mockRestore();
  });

  it('_resetAliasRuntime() clears the runtime singleton', () => {
    const runtime = getAliasRuntime();
    runtime.declare({
      prefix: 'client',
      name: 'db',
      filePath: '/db.ts',
      factory: () => ({}),
    });

    expect(runtime.declarations.size).toBe(1);
    _resetAliasRuntime();
    expect(runtime.declarations.size).toBe(0);
    expect(runtime.table.size).toBe(0);
    expect(runtime.instances.size).toBe(0);
  });

  // ─── ALIAS_NOT_FOUND ──────────────────────────────────────────────────────

  it('throws ALIAS_NOT_FOUND with suggestion when key not in table', async () => {
    const runtime = getAliasRuntime();
    runtime.registerTableEntry('client/db', '/path/to/db.ts');

    await expect(runtime.get('client/database')).rejects.toThrowError(
      /Alias "@client\/database" not found in static alias table\. Did you mean: @client\/db\?/,
    );
  });

  // ─── 6.2 — ALIAS_FACTORY_FAILED ──────────────────────────────────────────

  describe('6.2 — ALIAS_FACTORY_FAILED', () => {
    it('wraps a synchronous factory throw in ALIAS_FACTORY_FAILED with cause', async () => {
      const runtime = getAliasRuntime();
      const originalError = new Error('Connection refused');
      runtime.declare({
        prefix: 'client',
        name: 'redis',
        filePath: '/redis.ts',
        factory: () => {
          throw originalError;
        },
        options: {},
      });

      const err: any = await runtime.get('client/redis').catch((e) => e);
      expect(err).toBeInstanceOf(KerithError);
      expect(err.code).toBe('ALIAS_FACTORY_FAILED');
      expect(err.message).toMatch(/Factory for alias "@client\/redis" failed/);
      expect(err.cause).toBe(originalError);
    });

    it('wraps an async factory rejection in ALIAS_FACTORY_FAILED with cause', async () => {
      const runtime = getAliasRuntime();
      const originalError = new Error('async boom');
      runtime.declare({
        prefix: 'client',
        name: 'async-fail',
        filePath: '/async.ts',
        factory: async () => {
          throw originalError;
        },
        options: {},
      });

      const err: any = await runtime.get('client/async-fail').catch((e) => e);
      expect(err).toBeInstanceOf(KerithError);
      expect(err.code).toBe('ALIAS_FACTORY_FAILED');
      expect(err.cause).toBe(originalError);
    });

    it('does not double-wrap a KerithError thrown by the factory', async () => {
      const runtime = getAliasRuntime();
      const kerithErr = new KerithError('ALIAS_CONFLICT', 'conflict!');
      runtime.declare({
        prefix: 'client',
        name: 'kerith-fail',
        filePath: '/k.ts',
        factory: () => {
          throw kerithErr;
        },
        options: {},
      });

      const err: any = await runtime.get('client/kerith-fail').catch((e) => e);
      expect(err).toBe(kerithErr);
      expect(err.code).toBe('ALIAS_CONFLICT');
    });
  });

  // ─── 6.2 — Config null/undefined returns ALIAS_FACTORY_FAILED ────────────

  describe('6.2 — Config prefix null/undefined rejection', () => {
    it('throws ALIAS_FACTORY_FAILED when Config factory returns undefined', async () => {
      const runtime = getAliasRuntime();
      runtime.declare({
        prefix: 'config',
        name: 'app',
        filePath: '/config.ts',
        factory: () => undefined,
        options: {},
      });

      const err: any = await runtime.get('config/app').catch((e) => e);
      expect(err).toBeInstanceOf(KerithError);
      expect(err.code).toBe('ALIAS_FACTORY_FAILED');
      expect(err.message).toMatch(/Config.*returned/);
    });

    it('throws ALIAS_FACTORY_FAILED when Config factory returns null', async () => {
      const runtime = getAliasRuntime();
      runtime.declare({
        prefix: 'config',
        name: 'db',
        filePath: '/config-db.ts',
        factory: () => null,
        options: {},
      });

      const err: any = await runtime.get('config/db').catch((e) => e);
      expect(err).toBeInstanceOf(KerithError);
      expect(err.code).toBe('ALIAS_FACTORY_FAILED');
    });

    it('does NOT reject null/undefined for non-Config prefixes', async () => {
      const runtime = getAliasRuntime();
      runtime.declare({
        prefix: 'client',
        name: 'optional-null',
        filePath: '/client.ts',
        factory: () => null,
        options: {},
      });

      const result = await runtime.get('client/optional-null');
      expect(result).toBeNull();
    });
  });

  // ─── 6.2 — required: false ───────────────────────────────────────────────

  describe('6.2 — required: false', () => {
    it('returns undefined and warns when required: false and factory fails', async () => {
      const warnSpy = vi.fn();
      const pinoSpy = vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({ warn: warnSpy, error: vi.fn() } as any);
      const runtime = getAliasRuntime();
      runtime.declare({
        prefix: 'client',
        name: 'redis-optional',
        filePath: '/redis.ts',
        factory: () => {
          throw new Error('Connection refused');
        },
        options: { required: false },
      });

      const res = await runtime.get('client/redis-optional');
      expect(res).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledOnce();
      pinoSpy.mockRestore();
    });

    it('warns only once when called multiple times with required: false', async () => {
      const warnSpy = vi.fn();
      const pinoSpy = vi.spyOn(pinoModule, 'getPinoInstance').mockReturnValue({ warn: warnSpy, error: vi.fn() } as any);
      const runtime = getAliasRuntime();
      runtime.declare({
        prefix: 'client',
        name: 'optional-multi',
        filePath: '/opt.ts',
        factory: () => {
          throw new Error('fail');
        },
        options: { required: false },
      });

      await runtime.get('client/optional-multi');
      await runtime.get('client/optional-multi');
      await runtime.get('client/optional-multi');

      // instance is memoized after first call; warn should fire exactly once
      expect(warnSpy).toHaveBeenCalledOnce();
      pinoSpy.mockRestore();
    });

    it('uses the injected logger.warn instead of console.warn when available', async () => {
      const runtime = getAliasRuntime();
      const warn = vi.fn();
      runtime.setLogger({ warn });

      runtime.declare({
        prefix: 'client',
        name: 'logger-optional',
        filePath: '/logger-opt.ts',
        factory: () => {
          throw new Error('boom');
        },
        options: { required: false },
      });

      const res = await runtime.get('client/logger-optional');
      expect(res).toBeUndefined();
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0][0]).toMatch(/Non-required alias "@client\/logger-optional"/);
      expect(warn.mock.calls[0][1]).toEqual({ _module: 'alias' });
    });

    it('memoizes undefined so subsequent calls return same undefined without re-running factory', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const runtime = getAliasRuntime();
      let calls = 0;
      runtime.declare({
        prefix: 'client',
        name: 'optional-memo',
        filePath: '/opt.ts',
        factory: () => {
          calls++;
          throw new Error('fail');
        },
        options: { required: false },
      });

      const r1 = await runtime.get('client/optional-memo');
      const r2 = await runtime.get('client/optional-memo');
      expect(r1).toBeUndefined();
      expect(r2).toBeUndefined();
      expect(calls).toBe(1);
      vi.restoreAllMocks();
    });
  });

  // ─── 6.2 — ALIAS_FACTORY_TIMEOUT ─────────────────────────────────────────

  describe('6.2 — ALIAS_FACTORY_TIMEOUT', () => {
    it('throws ALIAS_FACTORY_TIMEOUT when factory hangs beyond timeout', async () => {
      vi.useFakeTimers();
      const runtime = getAliasRuntime();
      runtime.declare({
        prefix: 'client',
        name: 'slow',
        filePath: '/slow.ts',
        factory: () => new Promise(() => {}), // never resolves
        options: { timeout: 100 },
      });

      const p = runtime.get('client/slow');
      // Attach catch immediately to suppress unhandled-rejection before timers fire
      const pCaught: Promise<any> = p.catch((e) => e);
      await vi.advanceTimersByTimeAsync(200);

      const err: any = await pCaught;
      expect(err).toBeInstanceOf(KerithError);
      expect(err.code).toBe('ALIAS_FACTORY_TIMEOUT');
      expect(err.message).toMatch(/timed out after 100ms/);
      vi.useRealTimers();
    }, 10000);

    it('includes cycle hint in ALIAS_FACTORY_TIMEOUT when other keys are in-flight', async () => {
      vi.useFakeTimers();
      const runtime = getAliasRuntime();

      // Both factories hang — they'll both be in-flight when the timeout fires.
      runtime.declare({
        prefix: 'client',
        name: 'a',
        filePath: '/a.ts',
        factory: () => new Promise(() => {}), // never resolves
        options: { timeout: 100 },
      });
      runtime.declare({
        prefix: 'client',
        name: 'b',
        filePath: '/b.ts',
        factory: () => new Promise(() => {}), // never resolves
        options: { timeout: 100 },
      });

      // Attach catch handlers immediately to suppress unhandled rejections
      const paCaught: Promise<any> = runtime.get('client/a').catch((e) => e);
      const pbCaught: Promise<any> = runtime.get('client/b').catch((e) => e);

      await vi.advanceTimersByTimeAsync(200);

      const errA: any = await paCaught;
      expect(errA.code).toBe('ALIAS_FACTORY_TIMEOUT');
      expect(errA.message).toMatch(/Possible cycle between aliases/);

      const errB: any = await pbCaught;
      expect(errB.code).toBe('ALIAS_FACTORY_TIMEOUT');

      vi.useRealTimers();
    }, 10000);

    it('does NOT hint a cycle when the other key already settled', async () => {
      vi.useFakeTimers();
      const runtime = getAliasRuntime();

      // Resolves first and stays cached in the runtime.
      runtime.declare({
        prefix: 'client',
        name: 'fast',
        filePath: '/fast.ts',
        factory: () => ({ ok: true }),
        options: {},
      });
      runtime.declare({
        prefix: 'client',
        name: 'slow-settled',
        filePath: '/slow-settled.ts',
        factory: () => new Promise(() => {}),
        options: { timeout: 100 },
      });

      await runtime.get('client/fast');

      const pCaught: Promise<any> = runtime.get('client/slow-settled').catch((e) => e);
      await vi.advanceTimersByTimeAsync(200);

      const err: any = await pCaught;
      expect(err.code).toBe('ALIAS_FACTORY_TIMEOUT');
      expect(err.message).not.toMatch(/Possible cycle between aliases/);

      vi.useRealTimers();
    }, 10000);

    it('does NOT apply timeout when timeout: 0', async () => {
      // Use real timers — the factory resolves quickly (1 ms), no need for fake.
      const runtime = getAliasRuntime();
      runtime.declare({
        prefix: 'client',
        name: 'no-timeout',
        filePath: '/nt.ts',
        factory: () =>
          new Promise<string>((res) => {
            setTimeout(() => res('done'), 1);
          }),
        options: { timeout: 0 },
      });

      const result = await runtime.get('client/no-timeout');
      expect(result).toBe('done');
    }, 5000);
  });

  // ─── 6.2 — ALIAS_CIRCULAR ────────────────────────────────────────────────

  describe('6.2 — ALIAS_CIRCULAR (synchronous cycle guard)', () => {
    it('throws ALIAS_CIRCULAR when resolvingKeys already contains the key', async () => {
      const runtime = getAliasRuntime();

      runtime.declare({
        prefix: 'client',
        name: 'cyclic',
        filePath: '/cyclic.ts',
        factory: () => ({}),
        options: { timeout: 1000 },
      });

      // Directly test the cycle guard in resolveKey: when resolvingKeys has the key
      (runtime as any).resolvingKeys.add('client/cyclic');
      const err = await (runtime as any).resolveKey('client/cyclic').catch((e: unknown) => e);

      expect(err).toBeInstanceOf(KerithError);
      expect(err.code).toBe('ALIAS_CIRCULAR');
      expect(err.message).toMatch(/Circular dependency detected while resolving alias "@client\/cyclic"/);    });
  });
});
