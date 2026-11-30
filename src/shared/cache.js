/**
 * Local chapter/panel translation & image cache backed by IndexedDB
 * (`manga_translator_cache`) in browser/extension contexts and an injectable
 * in-memory adapter for Node.js unit tests.
 */

const DB_NAME = 'manga_translator_cache';
const STORE_NAME = 'panels';
const DB_VERSION = 1;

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
 * Stores a translated panel entry in cache. Computes `key` if omitted using
 * `{ chapterUrl, panelKey, settingsHash }`.
 */
export async function setCachedPanel(entry, store) {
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

  const record = {
    ...entry,
    key,
    chapterUrl,
    panelKey,
    settingsHash,
    regions: Array.isArray(entry.regions) ? cloneRecord(entry.regions) : [],
    originalWidth: Number.isFinite(entry.originalWidth) ? entry.originalWidth : 0,
    originalHeight: Number.isFinite(entry.originalHeight) ? entry.originalHeight : 0,
    updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
  };

  const resolved = resolveCacheStore(store);
  return await resolved.set(record);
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
