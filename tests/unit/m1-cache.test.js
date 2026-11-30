import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeSettingsHash, DEFAULT_SETTINGS } from '../../src/shared/constants.js';
import {
  normalizeChapterUrl,
  buildPanelCacheKey,
  createMemoryCacheStore,
  getCachedPanel,
  setCachedPanel,
  deleteCachedPanel,
  getCachedChapterPanels,
  clearCachedChapter,
  clearAllCache,
} from '../../src/shared/cache.js';

describe('M1 Cache (Keying, CRUD, Zero-API Re-render, Single-Panel Invalidation)', () => {
  it('normalizes chapter URLs while preserving query params and avoiding key delimiter collisions', () => {
    assert.equal(
      normalizeChapterUrl('https://Example.COM/series/foo/chapter-1/#panel-3'),
      'https://example.com/series/foo/chapter-1',
    );
    assert.notEqual(
      normalizeChapterUrl('https://example.com/read?ch=1'),
      normalizeChapterUrl('https://example.com/read?ch=2'),
    );

    const k1 = buildPanelCacheKey({
      chapterUrl: 'https://example.com/a|b',
      panelKey: 'c',
      settingsHash: 'h1',
    });
    const k2 = buildPanelCacheKey({
      chapterUrl: 'https://example.com/a',
      panelKey: 'b|c',
      settingsHash: 'h1',
    });
    assert.notEqual(k1, k2);
  });

  it('stores, clones, retrieves, lists, and invalidates single panels cleanly', async () => {
    const store = createMemoryCacheStore();
    const chapterUrl = 'https://manga.test/series/martial-peak/chapter-1/';
    const hash = computeSettingsHash(DEFAULT_SETTINGS, []);

    const key0 = buildPanelCacheKey({ chapterUrl, panelKey: 'https://cdn.test/01.jpg', settingsHash: hash });
    const key1 = buildPanelCacheKey({ chapterUrl, panelKey: 'https://cdn.test/02.jpg', settingsHash: hash });
    const key2 = buildPanelCacheKey({ chapterUrl, panelKey: 'https://cdn.test/03.jpg', settingsHash: hash });

    assert.equal(await getCachedPanel(key0, store), null);

    await setCachedPanel(
      {
        chapterUrl,
        panelKey: 'https://cdn.test/02.jpg',
        panelIndex: 1,
        settingsHash: hash,
        originalWidth: 800,
        originalHeight: 2400,
        originalDataUrl: 'data:image/png;base64,AAAA',
        regions: [{ box: [100, 100, 200, 300], type: 'dialogue', sourceText: 'Go!', thaiText: 'ไป!', backgroundType: 'solid' }],
      },
      store,
    );
    await setCachedPanel(
      {
        chapterUrl,
        panelKey: 'https://cdn.test/01.jpg',
        panelIndex: 0,
        settingsHash: hash,
        originalWidth: 800,
        originalHeight: 2000,
        originalDataUrl: 'data:image/png;base64,BBBB',
        regions: [],
      },
      store,
    );
    await setCachedPanel(
      {
        chapterUrl,
        panelKey: 'https://cdn.test/03.jpg',
        panelIndex: 2,
        settingsHash: hash,
        originalWidth: 800,
        originalHeight: 2200,
        regions: [{ box: [50, 50, 120, 250], type: 'narration', sourceText: 'Meanwhile', thaiText: 'ในขณะเดียวกัน', backgroundType: 'complex' }],
      },
      store,
    );

    // Mutating returned record must not mutate cached copy
    const hit1 = await getCachedPanel(key1, store);
    assert.ok(hit1);
    assert.equal(hit1.originalWidth, 800);
    assert.equal(hit1.originalHeight, 2400);
    assert.equal(hit1.originalDataUrl, 'data:image/png;base64,AAAA');
    hit1.regions[0].thaiText = 'MUTATED';
    const hit1Again = await getCachedPanel(key1, store);
    assert.equal(hit1Again.regions[0].thaiText, 'ไป!');

    // Font size change produces identical settingsHash -> hits cache with 0 API calls
    const fontChangedHash = computeSettingsHash({ ...DEFAULT_SETTINGS, fontSize: 'large', fontScale: 1.5 }, []);
    assert.equal(fontChangedHash, hash);
    const reRenderKey = buildPanelCacheKey({
      chapterUrl: 'https://manga.test/series/martial-peak/chapter-1',
      panelKey: 'https://cdn.test/02.jpg',
      settingsHash: fontChangedHash,
    });
    assert.ok(await getCachedPanel(reRenderKey, store));

    // Ordered chapter listing
    const list = await getCachedChapterPanels('https://manga.test/series/martial-peak/chapter-1#top', store);
    assert.deepEqual(
      list.map((r) => r.panelIndex),
      [0, 1, 2],
    );

    // Single-panel invalidation ("Re-translate this panel") and boolean return parity
    assert.equal(await deleteCachedPanel('non-existent-key-xyz', store), false);
    assert.equal(await deleteCachedPanel(key1, store), true);
    assert.equal(await deleteCachedPanel(key1, store), false);
    assert.equal(await getCachedPanel(key1, store), null);
    assert.ok(await getCachedPanel(key0, store));
    assert.ok(await getCachedPanel(key2, store));
    const afterInvalidation = await getCachedChapterPanels(chapterUrl, store);
    assert.deepEqual(
      afterInvalidation.map((r) => r.panelIndex),
      [0, 2],
    );

    // Chapter isolation
    await setCachedPanel(
      {
        chapterUrl: 'https://manga.test/series/martial-peak/chapter-2',
        panelKey: 'https://cdn.test/01.jpg',
        panelIndex: 0,
        settingsHash: hash,
        originalWidth: 900,
        originalHeight: 1800,
        regions: [],
      },
      store,
    );
    assert.equal(await clearCachedChapter(chapterUrl, store), 2);
    assert.equal((await getCachedChapterPanels(chapterUrl, store)).length, 0);
    assert.equal((await getCachedChapterPanels('https://manga.test/series/martial-peak/chapter-2', store)).length, 1);

    await clearAllCache(store);
    assert.equal(await store.count(), 0);
  });

  it('rejects empty {} or missing key/chapterUrl+panelKey and clones returned regions on setCachedPanel', async () => {
    const store = createMemoryCacheStore();
    await assert.rejects(() => setCachedPanel({}, store), TypeError);
    await assert.rejects(() => setCachedPanel({ chapterUrl: 'https://manga.test/ch/1' }, store), TypeError);
    await assert.rejects(() => setCachedPanel({ panelKey: 'p1' }, store), TypeError);
    await assert.rejects(() => setCachedPanel(['invalid'], store), TypeError);

    const entry = {
      chapterUrl: 'https://manga.test/ch/1',
      panelKey: 'p1',
      settingsHash: 'h1',
      regions: [{ box: [0, 0, 10, 10], type: 'dialogue', sourceText: 'Hi', thaiText: 'หวัดดี', backgroundType: 'solid' }],
    };
    const saved = await setCachedPanel(entry, store);
    assert.notEqual(saved.regions, entry.regions);
    saved.regions[0].thaiText = 'MUTATED_RETURN';
    const reloaded = await getCachedPanel(saved.key, store);
    assert.equal(reloaded.regions[0].thaiText, 'หวัดดี');
  });
});
