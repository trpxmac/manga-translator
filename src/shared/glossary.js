/**
 * Persistent per-series glossary keyed by normalized series URL prefix.
 * Stored in `chrome.storage.local` (with memory fallback for Node unit tests).
 */

import { STORAGE_KEYS } from './constants.js';
import { resolveStorageArea } from './storage.js';

const PAGE_MARKER_RE = /^(?:page|p)[-_.]?\d+$/i;
const VIEWER_MARKER_RE = /^viewer$/i;
const CHAPTER_MARKER_RE =
  /^(?:chapter|chap|ch|episode|ep|part|vol|volume|ตอน|ตอนที่)[-_.]?\d+(?:[-_.]\d+)*(?:[-_.].*)?$/i;
const NUMERIC_MARKER_RE = /^\d+(?:\.\d+)?$/;
const READER_VERB_RE =
  /^(?:read|reader|view|viewer|chapter|chap|ch|episode|ep)$/i;
const SERIES_CONTAINER_RE =
  /^(?:manga|series|comic|comics|title|titles|webtoon|webtoons|manhwa|manhua|book|books|novel|novels|work|works)$/i;

function isAllowedHttpUrl(parsed) {
  return (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.origin !== 'null'
  );
}

function cloneValue(value) {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

function createEntryId(source) {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const safe = String(source)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .slice(0, 24);
  return `term_${safe}_${Date.now().toString(36)}`;
}

/**
 * Normalizes a series prefix string (lowercases protocol/host, strips `#hash`,
 * strips trailing `/` on non-root paths).
 */
export function normalizeSeriesPrefix(prefix) {
  if (typeof prefix !== 'string') return '';
  const trimmed = prefix.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (!isAllowedHttpUrl(parsed)) {
      return '';
    }
    parsed.hash = '';
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    }
    if (parsed.pathname === '/' && !parsed.search) {
      return parsed.origin;
    }
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    const noHash = trimmed.split('#')[0];
    return noHash.replace(/\/+$/, '') || noHash;
  }
}

function decodeSegment(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/**
 * Derives a canonical series URL prefix from a manga/manhwa chapter URL.
 * Strips query parameters, hash fragments, optional trailing page/viewer marker,
 * and at most one trailing chapter/reader unit so numeric series IDs such as
 * `/manga/12345/chapter-1` resolve to `/manga/12345` and remain idempotent.
 */
export function deriveSeriesPrefix(pageUrl) {
  if (typeof pageUrl !== 'string') return '';
  const trimmed = pageUrl.trim();
  if (!trimmed) return '';

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }

  if (!isAllowedHttpUrl(parsed)) {
    return '';
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    return parsed.origin;
  }

  // 1. Optional trailing page segment (e.g. /chapter-12/page-2)
  if (PAGE_MARKER_RE.test(decodeSegment(segments[segments.length - 1]))) {
    segments.pop();
  }

  // 1b. Optional trailing /viewer segment (e.g. /ep-123/viewer)
  if (
    segments.length >= 2 &&
    VIEWER_MARKER_RE.test(decodeSegment(segments[segments.length - 1])) &&
    !SERIES_CONTAINER_RE.test(decodeSegment(segments[segments.length - 2]))
  ) {
    segments.pop();
  }

  // 2. At most one trailing chapter / reader marker
  if (segments.length > 0) {
    const last = decodeSegment(segments[segments.length - 1]);
    if (CHAPTER_MARKER_RE.test(last)) {
      segments.pop();
    } else if (NUMERIC_MARKER_RE.test(last)) {
      const prev =
        segments.length >= 2 ? decodeSegment(segments[segments.length - 2]) : '';
      if (READER_VERB_RE.test(prev)) {
        segments.pop(); // numeric chapter/id
        segments.pop(); // reader verb (e.g. /read/123)
      } else if (
        segments.length >= 3 ||
        (segments.length === 2 && !SERIES_CONTAINER_RE.test(prev))
      ) {
        // e.g. /series/foo/12 or /manga/12345/5 -> keep series slug/id intact
        segments.pop();
      }
    }
  }

  return segments.length > 0
    ? `${parsed.origin}/${segments.join('/')}`
    : parsed.origin;
}

