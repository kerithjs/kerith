import type { LogLevel, LogFormat, NitsConfig } from '../types/index.js';
import type { QualityRulesConfig } from './rules.types.js';
import type { SeverityOverrides } from '../core/severity-table.js';

export interface AliasMap {
  [alias: string]: string;
}



export interface KerithConfig {
  /** @deprecated Replaced by \`origin\` in v2.0.0. Glob pointing to module folders. Default: 'src/modules/*'. */
  modules?: string;
  /** Root directory to scan for domains/modules (v2.0.0+). Default: 'src'. */
  origin?: string;
  /** Global route prefix. Example: '/api/v1'. Default: ''. */
  prefix?: string;
  /** Opt-in runtime profile that upgrades policy checks to strict severities. */
  profile?: 'ai';
  /**
   * @deprecated Use `profile: 'ai'` instead. Strict runtime checks are opt-in.
   */
  strict?: boolean;
  /**
   * If false, the runtime ESM alias hook is not activated.
   * Useful when the project resolves aliases via a bundler. Default: true.
   */
  resolveAliases?: boolean;
  /**
   * Minimum log level. Events below this level are not passed to the handler.
   * Default: 'info' (debug is off unless explicitly set).
   */
  logLevel?: LogLevel;
  /** Format of the output logs. Default: 'auto' */
  logFormat?: LogFormat;
  /** NITS (Native Identity Tracking System) configuration. */
  nits?: NitsConfig;
  /**
   * When `true`, `createApp()` throws `PRELOADER_REQUIRED` if the runtime pre-loader
   * is not active (i.e., the process was not started with `--import ./.kerith/preload.js`).
   *
   * Use this to enforce that top-level alias resolution is always available in
   * environments that require it (e.g. strict production deployments).
   *
   * @default false
   * @since v1.5.0
   */
  requirePreloader?: boolean;
  /** Architectural and quality rules. */
  rules?: QualityRulesConfig & SeverityOverrides;
  /**
   * Global timeout in milliseconds for graceful shutdown (covering HTTP server
   * close, `on-shutdown` schedules, `onShutdown` hook, and alias disposal).
   * - Omitted: defaults to `10000`.
   * - `0`: disables the timeout (wait indefinitely).
   * - Integer between `1` and `2147483647`: enforced timeout in ms.
   * When exceeded, open connections are forcefully closed and the process exits with code 1.
   * @default 10000
   */
  shutdownTimeoutMs?: number;
  /**
   * Opt-in handler for process-level `uncaughtException` and `unhandledRejection`
   * events. When `true`, Kerith logs the error under `[system]` or `[app]`,
   * executes graceful shutdown, and exits with code `1` without attempting recovery.
   * @default false
   */
  handleProcessErrors?: boolean;
  /**
   * Alias configuration.
   */
  aliases?: AliasMap;


}

export function defineConfig(config: KerithConfig): KerithConfig {
  return config;
}

export function isValidAliasKey(key: string): boolean {
  if (key === '@modules' || key === '@shared' || key === '@') return false;
  return /^@[a-zA-Z][a-zA-Z0-9-]*$/.test(key);
}

export const RESERVED_ALIASES = ['@modules', '@shared'] as const;
