import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryCacheStore, getCachedChapterPanels } from '../../src/shared/cache.js';
import { createMemoryStorageArea } from '../../src/shared/storage.js';
import { getGlossary, saveGlossary } from '../../src/shared/glossary.js';
import { translatePanel } from '../../src/ai/translator.js';

function createStubResize(origWidth = 2000, origHeight = 3000) {
  let calls = 0;
  const fn = async (_input, { maxWidth = 1000 }) => {
    calls += 1;
    const width = Math.min(origWidth, maxWidth);
    const height = Math.round((origHeight * width) / origWidth);
    return {
      base64: 'AAAA',
      mimeType: 'image/jpeg',
      width,
      height,
      origWidth,
      origHeight,
    };
  };
  return { fn, getCalls: () => calls };
}

describe('M2 Translator Orchestrator (translator.js)', () => {
  it('orchestrates resize -> provider -> filter (Wuxia, stray A, skipSfx) -> glossary -> cache, and hits cache on repeat with 0 API calls', async () => {
    const cacheStore = createMemoryCacheStore();
    const storageArea = createMemoryStorageArea();
    const resizer = createStubResize(2000, 3000);
    let fetchCalls = 0;
    let seenRequestBody = null;

    const fetchFn = async (_url, init) => {
      fetchCalls += 1;
      seenRequestBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      regions: [
                        {
                          box: [100, 100, 260, 480],
                          type: 'dialogue',
                          sourceText: 'Who are you?',
                          thaiText: 'คุณเป็นใครครับ',
                          backgroundType: 'solid',
                          speaker: 'Guard',
                        },
                        {
                          box: [300, 100, 360, 160],
                          type: 'dialogue',
                          sourceText: 'A',
                          thaiText: 'เอ',
                          backgroundType: 'complex',
                        },
                        {
                          box: [400, 100, 480, 280],
                          type: 'sfx',
                          sourceText: 'BOOM',
                          thaiText: 'ตูม!',
                          backgroundType: 'complex',
                        },
                      ],
                      glossaryUpdates: [
                        { source: 'Elder Han', target: 'ผู้อาวุโสหาน', category: 'character' },
                      ],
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

    const settings = {
      provider: 'gemini',
      apiKey: 'gem-key',
      styleMode: 'wuxia',
      skipSfx: true,
      fontSize: 'medium',
      fontScale: 1.0,
    };

    const res1 = await translatePanel({
      chapterUrl: 'https://example.com/series/martial-peak/chapter-1',
      panelKey: 'panel-01',
      panelIndex: 0,
      imageInput: { width: 2000, height: 3000 },
      settings,
      cacheStore,
      storageArea,
      resizeFn: resizer.fn,
      fetchFn,
    });

    assert.equal(res1.fromCache, false);
    assert.equal(fetchCalls, 1);
    assert.equal(resizer.getCalls(), 1);
    assert.equal(res1.originalWidth, 2000);
    assert.equal(res1.originalHeight, 3000);
    assert.equal(res1.apiImageMeta.width, 1000);
    assert.equal(res1.apiImageMeta.height, 1500);
    assert.equal(res1.regions.length, 1);
    assert.equal(res1.regions[0].thaiText, 'ท่านเป็นใคร');
    assert.equal(res1.glossaryUpdates[0].target, 'ผู้อาวุโสหาน');
    assert.ok(seenRequestBody.systemInstruction.parts[0].text.includes('ข้า'));

    // Note: pass same explicit glossaryEntries OR verify cache hit when fontSize changes!
    // Chapter 1 Panel 1 had empty glossary before discovery; verify fontSize change hits cache with 0 API calls
    const res2 = await translatePanel({
      chapterUrl: 'https://example.com/series/martial-peak/chapter-1',
      panelKey: 'panel-01',
      panelIndex: 0,
      imageInput: { width: 2000, height: 3000 },
      settings: { ...settings, fontSize: 'large', fontScale: 1.2 },
      glossaryEntries: [],
      cacheStore,
      storageArea,
      resizeFn: resizer.fn,
      fetchFn,
    });

    assert.equal(res2.fromCache, true);
    assert.equal(fetchCalls, 1, 'Cache hit with changed fontSize must make 0 API calls');
    assert.equal(resizer.getCalls(), 1, 'Cache hit must make 0 resize calls');
    assert.equal(res2.regions[0].thaiText, 'ท่านเป็นใคร');
  });

  it('bypassCache invalidates only the targeted panel while keeping sibling cached panels intact', async () => {
    const cacheStore = createMemoryCacheStore();
    const storageArea = createMemoryStorageArea();
    const resizer = createStubResize(1600, 2400);
    let fetchCalls = 0;

    const fetchFn = async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  regions: [
                    {
                      box: [50, 50, 150, 300],
                      type: 'dialogue',
                      sourceText: 'Retry test',
                      thaiText: `รอบที่ ${fetchCalls}`,
                      backgroundType: 'solid',
                    },
                  ],
                  glossaryUpdates: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const baseOpts = {
      chapterUrl: 'https://example.com/series/solo-blade/chapter-5',
      imageInput: { width: 1600, height: 2400 },
      settings: { provider: 'openai', apiKey: 'oai-key', styleMode: 'general' },
      glossaryEntries: [],
      cacheStore,
      storageArea,
      resizeFn: resizer.fn,
      fetchFn,
    };

    await translatePanel({ ...baseOpts, panelKey: 'p1', panelIndex: 0 });
    await translatePanel({ ...baseOpts, panelKey: 'p2', panelIndex: 1 });
    assert.equal(fetchCalls, 2);

    // Re-translate only p1
    const retriedP1 = await translatePanel({
      ...baseOpts,
      panelKey: 'p1',
      panelIndex: 0,
      bypassCache: true,
    });
    assert.equal(fetchCalls, 3);
    assert.equal(retriedP1.fromCache, false);
    assert.equal(retriedP1.regions[0].thaiText, 'รอบที่ 3');

    // p2 must still hit cache with 0 API calls
    const cachedP2 = await translatePanel({
      ...baseOpts,
      panelKey: 'p2',
      panelIndex: 1,
    });
    assert.equal(fetchCalls, 3);
    assert.equal(cachedP2.fromCache, true);
    assert.equal(cachedP2.regions[0].thaiText, 'รอบที่ 2');

    const chapterPanels = await getCachedChapterPanels(baseOpts.chapterUrl, cacheStore);
    assert.equal(chapterPanels.length, 2);
  });

  it('persists per-series glossary across chapters without overwriting manual user edits', async () => {
    const cacheStore = createMemoryCacheStore();
    const storageArea = createMemoryStorageArea();
    const resizer = createStubResize(1200, 1800);

    // User manually set Elder Han -> ผู้อาวุโสหาน (ฉบับผู้ใช้)
    await saveGlossary(
      'https://example.com/series/azure-sword',
      [{ source: 'Elder Han', target: 'ผู้อาวุโสหาน (ฉบับผู้ใช้)', category: 'character' }],
      storageArea,
    );

    let capturedUserPrompt = '';
    const fetchFn = async (_url, init) => {
      const body = JSON.parse(init.body);
      capturedUserPrompt = body.messages[0].content[1].text;
      return new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                regions: [
                  {
                    box: [20, 20, 120, 220],
                    type: 'dialogue',
                    sourceText: 'Greetings',
                    thaiText: 'คารวะท่าน',
                    backgroundType: 'solid',
                  },
                ],
                glossaryUpdates: [
                  { source: 'Elder Han', target: 'ตาแก่หาน', category: 'character' },
                  { source: 'Azure Sect', target: 'สำนักคราม', category: 'sect' },
                ],
              }),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    // Translate chapter-12 under the same series prefix
    await translatePanel({
      chapterUrl: 'https://example.com/series/azure-sword/chapter-12',
      panelKey: 'p1',
      imageInput: { width: 1200, height: 1800 },
      settings: { provider: 'claude', apiKey: 'ant-key', styleMode: 'wuxia' },
      cacheStore,
      storageArea,
      resizeFn: resizer.fn,
      fetchFn,
    });

    assert.ok(capturedUserPrompt.includes('ผู้อาวุโสหาน (ฉบับผู้ใช้)'));

    const saved = await getGlossary('https://example.com/series/azure-sword', storageArea);
    const bySource = new Map(saved.entries.map((e) => [e.source, e.target]));
    assert.equal(bySource.get('Elder Han'), 'ผู้อาวุโสหาน (ฉบับผู้ใช้)', 'Manual edit must not be overwritten');
    assert.equal(bySource.get('Azure Sect'), 'สำนักคราม', 'New glossary term must be added');
  });

  it('aborts cleanly on AbortSignal without writing cache or glossary, and skips glossary save on non-HTTP URLs', async () => {
    const cacheStore = createMemoryCacheStore();
    const storageArea = createMemoryStorageArea();
    const resizer = createStubResize(1000, 1500);
    const controller = new AbortController();

    await assert.rejects(
      () =>
        translatePanel({
          chapterUrl: 'https://example.com/series/abort-test/chapter-1',
          panelKey: 'p1',
          imageInput: { width: 1000, height: 1500 },
          settings: { provider: 'gemini', apiKey: 'gem-key' },
          signal: controller.signal,
          cacheStore,
          storageArea,
          resizeFn: resizer.fn,
          fetchFn: async () => {
            controller.abort();
            throw new DOMException('Aborted', 'AbortError');
          },
        }),
      (err) => err && err.name === 'AbortError',
    );

    assert.equal(await cacheStore.count(), 0);

    // Opaque/non-HTTP URL must still translate cleanly without throwing in glossary save
    const nonHttpRes = await translatePanel({
      chapterUrl: 'file:///C:/comics/ch1.html',
      panelKey: 'p1',
      imageInput: { width: 1000, height: 1500 },
      settings: { provider: 'gemini', apiKey: 'gem-key' },
      cacheStore,
      storageArea,
      resizeFn: resizer.fn,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        regions: [
                          {
                            box: [10, 10, 80, 180],
                            type: 'dialogue',
                            sourceText: 'Hello',
                            thaiText: 'ว่าไง',
                            backgroundType: 'solid',
                          },
                        ],
                        glossaryUpdates: [{ source: 'Hero', target: 'ผู้กล้า' }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    assert.equal(nonHttpRes.regions.length, 1);
    assert.equal(nonHttpRes.glossaryUpdates[0].target, 'ผู้กล้า');
  });

  it('deduplicates overlapping and contained duplicate dialogue regions, keeping the complete translation', async () => {
    const cacheStore = createMemoryCacheStore();
    const storageArea = createMemoryStorageArea();
    const resizer = createStubResize(800, 1200);

    const res = await translatePanel({
      chapterUrl: 'https://example.com/series/dedupe/chapter-1',
      panelKey: 'p-dedupe',
      imageInput: { width: 800, height: 1200 },
      settings: { provider: 'gemini', apiKey: 'gem-key', styleMode: 'fantasy' },
      cacheStore,
      storageArea,
      resizeFn: resizer.fn,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        regions: [
                          {
                            box: [100, 150, 480, 820],
                            type: 'dialogue',
                            sourceText: 'If we report to Sir Lucas, focus on getting out safely.',
                            thaiText: 'หากเรารายงานท่านลูคัส ตอนนี้เน้นหนีออกไปอย่างปลอดภัยก่อน',
                            backgroundType: 'solid',
                          },
                          {
                            box: [320, 260, 440, 700],
                            type: 'dialogue',
                            sourceText: 'getting out safely.',
                            thaiText: 'หนีออกไปอย่างปลอดภัย',
                            backgroundType: 'solid',
                          },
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
        ),
    });

    assert.equal(res.regions.length, 1);
    assert.equal(res.regions[0].thaiText, 'หากเรารายงานท่านลูคัส ตอนนี้เน้นหนีออกไปอย่างปลอดภัยก่อน');
  });
});
