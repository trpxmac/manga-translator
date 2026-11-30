import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearCachedSeries,
  createMemoryCacheStore,
  getCacheStats,
  getCachedPanel,
  setCachedPanel,
} from '../../src/shared/cache.js';
import {
  createMemoryStorageArea,
} from '../../src/shared/storage.js';
import {
  exportGlossariesJson,
  getGlossary,
  importGlossariesJson,
  saveGlossary,
} from '../../src/shared/glossary.js';

describe('P17 Cache Auto-LRU, Cache Stats & Glossary Export/Import', () => {
  it('evicts oldest originalBlob entries when exceeding maxCacheBytes while keeping regions metadata', async () => {
    const store = createMemoryCacheStore();
    const makeFakeBlob = (size) => new Blob([new Uint8Array(size)], { type: 'image/png' });

    const r1 = await setCachedPanel(
      {
        chapterUrl: 'https://manga.test/series/alpha/chapter-1',
        panelKey: 'p0',
        panelIndex: 0,
        settingsHash: 'h1',
        originalBlob: makeFakeBlob(600),
        regions: [{ box: [10, 10, 100, 200], thaiText: 'คำแปลที่ 1' }],
        updatedAt: 1000,
        lastAccessedAt: 1000,
      },
      store,
      { maxCacheBytes: 1000 },
    );

    const r2 = await setCachedPanel(
      {
        chapterUrl: 'https://manga.test/series/alpha/chapter-1',
        panelKey: 'p1',
        panelIndex: 1,
        settingsHash: 'h1',
        originalBlob: makeFakeBlob(600),
        regions: [{ box: [10, 10, 100, 200], thaiText: 'คำแปลที่ 2' }],
        updatedAt: 2000,
        lastAccessedAt: 2000,
      },
      store,
      { maxCacheBytes: 1000 },
    );

    // Total 1200 > 1000 -> r1 (oldest) blob must be evicted, r2 protected & kept, regions preserved on both
    const loaded1 = await getCachedPanel(r1.key, store);
    const loaded2 = await getCachedPanel(r2.key, store);

    assert.equal(loaded1.originalBlob, null);
    assert.equal(loaded1.blobEvicted, true);
    assert.equal(loaded1.regions[0].thaiText, 'คำแปลที่ 1');

    assert.ok(loaded2.originalBlob);
    assert.equal(loaded2.regions[0].thaiText, 'คำแปลที่ 2');

    const stats = await getCacheStats(store);
    assert.equal(stats.totalRecords, 2);
    assert.equal(stats.evictedBlobRecords, 1);
    assert.equal(stats.totalBlobBytes, 600);
    assert.equal(stats.series.length, 1);
    assert.equal(stats.series[0].seriesPrefix, 'https://manga.test/series/alpha');
    assert.equal(stats.series[0].panelCount, 2);
  });

  it('clears cache for a specific series without affecting other series', async () => {
    const store = createMemoryCacheStore();
    await setCachedPanel(
      {
        chapterUrl: 'https://manga.test/series/alpha/chapter-1',
        panelKey: 'p0',
        settingsHash: 'h1',
        regions: [],
      },
      store,
    );
    await setCachedPanel(
      {
        chapterUrl: 'https://manga.test/series/alpha/chapter-2',
        panelKey: 'p0',
        settingsHash: 'h1',
        regions: [],
      },
      store,
    );
    await setCachedPanel(
      {
        chapterUrl: 'https://manga.test/series/beta/chapter-1',
        panelKey: 'p0',
        settingsHash: 'h1',
        regions: [],
      },
      store,
    );

    const deleted = await clearCachedSeries('https://manga.test/series/alpha', store);
    assert.equal(deleted, 2);

    const stats = await getCacheStats(store);
    assert.equal(stats.totalRecords, 1);
    assert.equal(stats.series[0].seriesPrefix, 'https://manga.test/series/beta');
  });

  it('exports and imports glossaries JSON cleanly while preserving existing manual edits by default', async () => {
    const srcStorage = createMemoryStorageArea();
    await saveGlossary(
      'https://manga.test/series/martial-peak',
      [
        { source: 'Yang Kai', target: 'หยางไค', category: 'character', notes: 'MC' },
        { source: 'High Heaven Pavilion', target: 'หอสวรรค์สูงส่ง', category: 'sect', notes: '' },
      ],
      srcStorage,
    );

    const json = await exportGlossariesJson(srcStorage);
    const parsed = JSON.parse(json);
    assert.equal(parsed.format, 'thai-manga-translator-glossary');
    assert.equal(parsed.glossaries.length, 1);

    const destStorage = createMemoryStorageArea();
    await saveGlossary(
      'https://manga.test/series/martial-peak',
      [{ source: 'Yang Kai', target: 'หยางไค (แก้ไขเอง)', category: 'character', notes: 'manual' }],
      destStorage,
    );

    const summary = await importGlossariesJson(json, destStorage, { overwrite: false });
    assert.equal(summary.importedSeriesCount, 1);
    assert.equal(summary.importedEntryCount, 2);

    const merged = await getGlossary('https://manga.test/series/martial-peak', destStorage);
    const yangKai = merged.entries.find((e) => e.source === 'Yang Kai');
    const sect = merged.entries.find((e) => e.source === 'High Heaven Pavilion');
    assert.equal(yangKai.target, 'หยางไค (แก้ไขเอง)');
    assert.equal(sect.target, 'หอสวรรค์สูงส่ง');

    await assert.rejects(() => importGlossariesJson('{bad-json', destStorage), TypeError);
  });
});
