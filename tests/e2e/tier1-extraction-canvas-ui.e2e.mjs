import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { startMockServer } from './helpers/mockServer.mjs';
import { launchExtensionContext } from './helpers/extensionRunner.mjs';
import { inspectRenderedPanel, extractPanelImageData } from './helpers/canvasVerifier.mjs';
import {
  assertFullResolutionRender,
  assertThaiProgressFormat,
  assertZeroRepeatAiCalls,
} from './helpers/assertions.mjs';

const PROJECT_ROOT = 'D:\\manga-translator';
const TEST_TIMEOUT_MS = 60000;

function regionPixelDiff(dataA, dataB, width, height, boxNorm, channelThreshold = 10) {
  const [ymin, xmin, ymax, xmax] = boxNorm;
  const x0 = Math.max(0, Math.floor((xmin / 1000) * width));
  const y0 = Math.max(0, Math.floor((ymin / 1000) * height));
  const x1 = Math.min(width, Math.ceil((xmax / 1000) * width));
  const y1 = Math.min(height, Math.ceil((ymax / 1000) * height));
  let diffPixels = 0;
  let totalPixels = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      const dr = Math.abs(dataA[idx] - dataB[idx]);
      const dg = Math.abs(dataA[idx + 1] - dataB[idx + 1]);
      const db = Math.abs(dataA[idx + 2] - dataB[idx + 2]);
      if (dr > channelThreshold || dg > channelThreshold || db > channelThreshold) {
        diffPixels += 1;
      }
      totalPixels += 1;
    }
  }
  return { diffPixels, totalPixels };
}

async function capturePanelRgba(sp, selector) {
  const info = await inspectRenderedPanel(sp, selector);
  assert.ok(info.found && info.complete && info.untainted, `Panel ${selector} must be ready and untainted`);
  return extractPanelImageData(sp, selector);
}

async function waitForPanelPixelChange(sp, selector, baseline, boxNorm = [0, 0, 1000, 1000], timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const current = await capturePanelRgba(sp, selector);
      if (current.width === baseline.width && current.height === baseline.height) {
        const diff = regionPixelDiff(baseline.data, current.data, current.width, current.height, boxNorm);
        if (diff.diffPixels > 25) return current;
      }
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return capturePanelRgba(sp, selector);
}

