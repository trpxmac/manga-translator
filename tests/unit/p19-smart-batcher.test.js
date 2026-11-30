import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  planPanelBatches,
  splitBatchRegionsToPanels,
  stitchPanelsForBatch,
} from '../../src/ai/batcher.js';
import { translatePanelBatch } from '../../src/ai/translator.js';
import { createMemoryCacheStore } from '../../src/shared/cache.js';
import { createMemoryStorageArea } from '../../src/shared/storage.js';

describe('P19 Smart Panel Batching', () => {
  it('groups 2-3 contiguous short panels and leaves tall or isolated panels single', () => {
    const panels = [
      { index: 0, width: 800, height: 600 },
      { index: 1, width: 800, height: 600 },
      { index: 2, width: 800, height: 600 },
      { index: 3, width: 800, height: 1800 }, // tall -> single
      { index: 4, width: 800, height: 550 },
      { index: 5, width: 800, height: 550 },
    ];

    const batches = planPanelBatches(panels);
    assert.equal(batches.length, 3);
    assert.equal(batches[0].isBatched, true);
    assert.deepEqual(batches[0].panels.map((p) => p.index), [0, 1, 2]);
    assert.equal(batches[1].isBatched, false);
    assert.deepEqual(batches[1].panels.map((p) => p.index), [3]);
    assert.equal(batches[2].isBatched, true);
    assert.deepEqual(batches[2].panels.map((p) => p.index), [4, 5]);
  });

  it('does not merge across non-contiguous panel indices', () => {
    const panels = [
      { index: 0, width: 800, height: 600 },
      { index: 2, width: 800, height: 600 },
    ];
    const batches = planPanelBatches(panels);
    assert.equal(batches.length, 2);
    assert.equal(batches[0].isBatched, false);
    assert.equal(batches[1].isBatched, false);
  });

  it('splits stitched regions back to per-panel local 0..1000 boxes and discards separator noise', () => {
    const batchMeta = {
      width: 800,
      height: 1216,
      segments: [
        { panelIndex: 0, xOffset: 0, yOffset: 0, scaledWidth: 800, scaledHeight: 600, origWidth: 800, origHeight: 600 },
        { panelIndex: 1, xOffset: 0, yOffset: 616, scaledWidth: 800, scaledHeight: 600, origWidth: 800, origHeight: 600 },
      ],
    };

    // Panel 0 box: y=60..240 of 1216 -> [49, 100, 197, 500]
    // Separator-only box: y=602..614 of 1216 -> [495, 100, 505, 500]
    // Panel 1 box: y=736..916 of 1216 -> [605, 200, 753, 800]
    const regions = [
      { box: [49, 100, 197, 500], type: 'dialogue', sourceText: 'A', thaiText: 'ข้อความแรก', backgroundType: 'solid' },
      { box: [495, 100, 505, 500], type: 'dialogue', sourceText: 'SEP', thaiText: 'เส้นคั่น', backgroundType: 'solid' },
      { box: [605, 200, 753, 800], type: 'dialogue', sourceText: 'B', thaiText: 'ข้อความสอง', backgroundType: 'solid' },
    ];

    const mapped = splitBatchRegionsToPanels(regions, batchMeta);
    const p0 = mapped.get(0);
    const p1 = mapped.get(1);

    assert.equal(p0.length, 1);
    assert.equal(p0[0].thaiText, 'ข้อความแรก');
    assert.ok(p0[0].box[0] >= 95 && p0[0].box[0] <= 105);
    assert.ok(p0[0].box[2] >= 395 && p0[0].box[2] <= 405);

    assert.equal(p1.length, 1);
    assert.equal(p1[0].thaiText, 'ข้อความสอง');
    assert.ok(p1[0].box[0] >= 195 && p1[0].box[0] <= 205);
    assert.ok(p1[0].box[2] >= 495 && p1[0].box[2] <= 505);
  });

  it('translatePanelBatch invokes provider once for 2 uncached panels and caches both individually', async () => {
    const cacheStore = createMemoryCacheStore();
    const storageArea = createMemoryStorageArea();
    let apiCalls = 0;

    const fakeStitch = async (items) => {
      return stitchPanelsForBatch(items, {
        encoder: async () => new Uint8Array([1, 2, 3, 4]),
      });
    };

    const fakeFetch = async () => {
      apiCalls += 1;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      regions: [
                        { box: [100, 100, 250, 700], type: 'dialogue', sourceText: 'One', thaiText: 'หนึ่ง', backgroundType: 'solid' },
                        { box: [700, 100, 850, 700], type: 'dialogue', sourceText: 'Two', thaiText: 'สอง', backgroundType: 'solid' },
                      ],
                      glossaryUpdates: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const items = [
      { panelIndex: 0, panelKey: 'p0', imageInput: { width: 800, height: 600 } },
      { panelIndex: 1, panelKey: 'p1', imageInput: { width: 800, height: 600 } },
    ];

    const first = await translatePanelBatch({
      chapterUrl: 'https://manga.test/series/batch/chapter-1',
      items,
      settings: { provider: 'gemini', apiKey: 'batch-key', model: 'gemini-2.5-flash' },
      cacheStore,
      storageArea,
      stitchFn: fakeStitch,
      fetchFn: fakeFetch,
    });

    assert.equal(apiCalls, 1);
    assert.equal(first.length, 2);
    assert.equal(first[0].regions[0].thaiText, 'หนึ่ง');
    assert.equal(first[1].regions[0].thaiText, 'สอง');
    assert.equal(first[0].fromCache, false);

    // Second run must hit individual panel caches with 0 API calls
    const second = await translatePanelBatch({
      chapterUrl: 'https://manga.test/series/batch/chapter-1',
      items,
      settings: { provider: 'gemini', apiKey: 'batch-key', model: 'gemini-2.5-flash' },
      cacheStore,
      storageArea,
      stitchFn: fakeStitch,
      fetchFn: fakeFetch,
    });

    assert.equal(apiCalls, 1);
    assert.equal(second[0].fromCache, true);
    assert.equal(second[1].fromCache, true);
  });
});
