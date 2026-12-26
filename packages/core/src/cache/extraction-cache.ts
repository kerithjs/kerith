import fs from 'node:fs';
import path from 'node:path';

export interface ExtractionCacheEntry<T> {
  mtimeMs: number;
  size: number;
  data: T;
}

export interface ExtractionCacheStats {
  hits: number;
  misses: number;
  entries: number;
}

const EXTRACTION_CACHE_KEY = Symbol.for('kerith.extraction-cache');

interface ExtractionCacheStore {
  map: Map<string, ExtractionCacheEntry<unknown>>;
  hits: number;
  misses: number;
}

function getStore(): ExtractionCacheStore {
  const g = globalThis as unknown as Record<symbol, ExtractionCacheStore | undefined>;
  if (!g[EXTRACTION_CACHE_KEY]) {
    g[EXTRACTION_CACHE_KEY] = {
      map: new Map(),
      hits: 0,
      misses: 0,
    };
  }
  return g[EXTRACTION_CACHE_KEY]!;
}

function buildKey(namespace: string, filePath: string): string {
  return `${namespace}:${path.resolve(filePath)}`;
}

/**
 * Returns cached extraction data if `(mtimeMs, size)` still matches disk;
 * otherwise records a miss and computes/stores the fresh value synchronously.
 */
export function getOrExtractSync<T>(
  namespace: string,
  filePath: string,
  extract: () => T,
): T {
  const store = getStore();
  const key = buildKey(namespace, filePath);

  let stats: fs.Stats;
  try {
    stats = fs.statSync(filePath);
  } catch {
    store.misses++;
    return extract();
  }

  const cached = store.map.get(key) as ExtractionCacheEntry<T> | undefined;
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    store.hits++;
    return cached.data;
  }

  store.misses++;
  const data = extract();
  store.map.set(key, {
    mtimeMs: stats.mtimeMs,
    size: stats.size,
    data,
  });
  return data;
}

/**
 * Asynchronous counterpart to {@link getOrExtractSync}, sharing the exact
 * same process-wide cache across bootstrap, `kerith check`, and ESLint.
 */
export async function getOrExtractAsync<T>(
  namespace: string,
  filePath: string,
  extract: () => Promise<T>,
): Promise<T> {
  const store = getStore();
  const key = buildKey(namespace, filePath);

  let stats: fs.Stats;
  try {
    stats = await fs.promises.stat(filePath);
  } catch {
    store.misses++;
    return extract();
  }

  const cached = store.map.get(key) as ExtractionCacheEntry<T> | undefined;
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    store.hits++;
    return cached.data;
  }

  store.misses++;
  const data = await extract();
  store.map.set(key, {
    mtimeMs: stats.mtimeMs,
    size: stats.size,
    data,
  });
  return data;
}

export function clearExtractionCache(): void {
  const store = getStore();
  store.map.clear();
  store.hits = 0;
  store.misses = 0;
}

export function getExtractionCacheStats(): ExtractionCacheStats {
  const store = getStore();
  return {
    hits: store.hits,
    misses: store.misses,
    entries: store.map.size,
  };
}
