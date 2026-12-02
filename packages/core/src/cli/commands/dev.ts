import { Command } from 'commander';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { createLogger, defaultLogHandler } from '../../core/logger.js';
import { readShadowFile } from '../../nits/shadow-file.js';
import { loadConfig } from '../../core/config.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const CRASH_RESTART_DELAY_MS = 1000; // delay before auto-restart on unexpected crash
const MAX_RESTART_ATTEMPTS   = 5;    // abort watch mode after this many consecutive crashes

export function devCommand(): Command {
  const dev = new Command('dev');

  dev
    .description('Run the Kerith application in development mode with the pre-loader')
    .argument('<entrypoint>', 'The main entrypoint file (e.g. src/server.ts)')
    .option('--watch', 'Run in watch mode using chokidar (does not delegate to node --watch)', false)
    .option('--clear', 'Clear the terminal on start and restart', false)
    .option('--runtime <runtime>', 'Runtime to use (node or tsx)', 'node')
    .option('--force', 'Force cache invalidation before starting', false)
    .action(async (entrypoint, options) => {
        if (options.clear) {
            console.clear();
        }
        const logger = createLogger(defaultLogHandler, 'info', 'dev');
        const cwd = process.cwd();
        const config = await loadConfig();

        if (options.force) {
            try {
                const { CacheManager } = await import('../../cache/bootstrap-cache.js');
                CacheManager.invalidate();
                logger.info('Cache invalidado forzadamente (--force)', { _module: 'dev' });
            } catch (err: any) {
                logger.warn(`No se pudo invalidar el cache: ${err.message}`, { _module: 'dev' });
            }
        }

        try {
            const { runSyncPreload } = await import('./sync-preload.js');
            await runSyncPreload(logger, true);
            // Only sync tsconfig in TS projects — JS projects have no tsconfig.json
            if (fs.existsSync(path.join(cwd, 'tsconfig.json'))) {
                const { runSyncTsconfig } = await import('./sync-tsconfig.js');
                await runSyncTsconfig(logger, 'tsconfig.json', true);
            }
        } catch (err: any) {
            logger.debug(`Auto-setup failed: ${err.message}`, { _module: 'dev' });
        }

        const preloadPath = path.join(cwd, '.kerith', 'preload.js');
        const hasPreload = fs.existsSync(preloadPath);

        // ─── Build args ────────────────────────────────────────────────────
        // NOTE: --watch is intentionally NOT forwarded to Node/TSX.
        // Kerith manages the restart cycle via chokidar (see below).

        const args: string[] = [];

        if (hasPreload) {
            args.push('--import', './.kerith/preload.js');
        } else {
            logger.warn('Pre-loader not found and auto-generation failed.');
        }

        args.push(entrypoint);

        let runtimeBin = options.runtime;
        if (runtimeBin === 'tsx') {
            runtimeBin = 'node';
            args.unshift('--import', 'tsx');
        }

        const isWindows = process.platform === 'win32';
        const useShell  = isWindows && runtimeBin !== 'node';

        // true while the watcher is intentionally killing the child to restart.
        // Prevents the 'close' handler from treating a planned kill as a crash.
        let restarting = false;

        // Counts consecutive unexpected crashes in watch mode.
        // Resets to 0 on every watcher-triggered restart (file change).
        let restartCount = 0;

        // ─── Process factory ───────────────────────────────────────────────
        // Encapsulates spawn so it can be called on first start and on every
        // watcher-triggered restart. The returned ChildProcess is assigned to
        // `child` in the outer scope so signal handlers always reference the
        // latest instance.

        function startProcess(): ChildProcess {
            let proc: ChildProcess;

            if (useShell) {
                // Avoid DEP0190 and EINVAL on Windows when shell: true is
                // required. Pass a single command string.
                const commandStr = `${runtimeBin} ${args.map(a => `"${a}"`).join(' ')}`;
                proc = spawn(commandStr, { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], cwd, shell: true });
            } else {
                // By using node directly, IPC is fully supported and we don't leave orphans.
                proc = spawn(runtimeBin, args, { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], cwd, shell: false });
            }

            proc.on('close', (code) => {
                // ── Planned restart (watcher-triggered kill) ────────────────
                // `restarting` is set by onRestart before calling child.kill().
                // The new child will be spawned after the await in onRestart.
                if (options.watch && restarting) return;

                // ── Unexpected crash in watch mode ──────────────────────────
                // The child exited on its own (syntax error, runtime crash…).
                // Auto-restart with a delay to avoid tight crash loops.
                if (options.watch && code !== 0 && code !== null) {
                    restartCount++;

                    if (restartCount >= MAX_RESTART_ATTEMPTS) {
                        logger.error(
                            `Server crashed ${MAX_RESTART_ATTEMPTS} times in a row. ` +
                            `Fix the error and save a file to restart.`,
                            { _module: 'watcher' }
                        );
                        // Do NOT exit — leave the watcher alive so the user
                        // can fix the file and trigger a fresh restart.
                        return;
                    }

                    logger.warn(
                        `Server exited unexpectedly (code ${code}). ` +
                        `Restarting in ${CRASH_RESTART_DELAY_MS}ms… ` +
                        `(attempt ${restartCount}/${MAX_RESTART_ATTEMPTS})`,
                        { _module: 'watcher' }
                    );

                    setTimeout(() => {
                        child = startProcess();
                    }, CRASH_RESTART_DELAY_MS);

                    return;
                }

                // ── Clean exit in watch mode (code 0 / SIGTERM) ─────────────
                // Do not exit the parent; the watcher stays alive waiting for
                // the next file-change event.
                if (options.watch && (code === null || code === 0)) return;

                // ── Non-watch mode or unrecoverable exit ────────────────────
                process.exit(code ?? 0);
            });

            proc.on('error', (err) => {
                logger.error(`Failed to start runtime: ${err.message}`);
                process.exit(1);
            });

            return proc;
        }

        // ─── Start ─────────────────────────────────────────────────────────

        let child = startProcess();

        // ─── Watch mode ────────────────────────────────────────────────────
        // Only activated when the user explicitly passes --watch.
        // chokidar observes src/. Kerith manages the restart. Express is
        // completely unaware of the watcher's existence.

        if (options.watch) {
            const { createWatcher } = await import('../lib/watcher.js');

            let isRestartingInProgress = false;
            let pendingRestartPath: string | null = null;

            const executeRestart = async (changedPath: string) => {
                isRestartingInProgress = true;
                try {
                    if (fs.existsSync(path.join(cwd, 'tsconfig.json'))) {
                        try {
                            const { runSyncTypes } = await import('./sync-types.js');
                            await runSyncTypes(logger, cwd, true);
                        } catch (error) {
                            logger.error(
                                `Could not synchronize TypeScript alias declarations: ${error instanceof Error ? error.message : String(error)}`,
                                { _module: 'watcher' },
                            );
                        }
                    }

                    if (options.clear) {
                        console.clear();
                    }
                    // Reset the crash counter — a file change means the user
                    // is actively fixing the issue.
                    restartCount = 0;

                    // ─── Shadow file awareness ───────────────────────────────────────
                    // Determine if the changed path is (or is inside) a
                    // directory that has a .kerith identity file.
                    // This lets us log a better hint to the developer:
                    //   - Has .kerith → module was moved (identity preserved)
                    //   - No .kerith  → new module or untracked file change
                    // The actual reconciliation always runs in the child process
                    // on restart — this is informational only.
                    const changedStat = (() => {
                        try { return fs.statSync(changedPath); } catch { return null; }
                    })();
                    const candidateDir = changedStat?.isDirectory()
                        ? changedPath
                        : path.dirname(changedPath);
                    const shadowFile = readShadowFile(candidateDir);

                    if (shadowFile !== null) {
                        logger.info(
                            `Change detected in ${path.basename(changedPath)} — module identity preserved (${shadowFile.id}). Restarting...`,
                            { _module: 'watcher', moduleId: shadowFile.id, moduleName: shadowFile.name }
                        );
                    } else {
                        logger.info(
                            `Change detected in ${path.basename(changedPath)}. Restarting...`,
                            { _module: 'watcher' }
                        );
                    }

                    restarting = true;
                    // Gracefully shutdown via IPC
                    if (child.send) {
                        child.send('kerith:shutdown');
                    } else {
                        child.kill();
                    }
                    // Wait for the child to exit gracefully
                    await new Promise<void>(resolve => {
                        const timeout = setTimeout(() => {
                            child.kill();
                            resolve();
                        }, 5000);
                        child.once('close', () => {
                            clearTimeout(timeout);
                            resolve();
                        });
                    });
                    restarting = false;

                    child = startProcess();
                } finally {
                    isRestartingInProgress = false;
                    if (pendingRestartPath) {
                        const nextPath = pendingRestartPath;
                        pendingRestartPath = null;
                        executeRestart(nextPath);
                    }
                }
            };

            const watchPaths = [
                path.join(cwd, config.origin ?? 'src'),
                path.join(cwd, 'kerith.config.ts'),
                path.join(cwd, 'kerith.config.js'),
                path.join(cwd, 'kerith.config.mjs'),
                path.join(cwd, 'kerith.config.cjs'),
                path.join(cwd, 'kerith.config.cts'),
            ];

            const watcher = createWatcher({
                paths: watchPaths,
                logger,
                onRestart: async (changedPath) => {
                    if (isRestartingInProgress) {
                        // Queue the restart. We only keep the latest path.
                        pendingRestartPath = changedPath;
                        return;
                    }
                    await executeRestart(changedPath);
                }
            });

            // ─── Graceful shutdown (3.1 + 3.3) ────────────────────────────
            // Await watcher.close() before exiting to ensure chokidar's
            // internal FSWatcher is properly torn down (3.3).
            // Called on both SIGINT (Ctrl+C) and SIGTERM (kill / process
            // manager) to cover all exit paths (3.1).

            const shutdown = async () => {
                // 3.3 — watcher.close() returns Promise<void>; must be awaited.
                await watcher.close();
                if (child.send) {
                    child.send('kerith:shutdown');
                } else {
                    child.kill();
                }
                
                await new Promise<void>(resolve => {
                    const timeout = setTimeout(() => resolve(), 3000);
                    child.once('close', () => {
                        clearTimeout(timeout);
                        resolve();
                    });
                });
                process.exit(0);
            };

            // 3.1 — Register both signals so neither path leaves zombies.
            process.on('SIGINT',  shutdown);
            process.on('SIGTERM', shutdown);
        }
    });

  return dev;
}
