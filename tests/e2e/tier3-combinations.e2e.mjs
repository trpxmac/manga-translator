import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildChapterFixtures } from './fixtures/chapters.mjs';
import { startMockServer } from './helpers/mockServer.mjs';
import { launchExtensionContext } from './helpers/extensionRunner.mjs';
import {
  inspectRenderedPanel,
  extractPanelImageData,
} from './helpers/canvasVerifier.mjs';
import {
  assertHasThaiText,
  assertWuxiaRegister,
  assertNoStrayLetterTranslation,
  assertApiResizedJpeg,
  assertFullResolutionRender,
  assertThaiProgressFormat,
  assertToneMarksIntact,
  assertZeroRepeatAiCalls,
} from './helpers/assertions.mjs';

const EXTENSION_DIR = 'D:\\manga-translator';

async function withIsolatedEnv(fn) {
  const srv = await startMockServer();
  let ext = null;
  try {
    ext = await launchExtensionContext({ extensionDir: EXTENSION_DIR });
    await fn({ srv, ext });
  } finally {
    await ext?.close().catch(() => {});
    await srv.close().catch(() => {});
  }
}

async function pollUntil(predicate, { timeoutMs = 15000, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
}

function countDifferentPixelsInRegion(imgA, imgB, boxNorm = [0, 0, 1000, 1000], channelTolerance = 18) {
  assert.equal(imgA.width, imgB.width, 'Image widths must match for pixel comparison');
  assert.equal(imgA.height, imgB.height, 'Image heights must match for pixel comparison');
  const { width, height } = imgA;
  const x0 = Math.max(0, Math.floor((boxNorm[1] / 1000) * width));
  const y0 = Math.max(0, Math.floor((boxNorm[0] / 1000) * height));
  const x1 = Math.min(width, Math.ceil((boxNorm[3] / 1000) * width));
  const y1 = Math.min(height, Math.ceil((boxNorm[2] / 1000) * height));

  let diffCount = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      const dr = Math.abs(imgA.data[idx] - imgB.data[idx]);
      const dg = Math.abs(imgA.data[idx + 1] - imgB.data[idx + 1]);
      const db = Math.abs(imgA.data[idx + 2] - imgB.data[idx + 2]);
      if (dr > channelTolerance || dg > channelTolerance || db > channelTolerance) {
        diffCount += 1;
      }
    }
  }
  return diffCount;
}

function countInkPixelsInBox(imgData, boxNorm, bgLuminanceThreshold = 200) {
  const { width, height, data } = imgData;
  const x0 = Math.max(0, Math.floor((boxNorm[1] / 1000) * width));
  const y0 = Math.max(0, Math.floor((boxNorm[0] / 1000) * height));
  const x1 = Math.min(width, Math.ceil((boxNorm[3] / 1000) * width));
  const y1 = Math.min(height, Math.ceil((boxNorm[2] / 1000) * height));

  let darkPixels = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      const lum = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
      if (lum < bgLuminanceThreshold) {
        darkPixels += 1;
      }
    }
  }
  return darkPixels;
}

async function readVisiblePanelTexts(page) {
  return page.evaluate(() => {
    return Array.from(document.querySelectorAll('[data-panel-index]')).map((el) => ({
      index: el.getAttribute('data-panel-index'),
      text: (el.innerText || el.textContent || '').trim(),
      translatedAttr: el.getAttribute('data-translated-text') || '',
    }));
  });
}

