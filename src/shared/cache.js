/**
 * Local chapter/panel translation & image cache backed by IndexedDB
 * (`manga_translator_cache`) in browser/extension contexts and an injectable
 * in-memory adapter for Node.js unit tests.
 */

import { deriveSeriesPrefix } from './glossary.js';
import {
  DEFAULT_DHASH_MAX_DISTANCE,
  hammingDistanceHex,
  isDegenerateDHash,
} from './dhash.js';

const DB_NAME = 'manga_translator_cache';
const STORE_NAME = 'panels';
const DB_VERSION = 1;
export const DEFAULT_MAX_CACHE_BYTES = 200 * 1024 * 1024;
const TEXT_ENCODER = new TextEncoder();

export function estimateRecordBlobBytes(record) {
  if (!record || typeof record !== 'object') return 0;
  const blob = record.originalBlob;
  if (blob) {
    if (Number.isFinite(blob.size) && blob.size >= 0) return blob.size;
    if (Number.isFinite(blob.byteLength) && blob.byteLength >= 0) return blob.byteLength;
    if (typeof blob === 'string') return blob.length;
    if (Number.isFinite(record.blobBytes) && record.blobBytes > 0) return record.blobBytes;
  }
  return 0;
}

export function estimateRecordTotalBytes(record) {
  if (!record || typeof record !== 'object') return 0;
  const blobBytes = estimateRecordBlobBytes(record);
  const metaCopy = { ...record };
  delete metaCopy.originalBlob;
  let metaBytes = 0;
  try {
    metaBytes = TEXT_ENCODER.encode(JSON.stringify(metaCopy)).length;
  } catch {
    metaBytes = 512;
  }
  return blobBytes + metaBytes;
}

function cloneRecord(value) {
  if (value === undefined || value === null) return value;
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

/**
 * Normalizes a chapter URL so hash fragments (`#...`) and trailing slashes on
 * non-root paths do not fragment cache keys, while preserving query parameters
 * (e.g., `?page=2`).
 */
export function normalizeChapterUrl(chapterUrl) {
  if (typeof chapterUrl !== 'string') return '';
  const trimmed = chapterUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    }
    if (parsed.pathname === '/' && !parsed.search) {
      return parsed.origin;
    }
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    const withoutHash = trimmed.split('#')[0];
    return withoutHash.replace(/\/+$/, '') || withoutHash;
  }
}

/**
 * Builds an unambiguous deterministic cache key for a translated panel.
 */
export function buildPanelCacheKey({ chapterUrl, panelKey, settingsHash }) {
  const normChapter = normalizeChapterUrl(chapterUrl);
  const normPanel = String(panelKey ?? '').trim();
  const normHash = String(settingsHash ?? '').trim();
  return `v1|ch=${encodeURIComponent(normChapter)}|p=${encodeURIComponent(normPanel)}|s=${encodeURIComponent(normHash)}`;
}

/**
 * Creates an in-memory cache store matching the IndexedDB cache store contract.
 */
export function createMemoryCacheStore() {
  const records = new Map();

  return {
    async get(key) {
      const rec = records.get(String(key));
      return rec ? cloneRecord(rec) : null;
    },

    async set(record) {
      const cloned = cloneRecord(record);
      records.set(cloned.key, cloned);
      return cloneRecord(cloned);
    },

    async delete(key) {
      return records.delete(String(key));
    },

    async getByChapter(normalizedChapterUrl) {
      const target = normalizeChapterUrl(normalizedChapterUrl);
      const list = [];
      for (const rec of records.values()) {
        if (rec.chapterUrl === target) {
          list.push(cloneRecord(rec));
        }
      }
      return sortChapterRecords(list);
    },

    async clearChapter(normalizedChapterUrl) {
      const target = normalizeChapterUrl(normalizedChapterUrl);
      let deleted = 0;
      for (const [k, rec] of records.entries()) {
        if (rec.chapterUrl === target) {
          records.delete(k);
          deleted += 1;
        }
      }
      return deleted;
    },

    async clear() {
      records.clear();
    },

    async count() {
      return records.size;
    },

    async getAll() {
      return Array.from(records.values(), (rec) => cloneRecord(rec));
    },
  };
}

