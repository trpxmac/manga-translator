/**
 * Settings persistence over `chrome.storage.local` with an injectable
 * in-memory fallback for Node.js unit tests.
 */

import {
  DEFAULT_SETTINGS,
  FONT_SIZE_PRESETS,
  SETTING_BOUNDS,
  STORAGE_KEYS,
  THEATER_WIDTH_PRESETS,
  normalizeBaseUrl,
  normalizeJpegQuality,
  normalizeMaxApiWidth,
  normalizeProvider,
  normalizeStyleMode,
} from './constants.js';

function cloneValue(value) {
  if (value === undefined) return undefined;
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Creates an in-memory storage adapter compatible with `chrome.storage.local`
 * Promise-based `get`, `set`, `remove`, and `clear` APIs.
 */
export function createMemoryStorageArea(initial = {}) {
  const store = new Map();
  if (isPlainObject(initial)) {
    for (const [k, v] of Object.entries(initial)) {
      store.set(k, cloneValue(v));
    }
  }

  return {
    async get(keys = null) {
      if (keys === null || keys === undefined) {
        const result = {};
        for (const [k, v] of store.entries()) {
          result[k] = cloneValue(v);
        }
        return result;
      }
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: cloneValue(store.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const result = {};
        for (const k of keys) {
          if (typeof k === 'string' && store.has(k)) {
            result[k] = cloneValue(store.get(k));
          }
        }
        return result;
      }
      if (isPlainObject(keys)) {
        const result = {};
        for (const [k, fallback] of Object.entries(keys)) {
          result[k] = store.has(k) ? cloneValue(store.get(k)) : cloneValue(fallback);
        }
        return result;
      }
      throw new TypeError('Invalid keys passed to storageArea.get');
    },

    async set(items) {
      if (!isPlainObject(items)) {
        throw new TypeError('storageArea.set requires a plain object');
      }
      for (const [k, v] of Object.entries(items)) {
        store.set(k, cloneValue(v));
      }
    },

    async remove(keys) {
      const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : [];
      for (const k of list) {
        store.delete(k);
      }
    },

    async clear() {
      store.clear();
    },
  };
}

const defaultMemoryStorage = createMemoryStorageArea();

/**
 * Resolves the storage area to use: explicit argument -> `chrome.storage.local`
 * -> module-level in-memory fallback (Node tests).
 */
export function resolveStorageArea(storageArea) {
  if (storageArea && typeof storageArea.get === 'function' && typeof storageArea.set === 'function') {
    return storageArea;
  }
  if (typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.storage?.local) {
    return globalThis.chrome.storage.local;
  }
  return defaultMemoryStorage;
}

function clampFontScale(raw) {
  const clamped = Math.min(
    SETTING_BOUNDS.maxFontScale,
    Math.max(SETTING_BOUNDS.minFontScale, raw),
  );
  return Math.round(clamped * 100) / 100;
}

function presetForFontScale(scale) {
  for (const [preset, presetScale] of Object.entries(FONT_SIZE_PRESETS)) {
    if (Math.abs(scale - presetScale) <= 0.001) {
      return { fontSize: preset, fontScale: presetScale };
    }
  }
  return { fontSize: 'custom', fontScale: scale };
}

function normalizeFontSizing(candidate, base, partial = null) {
  const sourceForCheck = partial ?? candidate;
  const hasFontSizeInPartial =
    sourceForCheck.fontSize !== undefined && sourceForCheck.fontSize !== null;
  const rawFontScale = Number(sourceForCheck.fontScale);
  const hasFontScaleInPartial =
    sourceForCheck.fontScale !== undefined &&
    sourceForCheck.fontScale !== null &&
    sourceForCheck.fontScale !== '' &&
    Number.isFinite(rawFontScale);

  const fontSizeChanged =
    hasFontSizeInPartial &&
    typeof sourceForCheck.fontSize === 'string' &&
    Object.hasOwn(FONT_SIZE_PRESETS, sourceForCheck.fontSize.trim().toLowerCase()) &&
    sourceForCheck.fontSize.trim().toLowerCase() !== base.fontSize;

  const fontScaleChanged =
    hasFontScaleInPartial &&
    Math.abs(clampFontScale(rawFontScale) - base.fontScale) > 0.001;

  if (fontSizeChanged && !fontScaleChanged) {
    const key = sourceForCheck.fontSize.trim().toLowerCase();
    return { fontSize: key, fontScale: FONT_SIZE_PRESETS[key] };
  }

  if (fontScaleChanged) {
    return presetForFontScale(clampFontScale(rawFontScale));
  }

  if (
    hasFontSizeInPartial &&
    typeof sourceForCheck.fontSize === 'string' &&
    Object.hasOwn(FONT_SIZE_PRESETS, sourceForCheck.fontSize.trim().toLowerCase()) &&
    !hasFontScaleInPartial
  ) {
    const key = sourceForCheck.fontSize.trim().toLowerCase();
    return { fontSize: key, fontScale: FONT_SIZE_PRESETS[key] };
  }

  if (hasFontScaleInPartial) {
    return presetForFontScale(clampFontScale(rawFontScale));
  }

  // Fallback for initial normalization from stored object
  const storedSize =
    typeof candidate.fontSize === 'string' ? candidate.fontSize.trim().toLowerCase() : '';
  if (Object.hasOwn(FONT_SIZE_PRESETS, storedSize)) {
    return { fontSize: storedSize, fontScale: FONT_SIZE_PRESETS[storedSize] };
  }
  return { fontSize: base.fontSize, fontScale: base.fontScale };
}

function normalizeClampedInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.round(Math.min(max, Math.max(min, num)));
}