function normalizeEntry(raw, fallbackId = null, { generateId = true } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const source = String(raw.source ?? '').trim();
  const target = String(raw.target ?? '').trim();
  if (!source || !target) return null;

  const category = String(raw.category ?? 'term').trim().toLowerCase() || 'term';
  const notes = String(raw.notes ?? '').trim();
  const hasExplicitId = typeof raw.id === 'string' && raw.id.trim().length > 0;
  const id = hasExplicitId
    ? raw.id.trim()
    : fallbackId || (generateId ? createEntryId(source) : undefined);

  return { id, source, target, category, notes };
}

function normalizeEntriesList(entries, { generateId = true } = {}) {
  if (!Array.isArray(entries)) return [];
  const byKey = new Map();
  for (const raw of entries) {
    const norm = normalizeEntry(raw, null, { generateId });
    if (!norm) continue;
    const key = norm.source.toLowerCase();
    // Preserve existing order position if re-updating, latest wins
    if (byKey.has(key)) {
      const prev = byKey.get(key);
      if (!(typeof raw.id === 'string' && raw.id.trim()) && prev.id) {
        norm.id = prev.id;
      }
    }
    byKey.set(key, norm);
  }
  return Array.from(byKey.values());
}

async function readGlossaryMap(storageArea) {
  const area = resolveStorageArea(storageArea);
  const stored = await Promise.resolve(area.get(STORAGE_KEYS.GLOSSARY_MAP));
  const rawMap = stored?.[STORAGE_KEYS.GLOSSARY_MAP];
  const safeMap = Object.create(null);
  if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const key of Object.keys(rawMap)) {
      Object.defineProperty(safeMap, key, {
        value: rawMap[key],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return safeMap;
}

async function writeGlossaryMap(map, storageArea) {
  const area = resolveStorageArea(storageArea);
  await Promise.resolve(area.set({ [STORAGE_KEYS.GLOSSARY_MAP]: map }));
}

function normalizeUrlForPrefixMatch(url) {
  if (typeof url !== 'string') return { full: '', base: '' };
  const trimmed = url.trim();
  if (!trimmed) return { full: '', base: '' };
  try {
    const parsed = new URL(trimmed);
    if (!isAllowedHttpUrl(parsed)) {
      return { full: '', base: '' };
    }
    parsed.hash = '';
    const pathname =
      parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') || '/' : parsed.pathname;
    const base = pathname === '/' ? parsed.origin : `${parsed.origin}${pathname}`;
    const full = parsed.search ? `${base}${parsed.search}` : base;
    return { full, base };
  } catch {
    const noHash = trimmed.split('#')[0].replace(/\/+$/, '');
    const base = noHash.split('?')[0].replace(/\/+$/, '');
    return { full: noHash, base };
  }
}

function prefixMatchesUrl(prefix, urlForms) {
  if (!prefix) return false;
  const hasQuery = prefix.includes('?');
  for (const candidate of [urlForms.full, urlForms.base]) {
    if (!candidate) continue;
    if (
      candidate === prefix ||
      (!hasQuery && (candidate.startsWith(`${prefix}/`) || candidate.startsWith(`${prefix}?`))) ||
      (hasQuery && candidate.startsWith(`${prefix}&`))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Loads the saved glossary for a specific `seriesPrefix`.
 */
export async function getGlossary(seriesPrefix, storageArea) {
  const normPrefix = normalizeSeriesPrefix(seriesPrefix);
  if (!normPrefix) {
    return { seriesPrefix: '', entries: [] };
  }
  const map = await readGlossaryMap(storageArea);
  const saved = Object.hasOwn(map, normPrefix) ? map[normPrefix] : undefined;
  const entries = Array.isArray(saved?.entries)
    ? cloneValue(saved.entries)
    : Array.isArray(saved)
      ? cloneValue(saved)
      : [];
  return {
    seriesPrefix: normPrefix,
    entries: normalizeEntriesList(entries),
  };
}

/**
 * Finds the saved glossary whose normalized `seriesPrefix` is the longest
 * boundary-safe prefix of `pageUrl`. Falls back to `deriveSeriesPrefix(pageUrl)`
 * with an empty entries array if no saved glossary matches.
 */
export async function findMatchingGlossary(pageUrl, storageArea) {
  const urlForms = normalizeUrlForPrefixMatch(pageUrl);
  const map = await readGlossaryMap(storageArea);

  let bestPrefix = '';
  let bestEntries = null;

  for (const [rawPrefix, record] of Object.entries(map)) {
    const normPrefix = normalizeSeriesPrefix(rawPrefix);
    if (!normPrefix) continue;
    if (prefixMatchesUrl(normPrefix, urlForms)) {
      if (normPrefix.length > bestPrefix.length) {
        bestPrefix = normPrefix;
        bestEntries = Array.isArray(record?.entries)
          ? record.entries
          : Array.isArray(record)
            ? record
            : [];
      }
    }
  }

  if (bestPrefix) {
    return {
      seriesPrefix: bestPrefix,
      entries: normalizeEntriesList(cloneValue(bestEntries)),
    };
  }

  return {
    seriesPrefix: deriveSeriesPrefix(pageUrl),
    entries: [],
  };
}

/**
 * Saves the complete glossary entry list for `seriesPrefix`.
 */
export async function saveGlossary(seriesPrefix, entries, storageArea) {
  const normPrefix = normalizeSeriesPrefix(seriesPrefix);
  if (!normPrefix) {
    throw new TypeError('saveGlossary requires a non-empty seriesPrefix');
  }
  const normalized = normalizeEntriesList(entries);
  const map = await readGlossaryMap(storageArea);
  Object.defineProperty(map, normPrefix, {
    value: {
      seriesPrefix: normPrefix,
      entries: normalized,
      updatedAt: Date.now(),
    },
    enumerable: true,
    writable: true,
    configurable: true,
  });
  await writeGlossaryMap(map, storageArea);
  return {
    seriesPrefix: normPrefix,
    entries: cloneValue(normalized),
  };
}

function isStorageAreaLike(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof value.get === 'function' &&
      typeof value.set === 'function',
  );
}

/**
 * Merges `newEntries` into the glossary for `seriesPrefix`.
 * Existing entries are preserved untouched unless `overwrite: true` is passed
 * in options or on an individual entry.
 *
 * Supports both `(prefix, newEntries, storageArea?, options?)` and
 * `(prefix, newEntries, options?)`.
 */
export async function upsertGlossaryEntries(
  seriesPrefix,
  newEntries,
  storageAreaOrOptions,
  maybeOptions,
) {
  let storageArea;
  let options = {};
  if (isStorageAreaLike(storageAreaOrOptions)) {
    storageArea = storageAreaOrOptions;
    options = maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {};
  } else {
    options =
      storageAreaOrOptions && typeof storageAreaOrOptions === 'object'
        ? storageAreaOrOptions
        : {};
    storageArea = maybeOptions && isStorageAreaLike(maybeOptions) ? maybeOptions : undefined;
  }

  const overwriteAll = Boolean(options.overwrite);
  const current = await getGlossary(seriesPrefix, storageArea);
  const byKey = new Map();
  for (const existing of current.entries) {
    byKey.set(existing.source.toLowerCase(), existing);
  }

  const rawIncoming = Array.isArray(newEntries) ? newEntries : [];
  const overwriteKeys = new Set();
  for (const raw of rawIncoming) {
    const check = normalizeEntry(raw, null, { generateId: false });
    if (!check) continue;
    const key = check.source.toLowerCase();
    if (raw.overwrite === true) {
      overwriteKeys.add(key);
    } else {
      overwriteKeys.delete(key);
    }
  }

  const incoming = normalizeEntriesList(rawIncoming, { generateId: false });
  for (const item of incoming) {
    const key = item.source.toLowerCase();
    const existing = byKey.get(key);

    if (existing) {
      const shouldOverwrite = overwriteAll || overwriteKeys.has(key);
      if (!shouldOverwrite) {
        continue; // Preserve manual user edit untouched
      }
      const updated = normalizeEntry(item, existing.id);
      if (updated) {
        byKey.set(key, updated);
      }
    } else {
      const created = normalizeEntry(item);
      if (created) {
        byKey.set(key, created);
      }
    }
  }

  return await saveGlossary(current.seriesPrefix, Array.from(byKey.values()), storageArea);
}

/**
 * Lists all saved series glossaries.
 */
export async function listGlossaries(storageArea) {
  const map = await readGlossaryMap(storageArea);
  const list = [];
  for (const [rawPrefix, record] of Object.entries(map)) {
    const normPrefix = normalizeSeriesPrefix(rawPrefix);
    if (!normPrefix) continue;
    const entries = Array.isArray(record?.entries) ? record.entries : [];
    list.push({
      seriesPrefix: normPrefix,
      entries: normalizeEntriesList(cloneValue(entries)),
      updatedAt: Number.isFinite(record?.updatedAt) ? record.updatedAt : 0,
    });
  }
  return list;
}

/**
 * Deletes a saved series glossary by prefix.
 */
export async function deleteGlossary(seriesPrefix, storageArea) {
  const normPrefix = normalizeSeriesPrefix(seriesPrefix);
  if (!normPrefix) return false;
  const map = await readGlossaryMap(storageArea);
  if (!Object.hasOwn(map, normPrefix)) return false;
  delete map[normPrefix];
  await writeGlossaryMap(map, storageArea);
  return true;
}

/**
 * Exports all (or one series') saved glossaries as formatted JSON.
 */
export async function exportGlossariesJson(storageArea, { seriesPrefix = '' } = {}) {
  const normFilter = normalizeSeriesPrefix(seriesPrefix);
  let glossaries;
  if (normFilter) {
    const single = await getGlossary(normFilter, storageArea);
    glossaries = single.entries.length > 0 ? [single] : [];
  } else {
    glossaries = await listGlossaries(storageArea);
  }

  return JSON.stringify(
    {
      format: 'thai-manga-translator-glossary',
      version: 1,
      exportedAt: new Date().toISOString(),
      glossaries: glossaries.map((g) => ({
        seriesPrefix: g.seriesPrefix,
        entries: g.entries.map((e) => ({
          source: e.source,
          target: e.target,
          category: e.category || 'term',
          notes: e.notes || '',
        })),
      })),
    },
    null,
    2,
  );
}

/**
 * Imports glossaries from a JSON string or parsed payload into storage.
 * Supports bundle `{ glossaries: [...] }`, single `{ seriesPrefix, entries }`,
 * or plain entry array `[...]` (when `fallbackSeriesPrefix` is provided).
 */
export async function importGlossariesJson(
  jsonInput,
  storageArea,
  { overwrite = false, fallbackSeriesPrefix = '' } = {},
) {
  let parsed = jsonInput;
  if (typeof jsonInput === 'string') {
    try {
      parsed = JSON.parse(jsonInput);
    } catch {
      throw new TypeError('ไฟล์คลังคำศัพท์ไม่ใช่รูปแบบ JSON ที่ถูกต้อง');
    }
  }

  let itemsToImport = [];
  if (Array.isArray(parsed)) {
    const normFallback = normalizeSeriesPrefix(fallbackSeriesPrefix);
    if (!normFallback) {
      throw new TypeError('กรุณาระบุ Series URL Prefix ก่อนนำเข้าไฟล์คำศัพท์แบบรายการเดี่ยว');
    }
    itemsToImport = [{ seriesPrefix: normFallback, entries: parsed }];
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.glossaries)) {
      itemsToImport = parsed.glossaries;
    } else if (Array.isArray(parsed.entries)) {
      const targetPrefix =
        normalizeSeriesPrefix(parsed.seriesPrefix || fallbackSeriesPrefix);
      if (!targetPrefix) {
        throw new TypeError('ไม่พบ seriesPrefix ในไฟล์คลังคำศัพท์');
      }
      itemsToImport = [{ seriesPrefix: targetPrefix, entries: parsed.entries }];
    } else {
      throw new TypeError('รูปแบบข้อมูลคลังคำศัพท์ไม่ถูกต้อง');
    }
  } else {
    throw new TypeError('รูปแบบข้อมูลคลังคำศัพท์ไม่ถูกต้อง');
  }

  let importedSeriesCount = 0;
  let importedEntryCount = 0;
  const seriesPrefixes = [];

  for (const item of itemsToImport) {
    if (!item || typeof item !== 'object') continue;
    const normPrefix = normalizeSeriesPrefix(item.seriesPrefix || fallbackSeriesPrefix);
    const rawEntries = Array.isArray(item.entries) ? item.entries : [];
    const validIncoming = normalizeEntriesList(rawEntries, { generateId: false });
    if (!normPrefix || validIncoming.length === 0) continue;

    await upsertGlossaryEntries(normPrefix, validIncoming, storageArea, { overwrite });
    importedSeriesCount += 1;
    importedEntryCount += validIncoming.length;
    seriesPrefixes.push(normPrefix);
  }

  return {
    importedSeriesCount,
    importedEntryCount,
    seriesPrefixes,
  };
}