function sortChapterRecords(records) {
  return records.sort((a, b) => {
    const aHasIdx = Number.isFinite(a.panelIndex);
    const bHasIdx = Number.isFinite(b.panelIndex);
    if (aHasIdx && bHasIdx && a.panelIndex !== b.panelIndex) {
      return a.panelIndex - b.panelIndex;
    }
    if (aHasIdx !== bHasIdx) {
      return aHasIdx ? -1 : 1;
    }
    const timeDiff = (a.updatedAt ?? 0) - (b.updatedAt ?? 0);
    if (timeDiff !== 0) return timeDiff;
    return String(a.key).localeCompare(String(b.key));
  });
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Creates an IndexedDB-backed cache store for browser / MV3 extension contexts.
 */
export function createIndexedDbCacheStore({
  dbName = DB_NAME,
  storeName = STORE_NAME,
  version = DB_VERSION,
} = {}) {
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    if (typeof globalThis.indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB is not available in this environment'));
    }

    dbPromise = new Promise((resolve, reject) => {
      const req = globalThis.indexedDB.open(dbName, version);
      req.onupgradeneeded = () => {
        const db = req.result;
        const store = db.objectStoreNames.contains(storeName)
          ? req.transaction.objectStore(storeName)
          : db.createObjectStore(storeName, { keyPath: 'key' });
        if (!store.indexNames.contains('chapterUrl')) {
          store.createIndex('chapterUrl', 'chapterUrl', { unique: false });
        }
        if (!store.indexNames.contains('updatedAt')) {
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Failed to open IndexedDB'));
      };
    });

    return dbPromise;
  }

  async function pruneOldest(fraction = 0.2) {
    const db = await openDb();
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const total = await requestToPromise(store.count());
    const toDelete = Math.max(1, Math.ceil(total * fraction));
    const idx = store.index('updatedAt');

    await new Promise((resolve, reject) => {
      let deleted = 0;
      const cursorReq = idx.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || deleted >= toDelete) {
          resolve();
          return;
        }
        cursor.delete();
        deleted += 1;
        cursor.continue();
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });

    await transactionDone(tx);
  }

  return {
    async get(key) {
      const db = await openDb();
      const tx = db.transaction(storeName, 'readonly');
      const result = await requestToPromise(tx.objectStore(storeName).get(String(key)));
      await transactionDone(tx);
      return result ?? null;
    },

    async set(record) {
      const cloned = cloneRecord(record);
      const putOnce = async () => {
        const db = await openDb();
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(cloned);
        await transactionDone(tx);
        return cloneRecord(cloned);
      };

      try {
        return await putOnce();
      } catch (err) {
        if (err && (err.name === 'QuotaExceededError' || err.code === 22)) {
          await pruneOldest(0.2);
          return await putOnce();
        }
        throw err;
      }
    },

    async delete(key) {
      const normKey = String(key);
      const db = await openDb();
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const existing = await requestToPromise(store.get(normKey));
      const existed = existing !== undefined && existing !== null;
      if (existed) {
        store.delete(normKey);
      }
      await transactionDone(tx);
      return existed;
    },

    async getByChapter(normalizedChapterUrl) {
      const target = normalizeChapterUrl(normalizedChapterUrl);
      const db = await openDb();
      const tx = db.transaction(storeName, 'readonly');
      const idx = tx.objectStore(storeName).index('chapterUrl');
      const results = await requestToPromise(idx.getAll(target));
      await transactionDone(tx);
      return sortChapterRecords(Array.isArray(results) ? results : []);
    },

    async clearChapter(normalizedChapterUrl) {
      const target = normalizeChapterUrl(normalizedChapterUrl);
      const db = await openDb();
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const idx = store.index('chapterUrl');
      const keys = await requestToPromise(idx.getAllKeys(target));
      for (const k of keys) {
        store.delete(k);
      }
      await transactionDone(tx);
      return keys.length;
    },

    async clear() {
      const db = await openDb();
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      await transactionDone(tx);
    },

    async count() {
      const db = await openDb();
      const tx = db.transaction(storeName, 'readonly');
      const count = await requestToPromise(tx.objectStore(storeName).count());
      await transactionDone(tx);
      return count;
    },

    async getAll() {
      const db = await openDb();
      const tx = db.transaction(storeName, 'readonly');
      const results = await requestToPromise(tx.objectStore(storeName).getAll());
      await transactionDone(tx);
      return Array.isArray(results) ? results : [];
    },
  };
}

