import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as ts from 'typescript';
import type { LogHandler } from '../types/index.js';
import {
  type KerithConfig,
  type AliasMap,
  isValidAliasKey,
  RESERVED_ALIASES,
} from './kerith-config.types.js';
import { resolveQualityRules, type ResolvedQualityRules } from './rules.types.js';
import { KerithError } from '../core/errors.js';
import { formatDidYouMean } from '../core/diagnostic.js';
import { SEVERITY_TABLE } from '../core/severity-table.js';

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Internal config with all aliases resolved to absolute paths.
 * Produced by `loadKerithConfig()` — consumed by the bootstrap pipeline.
 */
export interface ResolvedKerithConfig extends KerithConfig {
  /**
   * Aliases with their values resolved to absolute paths from `cwd`.
   * e.g. `@config` → `/abs/path/to/src/config`
   */
  resolvedAliases: Map<string, string>;
  /**
   * Resolved quality rules (defaults applied, boolean false to null for metrics).
   */
  resolvedRules: ResolvedQualityRules;
}

// ─── Config candidate search order ───────────────────────────────────────────

const CONFIG_CANDIDATES = [
  'kerith.config.ts',
  'kerith.config.js',
  'kerith.config.mjs',
] as const;

const MAX_TIMEOUT_MS = 2_147_483_647;

type ConfigValidator = (
  value: unknown,
  keyPath: string,
  logger: LogHandler,
  configPath: string | null,
) => void;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function throwInvalidConfig(
  keyPath: string,
  received: unknown,
  expected: string,
  configPath: string | null,
): never {
  const fileLabel = configPath ? ` in "${path.basename(configPath)}"` : '';
  throw new KerithError(
    'INVALID_CONFIG_VALUE',
    `[INVALID_CONFIG_VALUE] Invalid "${keyPath}"${fileLabel}: received ${String(received)}, expected ${expected}.`,
    keyPath,
  );
}

const optionalString: ConfigValidator = (value, keyPath, _logger, configPath) => {
  if (value !== undefined && typeof value !== 'string') {
    throwInvalidConfig(keyPath, value, 'a string', configPath);
  }
};

const optionalBoolean: ConfigValidator = (value, keyPath, _logger, configPath) => {
  if (value !== undefined && typeof value !== 'boolean') {
    throwInvalidConfig(keyPath, value, 'a boolean', configPath);
  }
};

const optionalTimeoutMs: ConfigValidator = (value, keyPath, _logger, configPath) => {
  if (value === undefined) return;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_TIMEOUT_MS
  ) {
    throwInvalidConfig(
      keyPath,
      value,
      `an integer between 0 and ${MAX_TIMEOUT_MS} (0 disables the timeout)`,
      configPath,
    );
  }
};

function objectSchema(
  fields: Record<string, ConfigValidator>,
): ConfigValidator {
  return (value, keyPath, logger, configPath) => {
    if (value === undefined) return;
    if (!isPlainObject(value)) {
      throwInvalidConfig(keyPath, value, 'a plain object', configPath);
    }
    for (const [subKey, subVal] of Object.entries(value)) {
      const subPath = keyPath ? `${keyPath}.${subKey}` : subKey;
      const validator = fields[subKey];
      if (!validator) {
        const suggestion = formatDidYouMean(subKey, Object.keys(fields));
        logger(
          'warn',
          `[UNKNOWN_CONFIG_OPTION] Unknown option "${subPath}" in kerith.config.${suggestion}`,
          { _module: 'config', option: subPath },
        );
        continue;
      }
      validator(subVal, subPath, logger, configPath);
    }
  };
}

const noopValidator: ConfigValidator = () => {};

const NITS_SCHEMA = objectSchema({
  enabled: optionalBoolean,
  similarityThreshold: noopValidator, // range checked with warn+fallback below
});

const RULES_SCHEMA_FIELDS: Record<string, ConfigValidator> = {
  maxModuleDepth: noopValidator,
  fanOutThreshold: noopValidator,
  fanInThreshold: noopValidator,
  maxModuleFiles: noopValidator,
  maxSubModulesPerModule: noopValidator,
  maxModuleExports: noopValidator,
  unusedExports: noopValidator,
  emptyModule: noopValidator,
  circularDependency: noopValidator,
  stalePurgeCycles: noopValidator,
  moduleLoadTimeout: noopValidator,
};