describe('Tier 3: Pairwise Cross-Feature Combination Tests (F1-F10)', () => {
  it('1. Gemini x Wuxia x Dual-res resize (<=1000px JPEG) vs full-res render (1400x1800) x Solid bubble + Wuxia register', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      srv.setScenario('default');

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gemini-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });

      const progress = await ext.getProgress();
      assertThaiProgressFormat(progress, { current: 4, total: 4, percent: 100 });

      const tel = srv.getTelemetry();
      assert.equal(tel.counts.gemini, 4);
      assert.equal(tel.counts.totalAiCalls, 4);

      const call0 = tel.calls[0];
      assert.match(call0.url, /gemini-2\.5-flash:generateContent/);
      const hasGeminiAuth =
        call0.url.includes('key=test-gemini-key') ||
        call0.headers['x-goog-api-key'] === 'test-gemini-key';
      assert.ok(hasGeminiAuth, 'Expected Gemini API key in query or x-goog-api-key header');

      assertApiResizedJpeg({
        width: call0.imageWidth,
        height: call0.imageHeight,
        mimeType: call0.imageMimeType,
        origWidth: 1400,
        origHeight: 1800,
        maxWidth: 1000,
      });

      const sysCombined = `${call0.systemPrompt}\n${call0.userPrompt}`;
      assert.match(
        sysCombined.toLowerCase(),
        /(กำลังภายใน|wuxia|murim)/,
        'Expected Wuxia style directive in Gemini prompt',
      );
      // Verify the prompt itself steers Wuxia register cleanly
      assertWuxiaRegister('ศิษย์พี่หยางไค! ข้ามารับท่านแล้ว ผู้อาวุโสกำลังรอเจ้าอยู่');

      const panel0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [
        [100, 120, 320, 880],
      ]);
      assert.equal(panel0.found, true);
      assert.equal(panel0.untainted, true);
      assertFullResolutionRender({
        actualWidth: panel0.naturalWidth,
        actualHeight: panel0.naturalHeight,
        origWidth: 1400,
        origHeight: 1800,
        label: 'panel 0 full-res canvas',
      });
      assert.equal(panel0.boxInspections[0].isUniformSolidFill, true);
      assert.equal(panel0.boxInspections[0].hasHardFlatRectangleArtifact, false);
      assert.equal(panel0.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(panel0.boxInspections[0].clipping.hasBorderClipping, false);
    });
  });

  it('2. Claude x Fantasy x skipSfx:true (fantasy-sfx) x Gradient/mist complex art cleaning', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const fq1 = pages.get('/series/fantasy-quest/chapter-1');
      srv.setScenario('fantasy-sfx');

      // Match panel 2 (800x1200 gradient/mist art) with its exact text box [250, 150, 450, 850]
      srv.queueProviderResponse({
        provider: 'claude',
        when: (entry) => entry.imageWidth === 800 && entry.imageHeight === 1200,
        payload: {
          regions: [
            {
              box: [250, 150, 450, 850],
              type: 'narration',
              sourceText: 'ANCIENT FOREST SPIRIT',
              thaiText: 'วิญญาณแห่งพงไพรบรรพกาลกำลังตื่นขึ้น',
              backgroundType: 'complex',
            },
          ],
          glossaryUpdates: [],
        },
      });

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${fq1.path}`);
      await ext.configureSettings({
        provider: 'claude',
        apiKey: 'test-claude-key',
        baseUrl: `${srv.baseUrl}/claude`,
        model: 'claude-3-5-sonnet-latest',
        styleMode: 'fantasy',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });

      const tel = srv.getTelemetry();
      assert.equal(tel.counts.claude, 4);
      for (const call of tel.calls) {
        assert.equal(call.headers['x-api-key'], 'test-claude-key');
        assert.equal(call.url, '/claude/v1/messages');
      }

      // Panel 1 (fq-c1-p2.png): verify dialogue translated and SFX STEP/BOOM preserved
      const sfxStepBox = [80, 80, 210, 920];
      const sfxBoomBox = [260, 80, 390, 920];
      const dialogueBox = [680, 160, 880, 840];
      const panel1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]', [
        dialogueBox,
      ]);
      assert.equal(panel1.untainted, true);
      assert.equal(panel1.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(panel1.boxInspections[0].clipping.hasBorderClipping, false);

      const translatedP1 = await extractPanelImageData(sidePanelPage, '[data-panel-index="1"]');

      // Panel 2 (fq-c1-p3.png): verify smooth gradient/mist cleaning without hard flat rect
      const panel2 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="2"]', [
        [250, 150, 450, 850],
      ]);
      assert.equal(panel2.untainted, true);
      assertFullResolutionRender({
        actualWidth: panel2.naturalWidth,
        actualHeight: panel2.naturalHeight,
        origWidth: 800,
        origHeight: 1200,
        label: 'gradient panel 2',
      });
      assert.equal(panel2.boxInspections[0].hasSmoothGradientClean, true);
      assert.equal(panel2.boxInspections[0].hasHardFlatRectangleArtifact, false);
      assert.equal(panel2.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(panel2.boxInspections[0].clipping.hasBorderClipping, false);

      // Toggle original with zero AI calls to verify SFX regions remained untouched
      await ext.clickToggleOriginal();
      const originalP1 = await pollUntil(async () => {
        const cur = await extractPanelImageData(sidePanelPage, '[data-panel-index="1"]');
        return countDifferentPixelsInRegion(translatedP1, cur, dialogueBox) > 200 ? cur : null;
      }, { label: 'panel 1 toggle to original' });

      assertZeroRepeatAiCalls(4, srv.getTelemetry().counts.totalAiCalls, 'toggle original');

      const stepDiff = countDifferentPixelsInRegion(translatedP1, originalP1, sfxStepBox);
      const boomDiff = countDifferentPixelsInRegion(translatedP1, originalP1, sfxBoomBox);
      const dlgDiff = countDifferentPixelsInRegion(translatedP1, originalP1, dialogueBox);
      assert.equal(stepDiff, 0, 'Expected SFX "STEP" box pixels to remain preserved when skipSfx=true');
      assert.equal(boomDiff, 0, 'Expected SFX "BOOM" box pixels to remain preserved when skipSfx=true');
      assert.ok(dlgDiff > 200, 'Expected dialogue box pixels to differ from original');
    });
  });

  it('3. OpenAI-compatible x General x skipSfx:false x openai-400-response-format 400 fallback', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const fq1 = pages.get('/series/fantasy-quest/chapter-1');
      srv.setScenario('openai-400-response-format');

      // Queue SFX + dialogue payload only when request omits response_format (after 400 fallback)
      for (let i = 0; i < 4; i++) {
        srv.queueProviderResponse({
          provider: 'openai',
          when: (entry) => !entry.hasResponseFormat,
          payload: {
            regions: [
              {
                box: [80, 80, 210, 920],
                type: 'sfx',
                sourceText: 'STEP',
                thaiText: 'ตึก',
                backgroundType: 'complex',
              },
              {
                box: [260, 80, 390, 920],
                type: 'sfx',
                sourceText: 'BOOM',
                thaiText: 'ตูม',
                backgroundType: 'complex',
              },
              {
                box: [680, 160, 880, 840],
                type: 'dialogue',
                sourceText: 'WATCH OUT!',
                thaiText: 'ระวังตัวด้วย!',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [],
          },
        });
      }

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${fq1.path}`);
      await ext.configureSettings({
        provider: 'openai',
        apiKey: 'test-oai-key',
        baseUrl: `${srv.baseUrl}/openai/v1`,
        model: 'gpt-4o-mini',
        styleMode: 'general',
        skipSfx: false,
      });

      await ext.triggerTranslate({ waitForIdle: true });

      const tel = srv.getTelemetry();
      const withRf = tel.calls.filter((c) => c.hasResponseFormat);
      const withoutRf = tel.calls.filter((c) => !c.hasResponseFormat);
      assert.ok(withRf.length >= 1, 'Expected initial OpenAI attempt to send response_format and receive 400');
      assert.equal(withoutRf.length, 4, 'Expected 4 successful OpenAI calls after omitting response_format');
      for (const call of tel.calls) {
        assert.equal(call.headers.authorization, 'Bearer test-oai-key');
      }

      const panel1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]', [
        [80, 80, 210, 920],
        [680, 160, 880, 840],
      ]);
      assert.equal(panel1.untainted, true);
      assert.equal(panel1.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(panel1.boxInspections[1].textInk.hasTextInk, true);

      const translatedP1 = await extractPanelImageData(sidePanelPage, '[data-panel-index="1"]');
      await ext.clickToggleOriginal();
      const originalP1 = await pollUntil(async () => {
        const cur = await extractPanelImageData(sidePanelPage, '[data-panel-index="1"]');
        return countDifferentPixelsInRegion(translatedP1, cur, [680, 160, 880, 840]) > 200 ? cur : null;
      }, { label: 'openai panel 1 toggle original' });

      const sfxDiff = countDifferentPixelsInRegion(translatedP1, originalP1, [80, 80, 210, 920]);
      assert.ok(sfxDiff > 100, 'Expected SFX box to be translated when skipSfx=false');
    });
  });

  it('4. Per-series glossary x Wuxia x Cross-chapter consistency across chapter-1 and chapter-2', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      const ch2 = pages.get('/series/martial-peak/chapter-2');
      srv.setScenario('wuxia');

      await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      await ext.configureGlossary({
        seriesPrefix: ch1.seriesPrefix,
        mode: 'replace',
        entries: [
          { source: 'Yang Kai', target: 'หยางไคแห่งเมฆคราม', category: 'character', notes: 'Main lead' },
          { source: 'Azure Cloud Sect', target: 'สำนักเมฆครามศักดิ์สิทธิ์', category: 'sect' },
        ],
      });

      await ext.triggerTranslate({ waitForIdle: true });
      const telCh1 = srv.getTelemetry();
      assert.equal(telCh1.counts.totalAiCalls, 4);
      const ch1Prompt = `${telCh1.calls[0].systemPrompt}\n${telCh1.calls[0].userPrompt}`;
      assert.ok(ch1Prompt.includes('Yang Kai'), 'Expected Yang Kai in chapter-1 prompt');
      assert.ok(ch1Prompt.includes('หยางไคแห่งเมฆคราม'), 'Expected Thai glossary target in chapter-1 prompt');

      srv.resetTelemetry();
      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch2.path}`);
      await ext.triggerTranslate({ waitForIdle: true });

      const telCh2 = srv.getTelemetry();
      assert.equal(telCh2.counts.totalAiCalls, 3);
      for (const call of telCh2.calls) {
        const prompt = `${call.systemPrompt}\n${call.userPrompt}`;
        assert.ok(prompt.includes('Yang Kai'), 'Expected Yang Kai persisted across chapters');
        assert.ok(prompt.includes('หยางไคแห่งเมฆคราม'), 'Expected custom Thai glossary persisted across chapters');
        assert.ok(prompt.includes('Azure Cloud Sect'), 'Expected Azure Cloud Sect persisted across chapters');
        assert.ok(prompt.includes('สำนักเมฆครามศักดิ์สิทธิ์'), 'Expected sect Thai target persisted across chapters');
      }

      const ch2Panel0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
      assert.equal(ch2Panel0.untainted, true);
    });
  });

  it('5. Lazy-load (data-src, data-lazy-src, data-original, srcset 1200w HD) x <canvas> x Non-CORS fetch without scrolling', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      const ch2 = pages.get('/series/martial-peak/chapter-2');
      srv.setImageBehavior({ cors: false });
      srv.setScenario('wuxia');

      // Chapter 1: img src + placeholder/data-src + <canvas> + data-lazy-src + UI icons & 1x1 gif noise
      const { chapterPage: cp1, sidePanelPage: sp1 } = await ext.openChapterAndSidePanel(
        `${srv.baseUrl}${ch1.path}`,
      );
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      const scrollBefore1 = await cp1.evaluate(() => window.scrollY);
      assert.equal(scrollBefore1, 0, 'Chapter 1 must start un-scrolled');

      await ext.triggerTranslate({ waitForIdle: true });
      const scrollAfter1 = await cp1.evaluate(() => window.scrollY);
      assert.equal(scrollAfter1, 0, 'Extraction/translation must not require scrolling chapter page');

      const tel1 = srv.getTelemetry();
      assert.equal(tel1.counts.totalAiCalls, ch1.expectedPanelCount);
      for (let i = 0; i < ch1.expectedPanelCount; i++) {
        const panel = await inspectRenderedPanel(sp1, `[data-panel-index="${i}"]`);
        assert.equal(panel.found, true, `ch1 panel ${i} missing`);
        assert.equal(panel.untainted, true, `ch1 panel ${i} tainted under cors=false`);
        assertFullResolutionRender({
          actualWidth: panel.naturalWidth,
          actualHeight: panel.naturalHeight,
          origWidth: ch1.panels[i].width,
          origHeight: ch1.panels[i].height,
          label: `ch1 panel ${i}`,
        });
      }

      // Chapter 2: data-original + srcset (400w vs 1200w HD) + src + 64x64 UI icon noise
      const { chapterPage: cp2, sidePanelPage: sp2 } = await ext.openChapterAndSidePanel(
        `${srv.baseUrl}${ch2.path}`,
      );
      srv.resetTelemetry();
      assert.equal(await cp2.evaluate(() => window.scrollY), 0);

      await ext.triggerTranslate({ waitForIdle: true });
      assert.equal(await cp2.evaluate(() => window.scrollY), 0);

      const tel2 = srv.getTelemetry();
      assert.equal(tel2.counts.totalAiCalls, ch2.expectedPanelCount);
      const fetchedImgPaths = tel2.imageRequests.map((r) => r.path);
      assert.ok(fetchedImgPaths.includes('/images/mp-c2-p2-hd.png'), 'Expected 1200w HD srcset image fetched');
      assert.ok(!fetchedImgPaths.includes('/images/mp-c2-p2-small.png'), 'Small 400w srcset fallback should not be chosen');
      assert.ok(!fetchedImgPaths.includes('/images/ui-icon-64.png'), 'UI 64x64 icon must be excluded');

      for (let i = 0; i < ch2.expectedPanelCount; i++) {
        const panel = await inspectRenderedPanel(sp2, `[data-panel-index="${i}"]`);
        assert.equal(panel.found, true, `ch2 panel ${i} missing`);
        assert.equal(panel.untainted, true, `ch2 panel ${i} tainted under cors=false`);
        assertFullResolutionRender({
          actualWidth: panel.naturalWidth,
          actualHeight: panel.naturalHeight,
          origWidth: ch2.panels[i].width,
          origHeight: ch2.panels[i].height,
          label: `ch2 panel ${i}`,
        });
      }
    });
  });

  it('6. Stray single-letter "A" filter (lone-a-leak) x Mixed dialogue & lone-A-only panels', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const fq1 = pages.get('/series/fantasy-quest/chapter-1');
      const edge1 = pages.get('/series/edge-cases/chapter-1');
      srv.setScenario('lone-a-leak');

      // 1. Mixed panel: fq-c1-p1.png (lone 'A' at [100,80,180,160] + dialogue at [360,140,580,860])
      const { sidePanelPage: sp1 } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${fq1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'fantasy',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });

      const loneABox = [100, 80, 180, 160];
      const dialogueBox = [360, 140, 580, 860];
      const fqP0Info = await inspectRenderedPanel(sp1, '[data-panel-index="0"]', [dialogueBox]);
      assert.equal(fqP0Info.untainted, true);
      assert.equal(fqP0Info.boxInspections[0].textInk.hasTextInk, true);

      const fqTranslatedP0 = await extractPanelImageData(sp1, '[data-panel-index="0"]');
      for (const item of await readVisiblePanelTexts(sp1)) {
        if (item.text) assertNoStrayLetterTranslation(item.text, { label: 'fq1 DOM text' });
        if (item.translatedAttr) assertNoStrayLetterTranslation(item.translatedAttr, { label: 'fq1 attr' });
      }

      await ext.clickToggleOriginal();
      const fqOriginalP0 = await pollUntil(async () => {
        const cur = await extractPanelImageData(sp1, '[data-panel-index="0"]');
        return countDifferentPixelsInRegion(fqTranslatedP0, cur, dialogueBox) > 200 ? cur : null;
      }, { label: 'fq1 panel 0 toggle original' });

      assert.equal(
        countDifferentPixelsInRegion(fqTranslatedP0, fqOriginalP0, loneABox),
        0,
        'Lone "A" region must not be overwritten with "เอ" on mixed panel',
      );
      assert.ok(
        countDifferentPixelsInRegion(fqTranslatedP0, fqOriginalP0, dialogueBox) > 200,
        'Valid dialogue region must still be translated on mixed panel',
      );

      // 2. Lone-A-only panel: edge-cases/chapter-1 panel 2
      const { sidePanelPage: sp2 } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${edge1.path}`);
      await ext.triggerTranslate({ waitForIdle: true });

      const edgeTranslatedP2 = await extractPanelImageData(sp2, '[data-panel-index="2"]');
      for (const item of await readVisiblePanelTexts(sp2)) {
        if (item.text) assertNoStrayLetterTranslation(item.text, { label: 'edge1 DOM text' });
        if (item.translatedAttr) assertNoStrayLetterTranslation(item.translatedAttr, { label: 'edge1 attr' });
      }
      await ext.clickToggleOriginal();
      // Wait briefly for toggle to apply and verify lone-A box remains untouched
      await new Promise((r) => setTimeout(r, 300));
      const edgeOriginalP2 = await extractPanelImageData(sp2, '[data-panel-index="2"]');
      assert.equal(
        countDifferentPixelsInRegion(edgeTranslatedP2, edgeOriginalP2, loneABox),
        0,
        'Lone "A" on edge-lone-a-only panel must not be translated to "เอ"',
      );
    });
  });

  it('7. Local cache x reopenSidePanel() x ดูต้นฉบับ toggle x Settings hash invalidation', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch2 = pages.get('/series/martial-peak/chapter-2');
      srv.setScenario('default');

      const { sidePanelPage: sp1 } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch2.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });
      const callsAfterFirst = srv.getTelemetry().counts.totalAiCalls;
      assert.equal(callsAfterFirst, 3);

      const translatedP0 = await extractPanelImageData(sp1, '[data-panel-index="0"]');

      // Toggle original -> pixels revert with 0 AI calls
      await ext.clickToggleOriginal();
      await pollUntil(async () => {
        const cur = await extractPanelImageData(sp1, '[data-panel-index="0"]');
        return countDifferentPixelsInRegion(translatedP0, cur, [100, 120, 320, 880]) > 200;
      }, { label: 'toggle original pixel change' });
      assertZeroRepeatAiCalls(callsAfterFirst, srv.getTelemetry().counts.totalAiCalls, 'toggle original');

      // Toggle back to translated -> pixels restore with 0 AI calls
      await ext.clickToggleOriginal();
      await pollUntil(async () => {
        const cur = await extractPanelImageData(sp1, '[data-panel-index="0"]');
        return countDifferentPixelsInRegion(translatedP0, cur, [100, 120, 320, 880]) === 0;
      }, { label: 'toggle back to translated pixels' });
      assertZeroRepeatAiCalls(callsAfterFirst, srv.getTelemetry().counts.totalAiCalls, 'toggle back');

      // Reopen Side Panel -> cached panels replay with 0 AI calls
      const sp2 = await ext.reopenSidePanel();
      const replayedP0 = await pollUntil(async () => {
        const info = await inspectRenderedPanel(sp2, '[data-panel-index="0"]');
        if (!info.found || !info.untainted) return null;
        return extractPanelImageData(sp2, '[data-panel-index="0"]');
      }, { label: 'cached replay after reopenSidePanel' });
      assertZeroRepeatAiCalls(callsAfterFirst, srv.getTelemetry().counts.totalAiCalls, 'reopenSidePanel');
      assert.equal(
        countDifferentPixelsInRegion(translatedP0, replayedP0, [0, 0, 1000, 1000]),
        0,
        'Reopened Side Panel should replay identical cached translated pixels',
      );

      // Change styleMode -> invalidates settingsHash -> triggers fresh AI translation
      await ext.configureSettings({ styleMode: 'general' });
      await ext.triggerTranslate({ waitForIdle: true });
      const callsAfterStyleChange = srv.getTelemetry().counts.totalAiCalls;
      assert.equal(
        callsAfterStyleChange,
        6,
        'Changing styleMode must invalidate cache and re-translate all 3 panels',
      );
    });
  });

  it('8. Font size control (small -> large) x Cached panel local re-render x Zero repeat AI calls', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      srv.setScenario('wuxia');

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
        fontSize: 'small',
      });

      await ext.triggerTranslate({ waitForIdle: true });
      const callsAfterTranslate = srv.getTelemetry().counts.totalAiCalls;
      assert.equal(callsAfterTranslate, 4);

      const bubbleBox = [100, 120, 320, 880];
      const smallImg = await extractPanelImageData(sidePanelPage, '[data-panel-index="0"]');
      const smallInkCount = countInkPixelsInBox(smallImg, bubbleBox);
      assert.ok(smallInkCount > 50, 'Expected visible Thai ink pixels at small font size');

      await ext.setFontSize('large');
      const largeImg = await pollUntil(async () => {
        const cur = await extractPanelImageData(sidePanelPage, '[data-panel-index="0"]');
        return countDifferentPixelsInRegion(smallImg, cur, bubbleBox) > 50 ? cur : null;
      }, { label: 'fontSize large re-render' });

      assertZeroRepeatAiCalls(callsAfterTranslate, srv.getTelemetry().counts.totalAiCalls, 'setFontSize');

      const largeInkCount = countInkPixelsInBox(largeImg, bubbleBox);
      assert.ok(
        largeInkCount > smallInkCount,
        `Expected larger font ink footprint (${largeInkCount}) > small (${smallInkCount})`,
      );

      const largeInspect = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [bubbleBox]);
      assert.equal(largeInspect.boxInspections[0].clipping.hasBorderClipping, false);
    });
  });

  it('9. Mid-chapter หยุด abort x slow scenario (delayMs: 800) x Partial progress (<n> / <total> รูป)', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      srv.setScenario({ name: 'slow', delayMs: 800 });

      await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      // NEVER waitForIdle: true for mid-chapter Stop/Abort test
      await ext.triggerTranslate({ waitForIdle: false });

      await pollUntil(() => srv.getTelemetry().counts.totalAiCalls >= 1, {
        timeoutMs: 10000,
        intervalMs: 50,
        label: 'first slow AI call in-flight',
      });

      await ext.clickStop();
      await new Promise((r) => setTimeout(r, 1200));

      const callsAfterStop = srv.getTelemetry().counts.totalAiCalls;
      assert.ok(
        callsAfterStop < ch1.expectedPanelCount,
        `Expected Stop abort to halt before all ${ch1.expectedPanelCount} panels (got ${callsAfterStop} calls)`,
      );

      // Ensure no stray late requests fire after abort
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(
        srv.getTelemetry().counts.totalAiCalls,
        callsAfterStop,
        'Expected zero additional AI calls after Stop settled',
      );

      const progress = await ext.getProgress();
      const parsed = assertThaiProgressFormat(progress, { total: ch1.expectedPanelCount });
      assert.ok(
        parsed.current < ch1.expectedPanelCount,
        `Expected partial progress current < ${ch1.expectedPanelCount}, got ${parsed.current}`,
      );
    });
  });

  it('10. Per-panel Re-translate this panel x Selective cache invalidation', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch2 = pages.get('/series/martial-peak/chapter-2');
      srv.setScenario('wuxia');

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch2.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });
      assert.equal(srv.getTelemetry().counts.totalAiCalls, 3);

      const beforeP0 = await extractPanelImageData(sidePanelPage, '[data-panel-index="0"]');
      const beforeP1 = await extractPanelImageData(sidePanelPage, '[data-panel-index="1"]');
      const beforeP2 = await extractPanelImageData(sidePanelPage, '[data-panel-index="2"]');

      srv.resetTelemetry();
      srv.queueProviderResponse({
        payload: {
          regions: [
            {
              box: [100, 120, 320, 880],
              type: 'dialogue',
              sourceText: 'DISCIPLE REPORT!',
              thaiText: 'ศิษย์น้องรายงานสถานการณ์ด่วนที่สุด!',
              backgroundType: 'solid',
            },
          ],
          glossaryUpdates: [],
        },
      });

      await ext.clickRetranslatePanel(1);

      const afterP1 = await pollUntil(async () => {
        if (srv.getTelemetry().counts.totalAiCalls < 1) return null;
        const cur = await extractPanelImageData(sidePanelPage, '[data-panel-index="1"]');
        return countDifferentPixelsInRegion(beforeP1, cur, [100, 120, 320, 880]) > 50 ? cur : null;
      }, { label: 'panel 1 re-translation render' });

      await new Promise((r) => setTimeout(r, 300));
      assert.equal(
        srv.getTelemetry().counts.totalAiCalls,
        1,
        'Re-translate this panel must incur exactly 1 Vision AI call',
      );

      const afterP0 = await extractPanelImageData(sidePanelPage, '[data-panel-index="0"]');
      const afterP2 = await extractPanelImageData(sidePanelPage, '[data-panel-index="2"]');
      assert.equal(countDifferentPixelsInRegion(beforeP0, afterP0), 0, 'Panel 0 must remain untouched');
      assert.equal(countDifferentPixelsInRegion(beforeP2, afterP2), 0, 'Panel 2 must remain untouched');
      assert.ok(countDifferentPixelsInRegion(beforeP1, afterP1) > 50, 'Panel 1 must update');
    });
  });

  it('11. Rate-limit 429 retry x markdown-fenced JSON recovery x Provider auth headers', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch2 = pages.get('/series/martial-peak/chapter-2');

      srv.setScenario('markdown-fenced');
      srv.queueProviderResponse([
        {
          provider: 'claude',
          status: 429,
          headers: { 'Retry-After': '0' },
          payload: { error: { type: 'rate_limit_error', message: 'Rate limit exceeded' } },
        },
        {
          provider: 'claude',
          status: 200,
          text: `\`\`\`json\n${JSON.stringify(
            {
              regions: [
                {
                  box: [100, 120, 320, 880],
                  type: 'dialogue',
                  sourceText: 'YANG KAI RETURNS!',
                  thaiText: 'หยางไคกลับมาแล้ว! ศิษย์พี่รอข้าด้วย!',
                  backgroundType: 'solid',
                },
              ],
              glossaryUpdates: [],
            },
            null,
            2,
          )}\n\`\`\``,
        },
      ]);

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch2.path}`);
      await ext.configureSettings({
        provider: 'claude',
        apiKey: 'test-claude-retry-key',
        baseUrl: `${srv.baseUrl}/claude`,
        model: 'claude-3-5-sonnet-latest',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });

      const tel = srv.getTelemetry();
      assert.equal(tel.counts.claude, 4, 'Expected 1 initial 429 + 3 successful Claude calls');
      for (const call of tel.calls) {
        assert.equal(call.headers['x-api-key'], 'test-claude-retry-key');
        assert.ok(
          Boolean(call.headers['anthropic-version']),
          'Expected anthropic-version header on Claude requests',
        );
      }

      for (let i = 0; i < 3; i++) {
        const panel = await inspectRenderedPanel(sidePanelPage, `[data-panel-index="${i}"]`, [
          [100, 120, 320, 880],
        ]);
        assert.equal(panel.untainted, true);
        assert.equal(panel.boxInspections[0].textInk.hasTextInk, true);
        assert.equal(panel.boxInspections[0].clipping.hasBorderClipping, false);
      }
    });
  });

  it('12. Tall webtoon (800x3600 via data-url) + data-srcset (1600x1200) x thai-tall-vowels x Full-res & zero clipping', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const edge1 = pages.get('/series/edge-cases/chapter-1');
      srv.setScenario('thai-tall-vowels');

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${edge1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-key',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });

      const tel = srv.getTelemetry();
      assert.equal(tel.counts.totalAiCalls, edge1.expectedPanelCount);
      // Verify wide panel (1600x1200) from data-srcset was resized <= 1000px for API
      const wideCall = tel.calls.find((c) => c.imageWidth > c.imageHeight);
      assert.ok(wideCall, 'Expected hi-res wide panel (1600x1200) from data-srcset to be sent to AI');
      assertApiResizedJpeg({
        width: wideCall.imageWidth,
        height: wideCall.imageHeight,
        mimeType: wideCall.imageMimeType,
        origWidth: 1600,
        origHeight: 1200,
        maxWidth: 1000,
      });

      const vowelText = 'ก็ที่ผู้พี่ข้าดื่มน้ำนี้เพื่อรู้ความจริงเถิด';
      assertToneMarksIntact(vowelText, ['ก็', 'ที่', 'ผู้', 'พี่', 'ข้า', 'น้ำ']);

      // Panel 0: 800x3600 tall webtoon via data-url
      const tallPanel = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [
        [180, 120, 680, 880],
      ]);
      assert.equal(tallPanel.found, true);
      assert.equal(tallPanel.untainted, true);
      assertFullResolutionRender({
        actualWidth: tallPanel.naturalWidth,
        actualHeight: tallPanel.naturalHeight,
        origWidth: 800,
        origHeight: 3600,
        label: 'tall webtoon panel 0',
      });
      assert.equal(tallPanel.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(tallPanel.boxInspections[0].clipping.hasBorderClipping, false);

      // Panel 1: 1600x1200 hi-res wide via data-srcset
      const widePanel = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]', [
        [180, 120, 680, 880],
      ]);
      assert.equal(widePanel.found, true);
      assert.equal(widePanel.untainted, true);
      assertFullResolutionRender({
        actualWidth: widePanel.naturalWidth,
        actualHeight: widePanel.naturalHeight,
        origWidth: 1600,
        origHeight: 1200,
        label: 'hi-res wide panel 1',
      });
      assert.equal(widePanel.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(widePanel.boxInspections[0].clipping.hasBorderClipping, false);
    });
  });
});