async function waitForCondition(fn, { timeoutMs = 15000, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

describe('Tier 1 — F8 Lazy-Load DOM Extraction (<img> + <canvas>, No Scroll)', () => {
  it(
    '[F8] extracts all 4 ordered panels (src, data-src, canvas, data-lazy-src) on martial-peak/chapter-1 without scrolling',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const scrollY = await chapterPage.evaluate(() => window.scrollY);
        assert.equal(scrollY, 0, 'Chapter page must remain un-scrolled');

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 4);
        const requestedPaths = tel.imageRequests.map((r) => r.path);
        assert.ok(requestedPaths.includes('/images/mp-c1-p1.png'), 'Must fetch src panel');
        assert.ok(requestedPaths.includes('/images/mp-c1-p2.png'), 'Must fetch data-src panel below fold');
        assert.ok(requestedPaths.includes('/images/mp-c1-p4.png'), 'Must fetch data-lazy-src panel below fold');

        const expectedDims = [
          [1400, 1800],
          [800, 1200],
          [800, 1000],
          [800, 1200],
        ];
        for (let i = 0; i < expectedDims.length; i++) {
          const panel = await inspectRenderedPanel(sidePanelPage, `[data-panel-index="${i}"]`);
          assertFullResolutionRender({
            actualWidth: panel.naturalWidth,
            actualHeight: panel.naturalHeight,
            origWidth: expectedDims[i][0],
            origHeight: expectedDims[i][1],
            label: `mp-c1 panel ${i}`,
          });
        }
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F8] extracts data-original and prefers highest-resolution srcset (1200w over 400w) without scrolling',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        assert.equal(await chapterPage.evaluate(() => window.scrollY), 0);
        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 3);
        assert.ok(tel.imageRequests.some((r) => r.path === '/images/mp-c2-p1.png'), 'Must resolve data-original');
        assert.ok(tel.imageRequests.some((r) => r.path === '/images/mp-c2-p2-hd.png'), 'Must select 1200w srcset candidate');

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        const p1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]');
        const p2 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="2"]');
        assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 800, origHeight: 1200 });
        assertFullResolutionRender({ actualWidth: p1.naturalWidth, actualHeight: p1.naturalHeight, origWidth: 1200, origHeight: 1600 });
        assertFullResolutionRender({ actualWidth: p2.naturalWidth, actualHeight: p2.naturalHeight, origWidth: 900, origHeight: 1300 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F8] extracts data-url and data-srcset (1600w over 600w) on edge-cases/chapter-1 without scrolling',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/edge-cases/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        assert.equal(await chapterPage.evaluate(() => window.scrollY), 0);
        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 3);
        assert.ok(tel.imageRequests.some((r) => r.path === '/images/edge-tall-webtoon.png'), 'Must resolve data-url');
        assert.ok(tel.imageRequests.some((r) => r.path === '/images/edge-hi-res-wide.png'), 'Must select 1600w data-srcset');
        assert.equal(tel.imageRequests.some((r) => r.path === '/images/edge-wide-low.png'), false, 'Should not fetch 600w fallback when 1600w exists');

        const p1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]');
        assertFullResolutionRender({ actualWidth: p1.naturalWidth, actualHeight: p1.naturalHeight, origWidth: 1600, origHeight: 1200 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F8] excludes tiny UI icons (32x32, 48x48, 64x64) and 1x1 tracker GIFs from panel extraction',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 4, 'UI icons and 1x1 GIFs must not trigger Vision AI calls');
        assert.equal(await sidePanelPage.locator('[data-panel-index]').count(), 4);
        assertThaiProgressFormat(await ext.getProgress(), { current: 4, total: 4, percent: 100 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F8] extracts inline <canvas> panels cleanly alongside <img> panels',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'fantasy',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 4);

        const canvasPanel = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="3"]', [[100, 120, 320, 880]]);
        assert.equal(canvasPanel.untainted, true);
        assertFullResolutionRender({
          actualWidth: canvasPanel.naturalWidth,
          actualHeight: canvasPanel.naturalHeight,
          origWidth: 800,
          origHeight: 1000,
          label: 'fq-c1-canvas-4',
        });
        assert.equal(canvasPanel.boxInspections[0].textInk.hasTextInk, true);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 1 — F9 Smart Canvas Thai Rendering (Solid vs Gradient, Tone Marks)', () => {
  it(
    '[F9] fetches and renders cross-origin non-CORS images without Canvas SecurityError tainting',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({ cors: false });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        for (let i = 0; i < 4; i++) {
          const panel = await inspectRenderedPanel(sidePanelPage, `[data-panel-index="${i}"]`);
          assert.equal(panel.found, true, `Panel ${i} missing`);
          assert.equal(panel.complete, true, `Panel ${i} incomplete`);
          assert.equal(panel.untainted, true, `Panel ${i} tainted: ${panel.taintError}`);
        }
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F9] cleans solid speech bubble with uniform fill, renders Thai text ink, and avoids border clipping',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const panel0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[100, 120, 320, 880]]);
        const box = panel0.boxInspections[0];
        assert.equal(box.isUniformSolidFill, true, 'Solid speech bubble should use uniform solid fill');
        assert.equal(box.textInk.hasTextInk, true, 'Solid speech bubble must render Thai text ink');
        assert.equal(box.clipping.hasBorderClipping, false, 'Thai text must not clip at bubble border');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F9] cleans gradient/mist art background with smooth edge interpolation (no hard flat rectangle artifact)',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        // Queue complex gradient box response specifically matching mp-c1-p2.png (800x1200)
        srv.queueProviderResponse({
          when: (entry) => entry.imageWidth === 800 && entry.imageHeight === 1200,
          payload: {
            regions: [
              {
                box: [250, 150, 450, 850],
                type: 'dialogue',
                sourceText: 'THIS SWORD TECHNIQUE...',
                thaiText: 'วิชาดาบนี้ช่างลึกล้ำยิ่งนัก!',
                backgroundType: 'complex',
                speaker: 'Swordsman',
              },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const panel1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]', [[250, 150, 450, 850]]);
        const box = panel1.boxInspections[0];
        assert.equal(box.hasHardFlatRectangleArtifact, false, 'Gradient/art box must NOT have hard flat rectangle artifact');
        assert.equal(box.hasSmoothGradientClean, true, 'Gradient/art box must use smooth edge-interpolated background cleaning');
        assert.equal(box.textInk.hasTextInk, true, 'Gradient/art box must render readable Thai text ink');
        assert.equal(box.clipping.hasBorderClipping, false, 'Gradient/art Thai text must not clip');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F9] renders multi-level Thai vowels and tone marks (ก็/ที่/ผู้/พี่/ข้า/น้ำ) cleanly without clipping',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario('thai-tall-vowels');
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const panel0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[180, 120, 680, 880]]);
        const box = panel0.boxInspections[0];
        assert.equal(box.textInk.hasTextInk, true, 'Thai string with multi-level vowels/tone marks must render ink');
        assert.equal(box.clipping.hasBorderClipping, false, 'Multi-level Thai vowels/tone marks must not clip at box bounds');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F9] loads NotoSansThai fonts in Side Panel and preserves exact full-resolution original dimensions',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const fontLoaded = await sidePanelPage.evaluate(async () => {
          await document.fonts.ready;
          const faces = Array.from(document.fonts).map((f) => ({
            family: f.family.replace(/['"]/g, ''),
            weight: String(f.weight),
            status: f.status,
          }));
          return faces.some((f) => /NotoSansThai/i.test(f.family) && f.status === 'loaded');
        });
        assert.equal(fontLoaded, true, 'Bundled NotoSansThai font must be loaded in Side Panel');

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        const p1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]');
        assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 1400, origHeight: 1800 });
        assertFullResolutionRender({ actualWidth: p1.naturalWidth, actualHeight: p1.naturalHeight, origWidth: 800, origHeight: 1200 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 1 — F10 Side Panel Reader, Progress, หยุด, ดูต้นฉบับ, Retry, Font Size', () => {
  it(
    '[F10] renders translated panels in continuous vertical scroll layout in chapter order',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f10-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const layout = await sidePanelPage.evaluate(() => {
          const cards = [0, 1, 2, 3].map((i) => document.querySelector(`[data-panel-index="${i}"]`));
          const tops = cards.map((el) => (el ? el.getBoundingClientRect().top : null));
          const scroller =
            document.querySelector('#reader-container, #panels-container, main') ||
            document.scrollingElement ||
            document.documentElement;
          const beforeScroll = scroller.scrollTop;
          scroller.scrollTop = 200;
          const afterScroll = scroller.scrollTop;
          return {
            foundCount: cards.filter(Boolean).length,
            tops,
            scrollHeight: scroller.scrollHeight,
            clientHeight: scroller.clientHeight,
            beforeScroll,
            afterScroll,
          };
        });

        assert.equal(layout.foundCount, 4);
        assert.ok(
          layout.tops[0] < layout.tops[1] && layout.tops[1] < layout.tops[2] && layout.tops[2] < layout.tops[3],
          `Panels must be stacked vertically in DOM order: ${JSON.stringify(layout.tops)}`,
        );
        assert.ok(layout.scrollHeight > layout.clientHeight, 'Side Panel reader must overflow vertically for continuous scroll');
        assert.ok(layout.afterScroll > layout.beforeScroll, 'Continuous scroll container must scroll vertically');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F10] updates Thai progress bar to "<n> / <total> รูป" and "100%" upon completion',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f10-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const progress = await ext.getProgress();
        assertThaiProgressFormat(progress, { current: 4, total: 4, percent: 100 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F10] clicking หยุด (Stop) aborts remaining chapter translations immediately',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario({ name: 'slow', delayMs: 1200 });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f10-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });

        await ext.triggerTranslate({ waitForIdle: false });
        await waitForCondition(
          async () => srv.getTelemetry().counts.totalAiCalls >= 1,
          { timeoutMs: 10000, label: 'first slow AI request' },
        );

        await ext.clickStop();
        await new Promise((r) => setTimeout(r, 1500));

        const afterStopCalls = srv.getTelemetry().counts.totalAiCalls;
        assert.ok(
          afterStopCalls < 4,
          `Expected Stop to halt chapter before all 4 panels translated, got ${afterStopCalls} calls`,
        );
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F10] clicking ดูต้นฉบับ switches between original and translated panel images',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f10-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translatedImg = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        const originalImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', translatedImg, [100, 120, 320, 880]);
        const diffOrig = regionPixelDiff(translatedImg.data, originalImg.data, translatedImg.width, translatedImg.height, [100, 120, 320, 880]);
        assert.ok(diffOrig.diffPixels > 100, 'ดูต้นฉบับ must display original panel pixels');

        await ext.clickToggleOriginal();
        const restoredImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', originalImg, [100, 120, 320, 880]);
        const diffRestored = regionPixelDiff(translatedImg.data, restoredImg.data, translatedImg.width, translatedImg.height, [100, 120, 320, 880]);
        assert.ok(diffRestored.diffPixels < 50, 'Toggling back must restore translated panel pixels');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F10] Re-translate this panel retries only the targeted panel and font-size control resizes Thai text locally',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f10-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        const p1Before = await capturePanelRgba(sidePanelPage, '[data-panel-index="1"]');
        srv.queueProviderResponse({
          payload: {
            regions: [
              {
                box: [250, 150, 450, 850],
                type: 'dialogue',
                sourceText: 'RETRY PANEL 1',
                thaiText: 'กระบวนท่ากระบี่นี้ถูกแปลใหม่อีกครั้งแล้ว!',
                backgroundType: 'complex',
              },
            ],
            glossaryUpdates: [],
          },
        });
        await ext.clickRetranslatePanel(1);

        await waitForCondition(
          async () => srv.getTelemetry().counts.totalAiCalls === 1,
          { timeoutMs: 10000, label: 'single panel retranslate AI call' },
        );
        await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="1"]', p1Before, [250, 150, 450, 850]);
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 1, 'Re-translate must call Vision AI for only 1 panel');

        srv.resetTelemetry();
        await ext.setFontSize('small');
        const p0Small = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]'), [100, 120, 320, 880], 1200);
        await ext.setFontSize('large');
        const p0Large = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', p0Small, [100, 120, 320, 880]);
        const fontDiff = regionPixelDiff(p0Small.data, p0Large.data, p0Small.width, p0Small.height, [100, 120, 320, 880]);

        assert.ok(fontDiff.diffPixels > 50, `Font size small vs large must change rendered Thai pixels (diff=${fontDiff.diffPixels})`);
        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls, 'Font size change');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});