for (const [code, rule] of Object.entries(SEVERITY_TABLE)) {
  RULES_SCHEMA_FIELDS[code] = (value, keyPath, _logger, configPath) => {
    if (rule.tier !== 'policy' || code === 'NITS_DELETE_CONFIRMED') {
      throwInvalidConfig(keyPath, value, 'a configurable policy rule code', configPath);
    }
    if (value !== 'off' && value !== 'warn' && value !== 'error') {
      throwInvalidConfig(keyPath, value, '"off", "warn", or "error"', configPath);
    }
  };
}

const RULES_SCHEMA: ConfigValidator = (value, keyPath, logger, configPath) => {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    throwInvalidConfig(keyPath, value, 'a plain object', configPath);
  }
  for (const [subKey, subValue] of Object.entries(value)) {
    const validator = RULES_SCHEMA_FIELDS[subKey];
    if (!validator) {
      if (/^[A-Z][A-Z0-9_]*$/.test(subKey)) {
        throwInvalidConfig(`${keyPath}.${subKey}`, subValue, 'a known policy rule code', configPath);
      }
      const suggestion = formatDidYouMean(subKey, Object.keys(RULES_SCHEMA_FIELDS));
      logger(
        'warn',
        `[UNKNOWN_CONFIG_OPTION] Unknown option "${keyPath}.${subKey}" in kerith.config.${suggestion}`,
        { _module: 'config', option: `${keyPath}.${subKey}` },
      );
      continue;
    }
    validator(subValue, `${keyPath}.${subKey}`, logger, configPath);
  }
};

const optionalProfile: ConfigValidator = (value, keyPath, _logger, configPath) => {
  if (value !== undefined && value !== 'ai') {
    throwInvalidConfig(keyPath, value, '"ai"', configPath);
  }
};

const CONFIG_SCHEMA = {
  modules: optionalString,
  origin: optionalString,
  prefix: optionalString,
  profile: optionalProfile,
  strict: optionalBoolean,
  resolveAliases: optionalBoolean,
  logLevel: noopValidator, // validated with warn+fallback below for compatibility
  logFormat: noopValidator, // validated with warn+fallback below for compatibility
  nits: NITS_SCHEMA,
  requirePreloader: optionalBoolean,
  rules: RULES_SCHEMA,
  shutdownTimeoutMs: optionalTimeoutMs,
  handleProcessErrors: optionalBoolean,
  aliases: (value, keyPath, _logger, configPath) => {
    if (value !== undefined && !isPlainObject(value)) {
      throwInvalidConfig(keyPath, value, 'a plain object mapping alias keys to paths', configPath);
    }
  },
} satisfies Record<keyof Required<KerithConfig>, ConfigValidator>;

const LEGACY_CONFIG_KEYS = new Set(['moduleLoadTimeoutMs']);

const NON_STATIC_GLOBAL_CALLS = new Set([
  'fetch',
  'setTimeout',
  'setInterval',
  'readFile',
  'readFileSync',
  'writeFile',
  'writeFileSync',
  'exec',
  'execSync',
  'spawn',
  'spawnSync',
]);

const NON_STATIC_MEMBER_CALLS = new Set([
  'Math.random',
  'Date.now',
]);