function normalizeSiteHostnameList(value, fallback = DEFAULT_SETTINGS.autoTranslateSites) {
  if (value === undefined) {
    return Array.isArray(fallback) ? [...fallback] : [];
  }
  if (!Array.isArray(value)) {
    return Array.isArray(fallback) ? [...fallback] : [];
  }
  const set = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let host = '';
    try {
      const parsed = trimmed.includes('://')
        ? new URL(trimmed)
        : new URL(`https://${trimmed}`);
      if (parsed.hostname) {
        host = parsed.hostname.toLowerCase();
      }
    } catch {
      host = trimmed.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9.-]+/g, '');
    }
    if (host) set.add(host);
  }
  return Array.from(set).sort();
}

function normalizeTheaterWidth(value, fallback = DEFAULT_SETTINGS.theaterWidth) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return THEATER_WIDTH_PRESETS.includes(trimmed) ? trimmed : fallback;
}

/**
 * Normalizes and validates a settings object against `base`.
 */
export function normalizeSettings(candidate = {}, base = DEFAULT_SETTINGS, partial = null) {
  const input = isPlainObject(candidate) ? candidate : {};
  const fallback = isPlainObject(base) ? base : DEFAULT_SETTINGS;

  const provider = normalizeProvider(input.provider, fallback.provider);
  const styleMode = normalizeStyleMode(input.styleMode, fallback.styleMode);
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : fallback.apiKey;
  const baseUrl = normalizeBaseUrl(input.baseUrl, fallback.baseUrl);
  const model =
    typeof input.model === 'string' && input.model.trim()
      ? input.model.trim()
      : fallback.model;
  const skipSfx =
    input.skipSfx === undefined ? fallback.skipSfx : Boolean(input.skipSfx);
  const overlayInPage =
    input.overlayInPage === undefined ? fallback.overlayInPage : Boolean(input.overlayInPage);
  const sliceTallPanels =
    input.sliceTallPanels === undefined
      ? fallback.sliceTallPanels
      : Boolean(input.sliceTallPanels);
  const viewportFirst =
    input.viewportFirst === undefined ? fallback.viewportFirst : Boolean(input.viewportFirst);
  const prefetchAhead = normalizeClampedInt(
    input.prefetchAhead,
    fallback.prefetchAhead,
    SETTING_BOUNDS.minPrefetchAhead,
    SETTING_BOUNDS.maxPrefetchAhead,
  );
  const theaterMode =
    input.theaterMode === undefined ? fallback.theaterMode : Boolean(input.theaterMode);
  const theaterWidth = normalizeTheaterWidth(input.theaterWidth, fallback.theaterWidth);
  const smartBatching =
    input.smartBatching === undefined ? fallback.smartBatching : Boolean(input.smartBatching);
  const maxCacheMb = normalizeClampedInt(
    input.maxCacheMb,
    fallback.maxCacheMb,
    SETTING_BOUNDS.minMaxCacheMb,
    SETTING_BOUNDS.maxMaxCacheMb,
  );
  const autoTranslateSites = normalizeSiteHostnameList(
    input.autoTranslateSites,
    fallback.autoTranslateSites,
  );
  const autoScrollSpeed = normalizeClampedInt(
    input.autoScrollSpeed,
    fallback.autoScrollSpeed,
    SETTING_BOUNDS.minAutoScrollSpeed,
    SETTING_BOUNDS.maxAutoScrollSpeed,
  );
  const nightDimmer = normalizeClampedInt(
    input.nightDimmer,
    fallback.nightDimmer,
    SETTING_BOUNDS.minNightDimmer,
    SETTING_BOUNDS.maxNightDimmer,
  );
  const warmPaper =
    input.warmPaper === undefined ? Boolean(fallback.warmPaper) : Boolean(input.warmPaper);
  const hideClutter =
    input.hideClutter === undefined ? Boolean(fallback.hideClutter) : Boolean(input.hideClutter);
  const preApiFilter =
    input.preApiFilter === undefined ? Boolean(fallback.preApiFilter) : Boolean(input.preApiFilter);
  const enhanceApiImage =
    input.enhanceApiImage === undefined
      ? Boolean(fallback.enhanceApiImage)
      : Boolean(input.enhanceApiImage);
  const dailyQuotaLimit = normalizeClampedInt(
    input.dailyQuotaLimit,
    fallback.dailyQuotaLimit,
    SETTING_BOUNDS.minDailyQuotaLimit,
    SETTING_BOUNDS.maxDailyQuotaLimit,
  );
  const advancedLocalDetector =
    input.advancedLocalDetector === undefined
      ? Boolean(fallback.advancedLocalDetector)
      : Boolean(input.advancedLocalDetector);
  const fallbackModel =
    typeof input.fallbackModel === 'string'
      ? input.fallbackModel.trim()
      : String(fallback.fallbackModel ?? '').trim();
  const dhashCache =
    input.dhashCache === undefined ? Boolean(fallback.dhashCache) : Boolean(input.dhashCache);
  const { fontSize, fontScale } = normalizeFontSizing(input, fallback, partial);
  const maxApiWidth = normalizeMaxApiWidth(input.maxApiWidth, fallback.maxApiWidth);
  const jpegQuality = normalizeJpegQuality(input.jpegQuality, fallback.jpegQuality);

  return {
    provider,
    apiKey,
    baseUrl,
    model,
    styleMode,
    skipSfx,
    overlayInPage,
    sliceTallPanels,
    viewportFirst,
    prefetchAhead,
    theaterMode,
    theaterWidth,
    smartBatching,
    maxCacheMb,
    autoTranslateSites,
    autoScrollSpeed,
    nightDimmer,
    warmPaper,
    hideClutter,
    preApiFilter,
    enhanceApiImage,
    dailyQuotaLimit,
    advancedLocalDetector,
    fallbackModel,
    dhashCache,
    fontSize,
    fontScale,
    maxApiWidth,
    jpegQuality,
  };
}

/**
 * Loads settings from storage merged with `DEFAULT_SETTINGS`.
 */
export async function getSettings(storageArea) {
  const area = resolveStorageArea(storageArea);
  const stored = await Promise.resolve(area.get(STORAGE_KEYS.SETTINGS));
  const rawSettings = stored?.[STORAGE_KEYS.SETTINGS];
  return normalizeSettings(rawSettings || {}, DEFAULT_SETTINGS);
}

/**
 * Validates and persists partial settings updates, returning the resulting
 * full normalized settings object.
 */
export async function saveSettings(partial, storageArea) {
  if (!isPlainObject(partial)) {
    throw new TypeError('saveSettings requires a plain object');
  }
  const area = resolveStorageArea(storageArea);
  const current = await getSettings(area);
  const merged = { ...current, ...partial };
  const next = normalizeSettings(merged, current, partial);
  await Promise.resolve(area.set({ [STORAGE_KEYS.SETTINGS]: next }));
  return { ...next };
}
