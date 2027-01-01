import type { ResolvedConfig, LogHandler } from '../types/index.js';
import { loadKerithConfig } from '../config/kerith-config.js';
import { defaultLogHandler, resolveLogLevel } from './logger.js';
import { type ResolvedQualityRules, DEFAULT_QUALITY_RULES } from '../config/rules.types.js';
import {
  SEVERITY_TABLE,
  type SeverityCode,
  type SeverityLevel,
  type SeverityOverrides,
} from './severity-table.js';

export const DEFAULTS: Omit<ResolvedConfig, 'aliases' | 'modules' | 'origin'> = {
  prefix: '',
  strict: false,
  resolveAliases: true,
  logger: defaultLogHandler,
  logLevel: resolveLogLevel(),
  logFormat: 'auto',
  nits: {
    enabled: true,
    similarityThreshold: undefined, // Use dynamic by default
  },

  requirePreloader: false,
  shutdownTimeoutMs: 10_000,
  handleProcessErrors: false,
  rules: {
    moduleLoadTimeout: DEFAULT_QUALITY_RULES.moduleLoadTimeout,
    stalePurgeCycles: DEFAULT_QUALITY_RULES.stalePurgeCycles,
  }
};

export type BootConfig = ResolvedConfig & {
  resolvedAliases: Map<string, string>;
  resolvedRules: ResolvedQualityRules;
  severityOverrides: SeverityOverrides;
};

export function normalizePrefix(prefix?: string): string {
  if (!prefix) return '';
  const trimmed = prefix.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export const loadConfig = async (
  options: { logger?: LogHandler; cwd?: string } = {}
): Promise<BootConfig> => {
  const cwd = options.cwd ?? process.cwd();
  
  const fileConfig = await loadKerithConfig(cwd, options.logger ?? defaultLogHandler);

  let finalOrigin = fileConfig.origin;
  let finalModules = fileConfig.modules;

  if (!finalOrigin && !finalModules) {
    finalOrigin = 'src';
  } else if (!finalOrigin && finalModules) {
    // v1.x legacy mode
    finalOrigin = undefined;
  } else if (finalOrigin) {
    // origin takes precedence
    finalModules = undefined;
  }

  const severityOverrides: SeverityOverrides = {};
  for (const [key, value] of Object.entries(fileConfig.rules ?? {})) {
    if (Object.prototype.hasOwnProperty.call(SEVERITY_TABLE, key)) {
      severityOverrides[key as SeverityCode] = value as SeverityLevel;
    }
  }

  return {
    ...fileConfig,
    modules:             finalModules,
    origin:              finalOrigin,
    prefix:              normalizePrefix(fileConfig.prefix ?? DEFAULTS.prefix),
    strict:              fileConfig.profile !== undefined
      ? fileConfig.profile === 'ai'
      : fileConfig.strict ?? DEFAULTS.strict,
    resolveAliases:      fileConfig.resolveAliases      ?? DEFAULTS.resolveAliases,
    aliases:             fileConfig.aliases             ?? {},
    logger:              options.logger                 ?? defaultLogHandler,
    logLevel:            resolveLogLevel(fileConfig.logLevel),
    logFormat:           fileConfig.logFormat           ?? DEFAULTS.logFormat,
    nits: {
      enabled:             fileConfig.nits?.enabled             ?? DEFAULTS.nits.enabled,
      similarityThreshold: fileConfig.nits?.similarityThreshold ?? DEFAULTS.nits.similarityThreshold,
    },

    requirePreloader:    fileConfig.requirePreloader    ?? DEFAULTS.requirePreloader,
    shutdownTimeoutMs:   fileConfig.shutdownTimeoutMs   ?? DEFAULTS.shutdownTimeoutMs,
    handleProcessErrors: fileConfig.handleProcessErrors ?? DEFAULTS.handleProcessErrors,
    rules: {
      moduleLoadTimeout: (typeof fileConfig.rules?.moduleLoadTimeout === 'number'
        ? fileConfig.rules.moduleLoadTimeout
        : DEFAULTS.rules.moduleLoadTimeout),
      stalePurgeCycles: (typeof fileConfig.rules?.stalePurgeCycles === 'number'
        ? fileConfig.rules.stalePurgeCycles
        : DEFAULTS.rules.stalePurgeCycles),
    },
    resolvedAliases:     fileConfig.resolvedAliases     ?? new Map(),
    resolvedRules:       fileConfig.resolvedRules,
    severityOverrides,
  };
};
