import type { Server } from 'node:http';
import type { Logger } from '../types/index.js';
import { KerithError } from './errors.js';
import { getRegisteredScheduleProviders } from '../extension/store.js';
import { getAliasRuntime } from '../aliases/runtime.js';
import { markStopping } from '../bootstrap/steps/step-00-guard.js';

// ─── Shutdown Manager ─────────────────────────────────────────────────────────
//
// Coordinates a single, ordered shutdown sequence:
//
//   1. Close the HTTP server (stop accepting new connections).
//   2. Run the `on-shutdown` extension schedules.
//   3. Run the user's `onShutdown()` hook (DB close, cleanup, etc.).
//   4. Dispose resolved alias instances in reverse resolution order (LIFO),
//      with a 5000 ms budget per alias. Errors are logged and never abort the
//      remaining disposals.
//   5. Exit with code 0.
//
// Both SIGINT (Ctrl+C) and SIGTERM (kill / process manager) are handled.
// A guard prevents double-execution if both signals fire simultaneously.

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

export interface ShutdownManagerOptions {
  /** HTTP server returned by `app.listen()`. If supplied, it is closed first. */
  server?: Server;
  /** Optional async cleanup hook provided by the user via `createApp({ onShutdown })`. */
  onShutdown?: () => void | Promise<void>;
  /** Logger instance — reuses the same one created during bootstrap. */
  logger: Logger;
  /** Global shutdown timeout in ms (server close + hooks + disposeAll). Defaults to 10000. */
  timeoutMs?: number;
  /** Opt-in: install `uncaughtException` and `unhandledRejection` handlers that trigger graceful shutdown and exit 1. */
  handleProcessErrors?: boolean;
}

function classifyErrorChannel(err: unknown): 'system' | 'app' {
  if (err instanceof KerithError) {
    return 'system';
  }
  if (err instanceof Error && typeof err.stack === 'string') {
    if (
      err.stack.includes('@kerith/core') ||
      err.stack.includes('packages/core/src') ||
      err.stack.includes('packages\\core\\src')
    ) {
      return 'system';
    }
  }
  return 'app';
}

/**
 * Registers SIGINT and SIGTERM handlers that perform a graceful shutdown:
 *  1. Closes the HTTP server (drops idle keep-alive connections immediately).
 *  2. Runs `on-shutdown` extension schedules.
 *  3. Runs the optional `onShutdown` hook.
 *  4. Disposes resolved alias instances (LIFO, 5s per alias).
 *  5. Calls `process.exit(0)` if clean, or `process.exit(1)` if any step fails or times out.
 *
 * A second SIGINT/SIGTERM during shutdown forces immediate exit with 130/143.
 *
 * @returns A `shutdown()` function you can call programmatically (e.g. in tests) which also contains an `.unregister()` method to remove the listeners.
 */