let defaultStore = null;

export function setDefaultCacheStore(store) {
  defaultStore = store ?? null;
}

export function resolveCacheStore(store) {
  if (store) return store;
  if (defaultStore) return defaultStore;
  if (typeof globalThis.indexedDB !== 'undefined') {
    defaultStore = createIndexedDbCacheStore();
  } else {
    defaultStore = createMemoryCacheStore();
  }
  return defaultStore;
}

/**
 * Retrieves a single cached panel entry by key, or `null` on miss.
 */
export async function getCachedPanel(key, store) {
  if (!key) return null;
  const resolved = resolveCacheStore(store);
  const record = await resolved.get(String(key));
  return record ?? null;
}

/**
 * Evicts `originalBlob` from oldest cached panel records (LRU by `lastAccessedAt`
 * / `updatedAt`) when total blob bytes exceed `maxCacheBytes`, while preserving
 * `regions` and metadata so cached translations remain usable without API calls.
 */
export async function evictOldBlobsToLimit(
  maxCacheBytes = DEFAULT_MAX_CACHE_BYTES,
  store,
  { protectKeys = [] } = {},
) {
  const resolved = resolveCacheStore(store);
  if (typeof resolved.getAll !== 'function') {
    return { evictedCount: 0, freedBytes: 0, remainingBlobBytes: 0 };
  }
  const limit = Number.isFinite(maxCacheBytes) && maxCacheBytes > 0
    ? maxCacheBytes
    : DEFAULT_MAX_CACHE_BYTES;

  const all = await resolved.getAll();
  const blobRecords = [];
  let totalBlobBytes = 0;

  for (const rec of all) {
    if (!rec) continue;
    const blobBytes = estimateRecordBlobBytes(rec);
    if (blobBytes > 0) {
      totalBlobBytes += blobBytes;
      blobRecords.push({ rec, blobBytes });
    }
  }

  if (totalBlobBytes <= limit) {
    return {
      evictedCount: 0,
      freedBytes: 0,
      remainingBlobBytes: totalBlobBytes,
    };
  }

  const protectSet = new Set(
    (Array.isArray(protectKeys) ? protectKeys : []).map((k) => String(k)),
  );
  const candidates = blobRecords
    .filter(({ rec }) => !protectSet.has(String(rec.key)))
    .sort((a, b) => {
      const aTime = Number.isFinite(a.rec.lastAccessedAt)
        ? a.rec.lastAccessedAt
        : Number(a.rec.updatedAt || 0);
      const bTime = Number.isFinite(b.rec.lastAccessedAt)
        ? b.rec.lastAccessedAt
        : Number(b.rec.updatedAt || 0);
      if (aTime !== bTime) return aTime - bTime;
      const aUpd = Number(a.rec.updatedAt || 0);
      const bUpd = Number(b.rec.updatedAt || 0);
      if (aUpd !== bUpd) return aUpd - bUpd;
      return String(a.rec.key).localeCompare(String(b.rec.key));
    });

  let evictedCount = 0;
  let freedBytes = 0;
  let remainingBlobBytes = totalBlobBytes;

  for (const { rec, blobBytes } of candidates) {
    if (remainingBlobBytes <= limit) break;
    const stripped = {
      ...rec,
      originalBlob: null,
      blobBytes: 0,
      blobEvicted: true,
    };
    await resolved.set(stripped);
    evictedCount += 1;
    freedBytes += blobBytes;
    remainingBlobBytes = Math.max(0, remainingBlobBytes - blobBytes);
  }

  return {
    evictedCount,
    freedBytes,
    remainingBlobBytes,
  };
}

/**
 * Stores a translated panel entry in cache. Computes `key` if omitted using
 * `{ chapterUrl, panelKey, settingsHash }`.
 */
