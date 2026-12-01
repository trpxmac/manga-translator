/**
 * Daily Free-Tier Quota & Average Speed Meter (P18):
 * Persists daily Vision AI API usage, cache/skip savings, and average latency
 * per panel/call in `chrome.storage.local` (with in-memory adapter for Node).
 */

import { SETTING_BOUNDS, STORAGE_KEYS } from './constants.js';
import { resolveStorageArea } from './storage.js';

export function getLocalDateKey(now = Date.now()) {
  const d = new Date(now);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function createEmptyQuotaStats(dateKey = getLocalDateKey()) {
  return {
    dateKey: String(dateKey || getLocalDateKey()),
    apiCalls: 0,
    panelsTranslated: 0,
    cacheHits: 0,
    dhashHits: 0,
    skippedPanels: 0,
    totalDurationMs: 0,
    timedSamples: 0,
    avgMsPerCall: 0,
    lastUpdatedAt: 0,
  };
}

function normalizeQuotaStats(raw, expectedDateKey) {
  const empty = createEmptyQuotaStats(expectedDateKey);
  if (!raw || typeof raw !== 'object' || raw.dateKey !== expectedDateKey) {
    return empty;
  }
  const nonNegInt = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const totalDurationMs = nonNegInt(raw.totalDurationMs);
  const timedSamples = nonNegInt(raw.timedSamples);
  return {
    dateKey: expectedDateKey,
    apiCalls: nonNegInt(raw.apiCalls),
    panelsTranslated: nonNegInt(raw.panelsTranslated),
    cacheHits: nonNegInt(raw.cacheHits),
    dhashHits: nonNegInt(raw.dhashHits),
    skippedPanels: nonNegInt(raw.skippedPanels),
    totalDurationMs,
    timedSamples,
    avgMsPerCall: timedSamples > 0 ? Math.round(totalDurationMs / timedSamples) : 0,
    lastUpdatedAt: nonNegInt(raw.lastUpdatedAt),
  };
}

export async function getDailyQuotaStats(storageArea, now = Date.now()) {
  const dateKey = getLocalDateKey(now);
  const area = resolveStorageArea(storageArea);
  const stored = await Promise.resolve(area.get(STORAGE_KEYS.QUOTA_STATS));
  return normalizeQuotaStats(stored?.[STORAGE_KEYS.QUOTA_STATS], dateKey);
}

export async function recordQuotaEvent(
  {
    apiCalls = 0,
    panelsTranslated = 0,
    cacheHits = 0,
    dhashHits = 0,
    skippedPanels = 0,
    durationMs = 0,
  } = {},
  storageArea,
  now = Date.now(),
) {
  const dateKey = getLocalDateKey(now);
  const area = resolveStorageArea(storageArea);
  const current = await getDailyQuotaStats(area, now);

  const pos = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const addApiCalls = pos(apiCalls);
  const addPanels = pos(panelsTranslated);
  const addCacheHits = pos(cacheHits);
  const addDhashHits = pos(dhashHits);
  const addSkipped = pos(skippedPanels);
  const addDuration = pos(durationMs);

  const next = {
    ...current,
    dateKey,
    apiCalls: current.apiCalls + addApiCalls,
    panelsTranslated: current.panelsTranslated + addPanels,
    cacheHits: current.cacheHits + addCacheHits,
    dhashHits: current.dhashHits + addDhashHits,
    skippedPanels: current.skippedPanels + addSkipped,
    totalDurationMs: current.totalDurationMs + addDuration,
    timedSamples: current.timedSamples + (addDuration > 0 ? Math.max(1, addPanels || addApiCalls) : 0),
    lastUpdatedAt: Number.isFinite(now) ? Math.round(now) : Date.now(),
  };

  next.avgMsPerCall =
    next.timedSamples > 0 ? Math.round(next.totalDurationMs / next.timedSamples) : 0;

  await Promise.resolve(area.set({ [STORAGE_KEYS.QUOTA_STATS]: next }));
  return next;
}

export async function resetDailyQuotaStats(storageArea, now = Date.now()) {
  const area = resolveStorageArea(storageArea);
  const empty = createEmptyQuotaStats(getLocalDateKey(now));
  await Promise.resolve(area.set({ [STORAGE_KEYS.QUOTA_STATS]: empty }));
  return empty;
}

export function formatQuotaSummary(stats = createEmptyQuotaStats(), dailyLimit = 250) {
  const safeLimit = Number.isFinite(Number(dailyLimit))
    ? Math.max(SETTING_BOUNDS.minDailyQuotaLimit, Math.round(Number(dailyLimit)))
    : 250;
  const apiCalls = Number(stats?.apiCalls) || 0;
  const panelsTranslated = Number(stats?.panelsTranslated) || 0;
  const cacheHits = Number(stats?.cacheHits) || 0;
  const skippedPanels = Number(stats?.skippedPanels) || 0;
  const avgMs = Number(stats?.avgMsPerCall) || 0;
  const avgText = avgMs > 0 ? `${(avgMs / 1000).toFixed(1)} วิ/รูป` : '— วิ/รูป';
  return `วันนี้: ${apiCalls} / ${safeLimit} API (แปล ${panelsTranslated} • แคช ${cacheHits} • ข้าม ${skippedPanels}) • เฉลี่ย ${avgText}`;
}