export function registerShutdown(options: ShutdownManagerOptions): import('../types/index.js').ShutdownHook {
  const {
    server,
    onShutdown,
    logger,
    timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
    handleProcessErrors = false,
  } = options;
  let isShuttingDown = false;
  let forceFailureExit = false;

  const shutdown = async (): Promise<void> => {
    // ─── Guard ────────────────────────────────────────────────────────────────
    // Prevent double-execution if SIGINT and SIGTERM fire at the same time.
    if (isShuttingDown) return;
    isShuttingDown = true;
    markStopping();

    logger.info('Graceful shutdown initiated...', { _module: 'shutdown' });

    let hasFailure = forceFailureExit;
    let timedOut = false;

    const runSequence = async (): Promise<void> => {
      // ─── Step 1: Close HTTP server ──────────────────────────────────────────
      if (server) {
        await new Promise<void>((resolve) => {
          server.close((err) => {
            if (err) {
              hasFailure = true;
              logger.warn(`Error closing HTTP server: ${err.message}`, { _module: 'shutdown' });
            } else {
              logger.debug('HTTP server closed.', { _module: 'shutdown' });
            }
            resolve();
          });
          // Drop idle keep-alive connections immediately so server.close() doesn't stall
          if (typeof server.closeIdleConnections === 'function') {
            server.closeIdleConnections();
          }
        });
      }

      // ─── Step 1.5: Extension API on-shutdown hooks ──────────────────────────
      const onShutdownSchedules = getRegisteredScheduleProviders().filter(s => s.timing === 'on-shutdown');
      for (const schedule of onShutdownSchedules) {
        try {
          await schedule.execute();
        } catch (err: unknown) {
          hasFailure = true;
          const message = err instanceof Error ? err.message : String(err);
          logger.error(`Extension schedule ${schedule.name} threw an error during shutdown: ${message}`, {
            _module: 'shutdown',
            service: err instanceof KerithError ? 'system' : 'app',
          });
        }
      }

      // ─── Step 2: User cleanup hook ──────────────────────────────────────────
      if (onShutdown) {
        try {
          await onShutdown();
          logger.debug('onShutdown hook completed.', { _module: 'shutdown' });
        } catch (err: unknown) {
          hasFailure = true;
          const message = err instanceof Error ? err.message : String(err);
          logger.error(`onShutdown hook threw an error: ${message}`, {
            _module: 'shutdown',
            service: err instanceof KerithError ? 'system' : 'app',
          });
        }
      }

      // ─── Step 3: Alias runtime disposal (LIFO order with 5s timeout) ────────
      try {
        await getAliasRuntime().disposeAll();
      } catch (err: unknown) {
        hasFailure = true;
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`Error during alias disposal: ${message}`, { _module: 'shutdown' });
      }
    };

    let timer: NodeJS.Timeout | undefined;
    try {
      if (timeoutMs > 0) {
        const timeoutPromise = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs);
        });
        const outcome = await Promise.race([
          runSequence().then(() => 'done' as const),
          timeoutPromise,
        ]);
        if (outcome === 'timeout') {
          timedOut = true;
          hasFailure = true;
          if (server && typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
          }
          logger.error(
            `Graceful shutdown timed out after ${timeoutMs}ms; forcing exit.`,
            { _module: 'shutdown' },
          );
        }
      } else {
        await runSequence();
      }
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }

    if (!timedOut && !hasFailure && !forceFailureExit) {
      logger.info('Process terminated cleanly.', { _module: 'shutdown' });
    }
    process.exit(hasFailure || forceFailureExit ? 1 : 0);
  };

  // ─── Signal & IPC registration ────────────────────────────────────────────
  const createSignalHandler = (signal: 'SIGINT' | 'SIGTERM') => () => {
    if (!isShuttingDown) {
      void shutdown();
      return;
    }
    const exitCode = signal === 'SIGINT' ? 130 : 143;
    logger.warn(
      `Received second ${signal} during shutdown; forcing immediate exit (${exitCode}).`,
      { _module: 'shutdown' },
    );
    if (server && typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    process.exit(exitCode);
  };

  const sigintHandler = createSignalHandler('SIGINT');
  const sigtermHandler = createSignalHandler('SIGTERM');

  process.on('SIGINT', sigintHandler);
  process.on('SIGTERM', sigtermHandler);

  const messageHandler = (msg: any) => {
    if (msg === 'kerith:shutdown') {
      void shutdown();
    }
  };

  // Windows-compatible IPC shutdown (used by kerith dev watcher)
  process.on('message', messageHandler);

  let uncaughtHandler: ((err: Error) => void) | undefined;
  let rejectionHandler: ((reason: unknown) => void) | undefined;

  if (handleProcessErrors) {
    const handleFatalError = (kind: 'uncaughtException' | 'unhandledRejection', err: unknown) => {
      const channel = classifyErrorChannel(err);
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Fatal ${kind}: ${message}`, {
        _module: 'process',
        service: channel,
        err: err instanceof Error ? err : new Error(message),
      });
      forceFailureExit = true;
      void shutdown();
    };

    uncaughtHandler = (err: Error) => handleFatalError('uncaughtException', err);
    rejectionHandler = (reason: unknown) => handleFatalError('unhandledRejection', reason);

    process.on('uncaughtException', uncaughtHandler);
    process.on('unhandledRejection', rejectionHandler);
  }

  const hook = shutdown as import('../types/index.js').ShutdownHook;
  hook.unregister = () => {
    process.removeListener('SIGINT', sigintHandler);
    process.removeListener('SIGTERM', sigtermHandler);
    process.removeListener('message', messageHandler);
    if (uncaughtHandler) {
      process.removeListener('uncaughtException', uncaughtHandler);
    }
    if (rejectionHandler) {
      process.removeListener('unhandledRejection', rejectionHandler);
    }
  };

  return hook;
}