export async function setCachedPanel(entry, store, options = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new TypeError('setCachedPanel requires an entry object');
  }
  const explicitKey = typeof entry.key === 'string' ? entry.key.trim() : '';
  const chapterUrl = normalizeChapterUrl(entry.chapterUrl ?? '');
  const panelKey = String(entry.panelKey ?? '').trim();
  const settingsHash = String(entry.settingsHash ?? '').trim();

  if (!explicitKey && (!chapterUrl || !panelKey)) {
    throw new TypeError('setCachedPanel requires a non-empty key or both chapterUrl and panelKey');
  }

  const key =
    explicitKey || buildPanelCacheKey({ chapterUrl, panelKey, settingsHash });
  const updatedAt = Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now();
  const blobBytes = estimateRecordBlobBytes(entry);

  const record = {
    ...entry,
    key,
    chapterUrl,
    panelKey,
    settingsHash,
    dhash: typeof entry.dhash === 'string' ? entry.dhash.trim().toLowerCase() : '',
    regions: Array.isArray(entry.regions) ? cloneRecord(entry.regions) : [],
    originalWidth: Number.isFinite(entry.originalWidth) ? entry.originalWidth : 0,
    originalHeight: Number.isFinite(entry.originalHeight) ? entry.originalHeight : 0,
    updatedAt,
    lastAccessedAt: Number.isFinite(entry.lastAccessedAt) ? entry.lastAccessedAt : updatedAt,
    blobBytes,
  };

  const resolved = resolveCacheStore(store);
  const saved = await resolved.set(record);

  if (!options?.skipEviction && options?.maxCacheBytes !== 0) {
    const maxBytes =
      Number.isFinite(options?.maxCacheBytes) && options.maxCacheBytes > 0
        ? options.maxCacheBytes
        : DEFAULT_MAX_CACHE_BYTES;
    await evictOldBlobsToLimit(maxBytes, resolved, { protectKeys: [record.key] });
  }

  return saved;
}

/**
 * Invalidates a single cached panel (e.g. for "Re-translate this panel").
 */
export async function deleteCachedPanel(key, store) {
  if (!key) return false;
  const resolved = resolveCacheStore(store);
  return await resolved.delete(String(key));
}

/**
 * Lists all cached panel records belonging to `chapterUrl`, sorted by
 * `panelIndex` (when present) then `updatedAt`.
 */
export async function getCachedChapterPanels(chapterUrl, store) {
  const normChapter = normalizeChapterUrl(chapterUrl);
  if (!normChapter) return [];
  const resolved = resolveCacheStore(store);
  return await resolved.getByChapter(normChapter);
}

/**
 * Finds the closest non-degenerate cached panel record matching `dhash` + `settingsHash`
 * within `maxDistance` Hamming bits (for cross-domain or flashback cache hits).
 */
export async function findCachedPanelByDHash(
  { dhash, settingsHash, maxDistance = DEFAULT_DHASH_MAX_DISTANCE } = {},
  store,
) {
  const cleanHash = typeof dhash === 'string' ? dhash.trim().toLowerCase() : '';
  const cleanSettingsHash = typeof settingsHash === 'string' ? settingsHash.trim() : '';
  if (!cleanHash || !cleanSettingsHash || isDegenerateDHash(cleanHash)) {
    return null;
  }

  const limit =
    Number.isFinite(maxDistance) && maxDistance >= 0 ? Math.round(maxDistance) : DEFAULT_DHASH_MAX_DISTANCE;
  const resolved = resolveCacheStore(store);
  if (typeof resolved.getAll !== 'function') {
    return null;
  }

  const all = await resolved.getAll();
  let bestRecord = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const rec of all) {
    if (!rec || rec.settingsHash !== cleanSettingsHash || !Array.isArray(rec.regions)) {
      continue;
    }
    const candHash = typeof rec.dhash === 'string' ? rec.dhash.trim().toLowerCase() : '';
    if (!candHash || candHash.length !== cleanHash.length || isDegenerateDHash(candHash)) {
      continue;
    }
    const distance = hammingDistanceHex(cleanHash, candHash);
    if (distance > limit) continue;
    if (
      distance < bestDistance ||
      (distance === bestDistance && Number(rec.updatedAt || 0) > Number(bestRecord?.updatedAt || 0))
    ) {
      bestDistance = distance;
      bestRecord = rec;
    }
  }

  if (!bestRecord) return null;
  return {
    record: cloneRecord(bestRecord),
    distance: bestDistance,
  };
}

