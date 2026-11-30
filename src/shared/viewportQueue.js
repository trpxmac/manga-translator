/**
 * Viewport-first translation priority queue, tab-navigation abort predicate,
 * and off-screen bitmap/canvas memory releaser (Phase 1: P1 & P17).
 */

import { normalizeChapterUrl } from './cache.js';

function toSet(value) {
  if (value instanceof Set) return value;
  if (Array.isArray(value)) return new Set(value);
  return new Set();
}

/**
 * Computes ordered pending panel indices prioritizing currently visible panels
 * followed by `prefetchAhead` panels immediately after the viewport.
 */
export function computeViewportPriorityIndices({
  totalPanels = 0,
  visibleIndices = [],
  completedSet,
  failedSet,
  inFlightSet,
  prefetchAhead = 3,
} = {}) {
  const total = Math.max(0, Math.floor(Number(totalPanels) || 0));
  if (total === 0) return [];

  const done = toSet(completedSet);
  const failed = toSet(failedSet);
  const inFlight = toSet(inFlightSet);
  const prefetch = Math.max(0, Number.isFinite(prefetchAhead) ? Math.floor(prefetchAhead) : 3);

  const cleanVisible = Array.from(
    new Set(
      (Array.isArray(visibleIndices) ? visibleIndices : [])
        .map((idx) => Math.floor(Number(idx)))
        .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < total),
    ),
  ).sort((a, b) => a - b);

  const candidateOrder = [];
  if (cleanVisible.length > 0) {
    for (const idx of cleanVisible) {
      candidateOrder.push(idx);
    }
    const maxVisible = cleanVisible[cleanVisible.length - 1];
    const endPrefetch = Math.min(total - 1, maxVisible + prefetch);
    for (let idx = maxVisible + 1; idx <= endPrefetch; idx += 1) {
      candidateOrder.push(idx);
    }
  } else {
    const endInitial = Math.min(total - 1, prefetch);
    for (let idx = 0; idx <= endInitial; idx += 1) {
      candidateOrder.push(idx);
    }
  }

  const seen = new Set();
  const result = [];
  for (const idx of candidateOrder) {
    if (seen.has(idx)) continue;
    seen.add(idx);
    if (done.has(idx) || failed.has(idx) || inFlight.has(idx)) continue;
    result.push(idx);
  }
  return result;
}

/**
 * Returns true if a tab close or URL navigation away from `trackedChapterUrl`
 * should abort the active chapter translation queue. Hash-only changes do not abort.
 */
export function shouldAbortOnTabEvent({
  trackedTabId,
  trackedChapterUrl = '',
  eventType = '',
  tabId,
  newUrl = '',
} = {}) {
  if (!Number.isInteger(trackedTabId) || tabId !== trackedTabId) {
    return false;
  }
  if (eventType === 'removed') {
    return true;
  }
  if (eventType === 'updated') {
    if (typeof newUrl !== 'string' || !newUrl.trim()) {
      return false;
    }
    const normNew = normalizeChapterUrl(newUrl);
    const normTracked = normalizeChapterUrl(trackedChapterUrl);
    return Boolean(normNew && normTracked && normNew !== normTracked);
  }
  return false;
}

/**
 * Releases duplicate `translatedCanvas` buffers when In-Page Overlay is active,
 * and drops far-offscreen `originalImage` references on long chapters while
 * preserving lightweight region & cache metadata.
 */
export function releaseOffscreenPanelMemory(
  panelStates,
  activeIndices = [],
  { keepRadius = 6, overlayInPage = false } = {},
) {
  if (!Array.isArray(panelStates) || panelStates.length === 0) {
    return { releasedCanvases: 0, releasedImages: 0 };
  }

  let releasedCanvases = 0;
  let releasedImages = 0;

  if (overlayInPage) {
    for (const state of panelStates) {
      if (!state || !state.translatedCanvas) continue;
      try {
        state.translatedCanvas.width = 0;
        state.translatedCanvas.height = 0;
      } catch {
        // Ignore non-resizable mock canvases
      }
      state.translatedCanvas = null;
      releasedCanvases += 1;
    }
  }

  const validActive = (Array.isArray(activeIndices) ? activeIndices : [])
    .map((idx) => Math.floor(Number(idx)))
    .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < panelStates.length);

  if (validActive.length > 0 && panelStates.length > keepRadius * 2) {
    const minKeep = Math.min(...validActive) - keepRadius;
    const maxKeep = Math.max(...validActive) + keepRadius;

    for (let i = 0; i < panelStates.length; i += 1) {
      if (i >= minKeep && i <= maxKeep) continue;
      const state = panelStates[i];
      if (!state || !state.originalImage) continue;
      state.originalImage = null;
      releasedImages += 1;
    }
  }

  return { releasedCanvases, releasedImages };
}