function checkConfigStaticPurity(configPath: string, logger: LogHandler): void {
  let code: string;
  try {
    code = fs.readFileSync(configPath, 'utf-8');
  } catch {
    return;
  }
  const kind = configPath.endsWith('.js') || configPath.endsWith('.mjs')
    ? ts.ScriptKind.JS
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(configPath, code, ts.ScriptTarget.Latest, false, kind);

  const reasons = new Set<string>();

  function visit(node: ts.Node): void {
    if (ts.isAwaitExpression(node)) {
      reasons.add('await expression');
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Promise') {
      reasons.add('new Promise()');
    } else if (
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) &&
      ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    ) {
      reasons.add('async function');
    } else if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && NON_STATIC_GLOBAL_CALLS.has(node.expression.text)) {
        reasons.add(`${node.expression.text}()`);
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        const exprText = `${node.expression.expression.getText(sourceFile)}.${node.expression.name.text}`;
        if (
          NON_STATIC_MEMBER_CALLS.has(exprText) ||
          NON_STATIC_GLOBAL_CALLS.has(node.expression.name.text)
        ) {
          reasons.add(`${exprText}()`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  ts.forEachChild(sourceFile, visit);

  if (reasons.size > 0) {
    logger(
      'warn',
      `[NON_STATIC_CONFIG] Configuration file "${path.basename(configPath)}" contains non-static or side-effectful constructs (${[...reasons].join(', ')}).`,
      { _module: 'config', file: configPath, reasons: [...reasons] },
    );
  }
}

function getPropertyKeyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function assertNoDuplicateAliasesInConfigSource(configPath: string): void {
  let code: string;
  try {
    code = fs.readFileSync(configPath, 'utf-8');
  } catch {
    return;
  }
  const kind = configPath.endsWith('.js') || configPath.endsWith('.mjs')
    ? ts.ScriptKind.JS
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(configPath, code, ts.ScriptTarget.Latest, false, kind);

  function visit(node: ts.Node): void {
    if (
      ts.isPropertyAssignment(node) &&
      getPropertyKeyName(node.name) === 'aliases' &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      const seen = new Set<string>();
      for (const prop of node.initializer.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const key = getPropertyKeyName(prop.name);
        if (!key) continue;
        if (seen.has(key)) {
          throw new KerithError(
            'DUPLICATE_ALIAS',
            `[kerith] Duplicate alias "${key}" detected in ${path.basename(configPath)}.`,
            key,
          );
        }
        seen.add(key);
      }
      return;
    }
    ts.forEachChild(node, visit);
  }

  ts.forEachChild(sourceFile, visit);
}

// ─── Main loader ──────────────────────────────────────────────────────────────

/**
 * Loads and validates `kerith.config.ts|js|mjs` from `cwd`.
 *
 * - If no config file is found, returns defaults with an empty alias map.
 * - Validates every alias key with `isValidAliasKey()` → throws `INVALID_ALIAS_KEY`.
 * - Rejects reserved aliases (`@modules`, `@shared`) → throws `ALIAS_RESERVED`.
 * - Emits a `warn` log for aliases whose target path does not exist on disk.
 */
export async function loadKerithConfig(
  cwd: string,
  log?: LogHandler,
): Promise<ResolvedKerithConfig> {
  const logger = log ?? (() => { /* noop */ });

  // ── 1. Locate config file ──────────────────────────────────────────────────
  let configPath: string | null = null;

  for (const candidate of CONFIG_CANDIDATES) {
    const full = path.join(cwd, candidate);
    if (fs.existsSync(full)) {
      configPath = full;
      break;
    }
  }

  // ── 2. Load or use empty defaults ─────────────────────────────────────────
  let fileConfig: KerithConfig = {};

  if (!configPath) {
    logger('debug', '[config] No kerith.config found, using defaults', { _module: 'config' });
  } else {
    checkConfigStaticPurity(configPath, logger);
    try {
      const importUrl = pathToFileURL(configPath).href;
      const mod = await import(importUrl);
      fileConfig = mod.default ?? mod.config ?? mod;
    } catch (error: any) {
      if (configPath.endsWith('.ts') && error.code === 'ERR_UNKNOWN_FILE_EXTENSION') {
        throw new Error(
          `[System] Found "${path.basename(configPath)}" but your environment cannot load raw TypeScript files.\n` +
          `  - In production: Run "npm run build" OR use kerith.config.js.\n` +
          `  - In development: Ensure you are running with a loader like "tsx" or "ts-node".`,
          { cause: error },
        );
      }
      throw new Error(
        `[System] Failed to parse config at "${configPath}": ${error.message}`,
        { cause: error },
      );
    }
  }

  // ── 2.5 Validations ────────────────────────────────────────────────────────
  if (fileConfig && typeof fileConfig === 'object') {
    for (const [key, value] of Object.entries(fileConfig)) {
      if (LEGACY_CONFIG_KEYS.has(key)) {
        continue;
      }
      const validator = (CONFIG_SCHEMA as Record<string, ConfigValidator>)[key];
      if (!validator) {
        const suggestion = formatDidYouMean(key, Object.keys(CONFIG_SCHEMA));
        logger(
          'warn',
          `[UNKNOWN_CONFIG_OPTION] Unknown root option "${key}" in kerith.config.${suggestion}`,
          { _module: 'config', option: key },
        );
        continue;
      }
      validator(value, key, logger, configPath);
    }
  }

  if (fileConfig.strict !== undefined) {
    logger(
      'warn',
      '[DEPRECATED_CONFIG_OPTION] "strict" is deprecated; use profile: "ai" to opt in to strict runtime checks.',
      { _module: 'config', option: 'strict' },
    );
  }

  if (fileConfig.rules?.moduleLoadTimeout !== undefined && fileConfig.rules.moduleLoadTimeout !== false) {
    if (typeof fileConfig.rules.moduleLoadTimeout !== 'number' || fileConfig.rules.moduleLoadTimeout <= 0) {
      logger('warn', `[kerith] rules.moduleLoadTimeout must be a positive number. Using default: 30000ms.`, { _module: 'config' });
      fileConfig.rules.moduleLoadTimeout = 30000;
    }
  }

  if (fileConfig.logLevel !== undefined) {
    const validLevels = ['debug', 'info', 'warn', 'error'];
    if (!validLevels.includes(fileConfig.logLevel)) {
      logger('warn', `[kerith] Invalid logLevel: "${fileConfig.logLevel}". Using 'info'.`, { _module: 'config' });
      fileConfig.logLevel = 'info';
    }
  }

  if (fileConfig.logFormat !== undefined) {
    const validFormats = ['json', 'pretty', 'auto'];
    if (!validFormats.includes(fileConfig.logFormat)) {
      logger('warn', `[kerith] Invalid logFormat: "${fileConfig.logFormat}". Using 'auto'.`, { _module: 'config' });
      fileConfig.logFormat = 'auto';
    }
  }

  if (fileConfig.nits?.similarityThreshold !== undefined) {
    const t = fileConfig.nits.similarityThreshold;
    if (typeof t !== 'number' || Number.isNaN(t) || t < 0 || t > 1) {
      logger(
        'warn',
        `[kerith] nits.similarityThreshold must be a number between 0.0 and 1.0. Falling back to adaptive threshold.`,
        { _module: 'config' },
      );
      fileConfig.nits.similarityThreshold = undefined;
    }
  }

  // ── 3. Validate and resolve aliases ───────────────────────────────────────
  if (configPath) {
    assertNoDuplicateAliasesInConfigSource(configPath);
  }
  const rawAliases: AliasMap = fileConfig.aliases ?? {};
  const resolvedAliases = new Map<string, string>();
  const seenNormalizedAliases = new Set<string>();

  for (const [key, value] of Object.entries(rawAliases)) {
    const normalizedAliasKey = key.replace(/\/+$/, '').toLowerCase();
    if (seenNormalizedAliases.has(normalizedAliasKey)) {
      throw new KerithError(
        'DUPLICATE_ALIAS',
        `[kerith] Duplicate alias "${key}" detected in kerith.config.`,
        key,
      );
    }
    seenNormalizedAliases.add(normalizedAliasKey);

    // 3a. Reserved alias check (takes priority over format validation — AIE-027)
    if (
      (RESERVED_ALIASES as readonly string[]).includes(key) ||
      key.startsWith('@modules/') ||
      key.startsWith('@shared/') ||
      /^@[a-zA-Z0-9-]+\/shared(?:\/.*)?$/.test(key)
    ) {
      throw new KerithError(
        'ALIAS_RESERVED',
        `[kerith] The alias "${key}" is reserved by Kerith and cannot be redefined in kerith.config.ts.`,
        key,
      );
    }

    // 3b. Key format validation
    if (!isValidAliasKey(key)) {
      throw new KerithError(
        'INVALID_ALIAS_KEY',
        `[kerith] The alias "${key}" is not a valid key. ` +
        `Keys must start with "@" followed by at least one letter (e.g. "@config", "@db"). ` +
        `Invalid alias detected in kerith.config.`,
        key,
      );
    }

    // 3c. Existence check (warn, don't throw)
    const absolutePath = path.resolve(cwd, value);
    if (!fs.existsSync(absolutePath)) {
      logger('warn', `[kerith] The alias "${key}" points to "${value}" but that path does not exist.`, {
        _module: 'config',
        alias: key,
        target: value,
        resolved: absolutePath,
      });
    }

    resolvedAliases.set(key, absolutePath);
  }

  const resolvedRules = resolveQualityRules(fileConfig?.rules, (fileConfig as any).moduleLoadTimeoutMs, logger);

  return {
    ...fileConfig,
    resolvedAliases,
    resolvedRules,
  };
}