/**
 * Clears all cached panels for a single chapter.
 */
export async function clearCachedChapter(chapterUrl, store) {
  const normChapter = normalizeChapterUrl(chapterUrl);
  if (!normChapter) return 0;
  const resolved = resolveCacheStore(store);
  return await resolved.clearChapter(normChapter);
}

/**
 * Clears the entire panel cache store.
 */
export async function clearAllCache(store) {
  const resolved = resolveCacheStore(store);
  await resolved.clear();
}

/**
 * Returns aggregated cache size & per-series breakdown.
 */
export async function getCacheStats(store) {
  const resolved = resolveCacheStore(store);
  const all = typeof resolved.getAll === 'function' ? await resolved.getAll() : [];
  const seriesMap = new Map();
  let totalBytes = 0;
  let totalBlobBytes = 0;
  let evictedBlobRecords = 0;

  for (const rec of all) {
    if (!rec) continue;
    const blobBytes = estimateRecordBlobBytes(rec);
    const recTotal = estimateRecordTotalBytes(rec);
    totalBytes += recTotal;
    totalBlobBytes += blobBytes;
    if (rec.blobEvicted || blobBytes === 0) {
      if (rec.blobEvicted) evictedBlobRecords += 1;
    }

    const seriesPrefix = deriveSeriesPrefix(rec.chapterUrl) || rec.chapterUrl || 'unknown';
    let bucket = seriesMap.get(seriesPrefix);
    if (!bucket) {
      bucket = {
        seriesPrefix,
        chapters: new Set(),
        panelCount: 0,
        totalBytes: 0,
        blobBytes: 0,
        latestUpdatedAt: 0,
      };
      seriesMap.set(seriesPrefix, bucket);
    }
    if (rec.chapterUrl) {
      bucket.chapters.add(rec.chapterUrl);
    }
    bucket.panelCount += 1;
    bucket.totalBytes += recTotal;
    bucket.blobBytes += blobBytes;
    if (Number.isFinite(rec.updatedAt) && rec.updatedAt > bucket.latestUpdatedAt) {
      bucket.latestUpdatedAt = rec.updatedAt;
    }
  }

  const series = Array.from(seriesMap.values())
    .map((bucket) => ({
      seriesPrefix: bucket.seriesPrefix,
      chapterCount: bucket.chapters.size,
      panelCount: bucket.panelCount,
      totalBytes: bucket.totalBytes,
      blobBytes: bucket.blobBytes,
      latestUpdatedAt: bucket.latestUpdatedAt,
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes || b.latestUpdatedAt - a.latestUpdatedAt);

  return {
    totalRecords: all.length,
    totalBytes,
    totalBlobBytes,
    totalMetaBytes: Math.max(0, totalBytes - totalBlobBytes),
    evictedBlobRecords,
    series,
  };
}

/**
 * Deletes all cached panel records belonging to `seriesPrefix`.
 */
export async function clearCachedSeries(seriesPrefix, store) {
  const normPrefix = normalizeChapterUrl(seriesPrefix);
  if (!normPrefix) return 0;
  const resolved = resolveCacheStore(store);
  if (typeof resolved.getAll !== 'function') return 0;

  const all = await resolved.getAll();
  let deleted = 0;
  for (const rec of all) {
    if (!rec || !rec.key) continue;
    const chUrl = String(rec.chapterUrl || '');
    const recSeries = deriveSeriesPrefix(chUrl) || chUrl;
    if (
      recSeries === normPrefix ||
      chUrl === normPrefix ||
      chUrl.startsWith(`${normPrefix}/`) ||
      chUrl.startsWith(`${normPrefix}?`)
    ) {
      const ok = await resolved.delete(rec.key);
      if (ok) deleted += 1;
    }
  }
  return deleted;
}
