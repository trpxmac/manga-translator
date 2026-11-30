import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorageArea } from '../../src/shared/storage.js';
import {
  normalizeSeriesPrefix,
  deriveSeriesPrefix,
  getGlossary,
  findMatchingGlossary,
  saveGlossary,
  upsertGlossaryEntries,
  listGlossaries,
  deleteGlossary,
} from '../../src/shared/glossary.js';

describe('M1 Per-Series Glossary', () => {
  it('derives idempotent series prefixes from diverse chapter URLs', () => {
    const cases = [
      ['https://site.com/series/foo/chapter-12', 'https://site.com/series/foo'],
      ['https://site.com/series/foo/chapter-12/', 'https://site.com/series/foo'],
      ['https://site.com/series/foo/ch-5?page=2#p', 'https://site.com/series/foo'],
      ['https://site.com/series/foo/ep-10', 'https://site.com/series/foo'],
      ['https://site.com/series/foo/chapter-12/page-2', 'https://site.com/series/foo'],
      ['https://site.com/series/foo/read/123', 'https://site.com/series/foo'],
      ['https://site.com/manga/12345/chapter-1', 'https://site.com/manga/12345'],
      ['https://site.com/manga/12345/5', 'https://site.com/manga/12345'],
      ['https://site.com/manga/12345', 'https://site.com/manga/12345'],
      ['https://site.com/series/foo/ตอนที่-7', 'https://site.com/series/foo'],
      ['https://webtoons.test/en/fantasy/tower/ep-123/viewer?title_no=1', 'https://webtoons.test/en/fantasy/tower'],
      ['https://webtoons.test/en/fantasy/tower/ep-123/viewer/page-2', 'https://webtoons.test/en/fantasy/tower'],
      ['https://site.com/series/foo', 'https://site.com/series/foo'],
      ['https://site.com/', 'https://site.com'],
      ['https://site.com', 'https://site.com'],
    ];

    for (const [input, expected] of cases) {
      const derived = deriveSeriesPrefix(input);
      assert.equal(derived, expected, `deriveSeriesPrefix(${input})`);
      assert.equal(deriveSeriesPrefix(derived), derived, `idempotence for ${input}`);
    }
  });

  it('saves, loads, lists, and deletes series glossaries cleanly', async () => {
    const area = createMemoryStorageArea();
    const prefix = 'https://manga.test/series/martial-peak';

    const empty = await getGlossary(prefix, area);
    assert.deepEqual(empty, { seriesPrefix: prefix, entries: [] });

    const saved = await saveGlossary(
      `${prefix}/`,
      [
        { source: 'Yang Kai', target: 'หยางไค', category: 'CHARACTER', notes: 'protagonist' },
        { source: '  ', target: 'ignored' }, // blank source filtered
        { source: 'High Heaven Pavilion', target: 'หอสูงสวรรค์', category: 'sect' },
      ],
      area,
    );

    assert.equal(saved.seriesPrefix, prefix);
    assert.equal(saved.entries.length, 2);
    assert.equal(saved.entries[0].category, 'character');

    const loaded = await getGlossary(prefix, area);
    assert.equal(loaded.entries.length, 2);
    assert.equal(loaded.entries[1].target, 'หอสูงสวรรค์');

    const all = await listGlossaries(area);
    assert.equal(all.length, 1);

    assert.equal(await deleteGlossary(prefix, area), true);
    assert.equal((await getGlossary(prefix, area)).entries.length, 0);
  });

  it('matches longest boundary-safe series prefix across chapters', async () => {
    const area = createMemoryStorageArea();
    await saveGlossary(
      'https://site.com/series/foo',
      [{ source: 'Foo', target: 'ฟู', category: 'character' }],
      area,
    );
    await saveGlossary(
      'https://site.com/series/foo/spin-off',
      [{ source: 'Spin', target: 'สปิน', category: 'character' }],
      area,
    );

    // Cross-chapter match
    const ch2 = await findMatchingGlossary('https://site.com/series/foo/chapter-2', area);
    assert.equal(ch2.seriesPrefix, 'https://site.com/series/foo');
    assert.equal(ch2.entries[0].target, 'ฟู');

    // Longest prefix wins
    const spinOff = await findMatchingGlossary('https://site.com/series/foo/spin-off/chapter-1', area);
    assert.equal(spinOff.seriesPrefix, 'https://site.com/series/foo/spin-off');
    assert.equal(spinOff.entries[0].target, 'สปิน');

    // Boundary safety: /series/foo must NOT match /series/foobar/chapter-1
    const foobar = await findMatchingGlossary('https://site.com/series/foobar/chapter-1', area);
    assert.equal(foobar.seriesPrefix, 'https://site.com/series/foobar');
    assert.deepEqual(foobar.entries, []);
  });

  it('upserts glossary entries while preserving manual edits unless overwrite is true', async () => {
    const area = createMemoryStorageArea();
    const prefix = 'https://site.com/series/wuxia-tale';

    await saveGlossary(
      prefix,
      [{ id: 'manual-1', source: 'Elder Han', target: 'ผู้อาวุโสหาน (แก้ไขเอง)', category: 'character' }],
      area,
    );

    // Default upsert preserves existing manual edit and appends new term
    const merged = await upsertGlossaryEntries(
      prefix,
      [
        { source: 'elder han', target: 'ผู้เฒ่าหาน', category: 'character' },
        { source: 'Azure Sword', target: 'กระบี่คราม', category: 'artifact' },
      ],
      area,
    );

    assert.equal(merged.entries.length, 2);
    assert.equal(merged.entries[0].id, 'manual-1');
    assert.equal(merged.entries[0].target, 'ผู้อาวุโสหาน (แก้ไขเอง)');
    assert.equal(merged.entries[1].target, 'กระบี่คราม');

    // Overwrite via options (both 3-arg and 4-arg forms)
    const overwritten = await upsertGlossaryEntries(
      prefix,
      [{ source: 'Elder Han', target: 'ท่านอาวุโสหาน', category: 'title' }],
      area,
      { overwrite: true },
    );
    assert.equal(overwritten.entries[0].id, 'manual-1');
    assert.equal(overwritten.entries[0].target, 'ท่านอาวุโสหาน');
    assert.equal(overwritten.entries[0].category, 'title');

    // 3-arg signature with options object (using default storage fallback)
    const threeArg = await upsertGlossaryEntries(
      'https://site.com/series/default-area',
      [{ source: 'Sect Master', target: 'เจ้าสำนัก', category: 'title' }],
      { overwrite: false },
    );
    assert.equal(threeArg.entries[0].target, 'เจ้าสำนัก');
  });

  it('rejects opaque and non-HTTP(S) URLs while still permitting bare non-URL prefixes', async () => {
    const area = createMemoryStorageArea();
    const badUrls = [
      'about:blank',
      'file:///C:/manga/series-a/chapter-1',
      'javascript:alert(1)',
      'data:text/html,<h1>Hi</h1>',
      'chrome://extensions',
      'chrome-extension://abcdef/sidepanel.html',
    ];

    for (const url of badUrls) {
      assert.equal(deriveSeriesPrefix(url), '', `deriveSeriesPrefix(${url})`);
      assert.equal(normalizeSeriesPrefix(url), '', `normalizeSeriesPrefix(${url})`);
      const found = await findMatchingGlossary(url, area);
      assert.deepEqual(found, { seriesPrefix: '', entries: [] });
      await assert.rejects(() => saveGlossary(url, [{ source: 'A', target: 'B' }], area), TypeError);
    }

    assert.equal(normalizeSeriesPrefix('custom-series-key/'), 'custom-series-key');
  });

  it('handles prototype-named series keys safely without prototype collision or data loss', async () => {
    const area = createMemoryStorageArea();
    for (const key of ['__proto__', 'constructor', 'toString']) {
      assert.equal(await deleteGlossary(key, area), false);
      const empty = await getGlossary(key, area);
      assert.deepEqual(empty, { seriesPrefix: key, entries: [] });

      await saveGlossary(key, [{ source: 'Hero', target: `ผู้กล้า-${key}` }], area);
      const loaded = await getGlossary(key, area);
      assert.equal(loaded.seriesPrefix, key);
      assert.equal(loaded.entries.length, 1);
      assert.equal(loaded.entries[0].target, `ผู้กล้า-${key}`);
    }

    assert.equal(({}).polluted, undefined);
    const all = await listGlossaries(area);
    assert.equal(all.length, 3);
    assert.deepEqual(all.map((g) => g.seriesPrefix).sort(), ['__proto__', 'constructor', 'toString']);

    assert.equal(await deleteGlossary('__proto__', area), true);
    assert.equal((await getGlossary('__proto__', area)).entries.length, 0);
  });

  it('matches query-parameter series prefixes on & without false-matching larger parameter values', async () => {
    const area = createMemoryStorageArea();
    await saveGlossary(
      'https://site.com/read?id=1',
      [{ source: 'Sword', target: 'กระบี่', category: 'term' }],
      area,
    );

    const matched = await findMatchingGlossary('https://site.com/read?id=1&ch=2', area);
    assert.equal(matched.seriesPrefix, 'https://site.com/read?id=1');
    assert.equal(matched.entries.length, 1);

    const notMatched10 = await findMatchingGlossary('https://site.com/read?id=10', area);
    assert.deepEqual(notMatched10.entries, []);

    const notMatched10Ch2 = await findMatchingGlossary('https://site.com/read?id=10&ch=2', area);
    assert.deepEqual(notMatched10Ch2.entries, []);
  });

  it('deduplicates intra-batch case-insensitive duplicates with latest-wins consistency in upsertGlossaryEntries', async () => {
    const area = createMemoryStorageArea();
    const prefix = 'https://site.com/dup';

    const upserted = await upsertGlossaryEntries(
      prefix,
      [
        { source: 'Lin', target: 'หลิน1' },
        { source: 'lin', target: 'หลิน2' },
      ],
      area,
      { overwrite: false },
    );
    assert.equal(upserted.entries.length, 1);
    assert.equal(upserted.entries[0].target, 'หลิน2');

    // Manual edit preserved even when incoming batch contains duplicates
    const manualPrefix = 'https://site.com/dup-manual';
    await saveGlossary(
      manualPrefix,
      [{ id: 'manual-id', source: 'Lin', target: 'หลิน (แก้ไขเอง)' }],
      area,
    );
    const preserved = await upsertGlossaryEntries(
      manualPrefix,
      [
        { source: 'Lin', target: 'หลิน1' },
        { source: 'lin', target: 'หลิน2' },
      ],
      area,
      { overwrite: false },
    );
    assert.equal(preserved.entries[0].id, 'manual-id');
    assert.equal(preserved.entries[0].target, 'หลิน (แก้ไขเอง)');

    const overwritten = await upsertGlossaryEntries(
      manualPrefix,
      [
        { source: 'Lin', target: 'หลิน1' },
        { source: 'lin', target: 'หลิน2' },
      ],
      area,
      { overwrite: true },
    );
    assert.equal(overwritten.entries[0].id, 'manual-id');
    assert.equal(overwritten.entries[0].target, 'หลิน2');
  });
});
