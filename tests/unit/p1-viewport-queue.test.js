import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeViewportPriorityIndices,
  releaseOffscreenPanelMemory,
  shouldAbortOnTabEvent,
} from '../../src/shared/viewportQueue.js';

describe('P1 Viewport Queue, Tab-Abort & Offscreen Memory Release', () => {
  it('prioritizes visible panels first followed by prefetchAhead, excluding completed/failed/inFlight', () => {
    const order = computeViewportPriorityIndices({
      totalPanels: 10,
      visibleIndices: [3, 2, 2],
      completedSet: new Set([2]),
      failedSet: new Set([4]),
      inFlightSet: new Set([5]),
      prefetchAhead: 3,
    });
    // Visible: [2, 3] + prefetch [4, 5, 6] -> excluding 2 (completed), 4 (failed), 5 (inFlight) -> [3, 6]
    assert.deepEqual(order, [3, 6]);
  });

  it('falls back to [0..prefetchAhead] when visibleIndices is empty and clamps to totalPanels - 1', () => {
    assert.deepEqual(
      computeViewportPriorityIndices({
        totalPanels: 3,
        visibleIndices: [],
        prefetchAhead: 5,
      }),
      [0, 1, 2],
    );
    assert.deepEqual(
      computeViewportPriorityIndices({
        totalPanels: 8,
        visibleIndices: [],
        prefetchAhead: 2,
      }),
      [0, 1, 2],
    );
  });

  it('aborts on tab close or chapter URL navigation while ignoring hash-only changes and other tabs', () => {
    assert.equal(
      shouldAbortOnTabEvent({
        trackedTabId: 42,
        trackedChapterUrl: 'https://manga.test/series/a/ch-1',
        eventType: 'removed',
        tabId: 42,
      }),
      true,
    );
    assert.equal(
      shouldAbortOnTabEvent({
        trackedTabId: 42,
        trackedChapterUrl: 'https://manga.test/series/a/ch-1',
        eventType: 'updated',
        tabId: 42,
        newUrl: 'https://manga.test/series/a/ch-2',
      }),
      true,
    );
    // Hash-only navigation must NOT abort
    assert.equal(
      shouldAbortOnTabEvent({
        trackedTabId: 42,
        trackedChapterUrl: 'https://manga.test/series/a/ch-1',
        eventType: 'updated',
        tabId: 42,
        newUrl: 'https://manga.test/series/a/ch-1#panel-5',
      }),
      false,
    );
    // Different tab must NOT abort
    assert.equal(
      shouldAbortOnTabEvent({
        trackedTabId: 42,
        trackedChapterUrl: 'https://manga.test/series/a/ch-1',
        eventType: 'removed',
        tabId: 99,
      }),
      false,
    );
  });

  it('releases duplicate translatedCanvas and far-offscreen originalImage while preserving metadata', () => {
    const panelStates = Array.from({ length: 16 }, (_, idx) => ({
      index: idx,
      regions: [{ box: [0, 0, 100, 100], thaiText: `ข้อความ ${idx}` }],
      cacheKey: `key-${idx}`,
      translatedCanvas: { width: 800, height: 1200 },
      originalImage: { naturalWidth: 800, naturalHeight: 1200 },
    }));

    const res = releaseOffscreenPanelMemory(panelStates, [14, 15], {
      keepRadius: 4,
      overlayInPage: true,
    });

    assert.equal(res.releasedCanvases, 16);
    assert.equal(res.releasedImages, 10); // indices 0..9 outside [10..15]
    assert.equal(panelStates[0].translatedCanvas, null);
    assert.equal(panelStates[0].originalImage, null);
    assert.equal(panelStates[0].regions[0].thaiText, 'ข้อความ 0');
    assert.ok(panelStates[14].originalImage !== null);
    assert.ok(panelStates[10].originalImage !== null);
  });
});
