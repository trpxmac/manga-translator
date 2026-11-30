import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { startMockServer } from './helpers/mockServer.mjs';
import { launchExtensionContext } from './helpers/extensionRunner.mjs';
import { inspectRenderedPanel, extractPanelImageData } from './helpers/canvasVerifier.mjs';
import {
  assertApiResizedJpeg,
  assertFullResolutionRender,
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
  return { diffPixels, totalPixels, diffRatio: totalPixels > 0 ? diffPixels / totalPixels : 0 };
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
      // retry until rendered
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return capturePanelRgba(sp, selector);
}

async function waitForCachedPanelsReady(sp, expectedCount, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await sp.locator('[data-panel-index]').count();
    if (count >= expectedCount) {
      const first = await inspectRenderedPanel(sp, '[data-panel-index="0"]');
      if (first.found && first.complete && first.untainted) return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

describe('Tier 1 — F3 Dual-Resolution Pipeline (API Resize vs Full-Res Render)', () => {
  it(
    '[F3] resizes 1400x1800 solid-bubble panel to <=1000px JPEG for Vision AI while rendering 1400x1800 full-res',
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
          apiKey: 'f3-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 4);
        assertApiResizedJpeg({
          width: tel.calls[0].imageWidth,
          height: tel.calls[0].imageHeight,
          mimeType: tel.calls[0].imageMimeType,
          origWidth: 1400,
          origHeight: 1800,
          maxWidth: 1000,
        });

        const rendered = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assert.equal(rendered.untainted, true);
        assertFullResolutionRender({
          actualWidth: rendered.naturalWidth,
          actualHeight: rendered.naturalHeight,
          origWidth: 1400,
          origHeight: 1800,
          label: 'mp-c1-p1',
        });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F3] resizes 1200x1600 HD srcset panel to <=1000px JPEG while rendering 1200x1600 full-res',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'openai',
          apiKey: 'f3-key',
          baseUrl: `${srv.baseUrl}/openai`,
          model: 'gpt-4o-mini',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 3);
        assertApiResizedJpeg({
          width: tel.calls[1].imageWidth,
          height: tel.calls[1].imageHeight,
          mimeType: tel.calls[1].imageMimeType,
          origWidth: 1200,
          origHeight: 1600,
          maxWidth: 1000,
        });

        const rendered = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]');
        assertFullResolutionRender({
          actualWidth: rendered.naturalWidth,
          actualHeight: rendered.naturalHeight,
          origWidth: 1200,
          origHeight: 1600,
          label: 'mp-c2-p2-hd',
        });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F3] resizes 1600x1200 landscape wide panel to <=1000px JPEG while rendering 1600x1200 full-res',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/edge-cases/chapter-1`);
        await ext.configureSettings({
          provider: 'claude',
          apiKey: 'f3-key',
          baseUrl: `${srv.baseUrl}/claude`,
          model: 'claude-3-5-sonnet-latest',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 3);
        assertApiResizedJpeg({
          width: tel.calls[1].imageWidth,
          height: tel.calls[1].imageHeight,
          mimeType: tel.calls[1].imageMimeType,
          origWidth: 1600,
          origHeight: 1200,
          maxWidth: 1000,
        });

        const rendered = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]');
        assertFullResolutionRender({
          actualWidth: rendered.naturalWidth,
          actualHeight: rendered.naturalHeight,
          origWidth: 1600,
          origHeight: 1200,
          label: 'edge-hi-res-wide',
        });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F3] keeps <=1000px panel (800x1200) at or below original width without upscaling and renders 800x1200',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f3-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assertApiResizedJpeg({
          width: tel.calls[0].imageWidth,
          height: tel.calls[0].imageHeight,
          mimeType: tel.calls[0].imageMimeType,
          origWidth: 800,
          origHeight: 1200,
          maxWidth: 800,
        });

        const rendered = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assertFullResolutionRender({
          actualWidth: rendered.naturalWidth,
          actualHeight: rendered.naturalHeight,
          origWidth: 800,
          origHeight: 1200,
          label: 'mp-c2-p1',
        });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F3] preserves aspect ratio for 800x3600 tall webtoon JPEG while rendering full 800x3600',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/edge-cases/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f3-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assertApiResizedJpeg({
          width: tel.calls[0].imageWidth,
          height: tel.calls[0].imageHeight,
          mimeType: tel.calls[0].imageMimeType,
          origWidth: 800,
          origHeight: 3600,
          maxWidth: 800,
        });

        const rendered = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assertFullResolutionRender({
          actualWidth: rendered.naturalWidth,
          actualHeight: rendered.naturalHeight,
          origWidth: 800,
          origHeight: 3600,
          label: 'edge-tall-webtoon',
        });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 1 — F4 Style Modes (กำลังภายใน, ทั่วไป, แฟนตาซี) & Visual Context', () => {
  it(
    '[F4] Wuxia (กำลังภายใน) mode injects Wuxia register rules (ข้า/เจ้า/ท่าน/ศิษย์พี่) and renders Wuxia output',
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
          apiKey: 'f4-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const combinedPrompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.match(combinedPrompt, /(กำลังภายใน|wuxia|murim)/i);
        assert.match(combinedPrompt, /(ข้า|เจ้า|ท่าน|ศิษย์พี่)/);

        const inspected = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[100, 120, 320, 880]]);
        assert.equal(inspected.boxInspections[0].textInk.hasTextInk, true);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F4] General (ทั่วไป) mode sends general translation prompt distinct from Wuxia mode',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        await ext.configureSettings({
          provider: 'openai',
          apiKey: 'f4-key',
          baseUrl: `${srv.baseUrl}/openai`,
          model: 'gpt-4o-mini',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const combinedPrompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.match(combinedPrompt, /(ทั่วไป|general|natural|ปกติ)/i);
        assert.doesNotMatch(tel.calls[0].systemPrompt, /(กำลังภายใน|wuxia|murim)/i);

        const inspected = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[100, 120, 320, 880]]);
        assert.equal(inspected.boxInspections[0].textInk.hasTextInk, true);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F4] Fantasy (แฟนตาซี) mode sends fantasy style instructions on fantasy chapter',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'claude',
          apiKey: 'f4-key',
          baseUrl: `${srv.baseUrl}/claude`,
          model: 'claude-3-5-sonnet-latest',
          styleMode: 'fantasy',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 4);
        const combinedPrompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.match(combinedPrompt, /(แฟนตาซี|fantasy)/i);

        const inspected = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]', [[680, 160, 880, 840]]);
        assert.equal(inspected.boxInspections[0].textInk.hasTextInk, true);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F4] attaches panel image bytes to every Vision AI request for speaker and visual context understanding',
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
          apiKey: 'f4-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 4);
        for (let i = 0; i < tel.calls.length; i++) {
          assert.ok(tel.calls[i].imageByteLength > 1000, `Call ${i} must attach real image bytes`);
          assert.ok(tel.calls[i].imageWidth > 0 && tel.calls[i].imageHeight > 0, `Call ${i} must decode valid dimensions`);
        }
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F4] propagates discovered character/sect context across sequential panels in a chapter',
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
          apiKey: 'f4-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 4);
        // Panel 0 default wuxia response returns glossaryUpdates for Yang Kai -> หยางไค and Azure Cloud Sect -> สำนักเมฆคราม
        const laterPrompts = tel.calls
          .slice(1)
          .map((c) => `${c.systemPrompt}\n${c.userPrompt}`)
          .join('\n');
        assert.ok(
          laterPrompts.includes('หยางไค') || laterPrompts.includes('สำนักเมฆคราม') || laterPrompts.includes('Yang Kai'),
          'Expected character/sect terminology from earlier panel to propagate into subsequent panel prompts',
        );
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 1 — F5 Skip/Preserve SFX & Stray Single-Letter Filter', () => {
  it(
    '[F5] skipSfx=true includes SFX preservation instructions in Vision AI prompt',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f5-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'fantasy',
          skipSfx: true,
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const combined = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.match(combined, /(sfx|sound\s*effect|เสียงประกอบ)/i);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F5] skipSfx=true preserves SFX boxes (STEP/BOOM) unmodified while translating dialogue box',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario('fantasy-sfx');
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f5-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'fantasy',
          skipSfx: true,
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translatedImg = await capturePanelRgba(sidePanelPage, '[data-panel-index="1"]');
        await ext.clickToggleOriginal();
        const originalImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="1"]', translatedImg, [680, 160, 880, 840]);

        const stepSfxDiff = regionPixelDiff(translatedImg.data, originalImg.data, translatedImg.width, translatedImg.height, [80, 80, 210, 920]);
        const boomSfxDiff = regionPixelDiff(translatedImg.data, originalImg.data, translatedImg.width, translatedImg.height, [260, 80, 390, 920]);
        const dialogueDiff = regionPixelDiff(translatedImg.data, originalImg.data, translatedImg.width, translatedImg.height, [680, 160, 880, 840]);

        assert.ok(stepSfxDiff.diffRatio < 0.01, `STEP SFX region should be preserved when skipSfx=true (diffRatio=${stepSfxDiff.diffRatio})`);
        assert.ok(boomSfxDiff.diffRatio < 0.01, `BOOM SFX region should be preserved when skipSfx=true (diffRatio=${boomSfxDiff.diffRatio})`);
        assert.ok(dialogueDiff.diffPixels > 100, `Dialogue region must be translated (diffPixels=${dialogueDiff.diffPixels})`);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F5] skipSfx=false translates SFX regions alongside dialogue boxes',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario('fantasy-sfx');
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f5-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'fantasy',
          skipSfx: false,
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translatedImg = await capturePanelRgba(sidePanelPage, '[data-panel-index="1"]');
        await ext.clickToggleOriginal();
        const originalImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="1"]', translatedImg, [680, 160, 880, 840]);

        const stepSfxDiff = regionPixelDiff(translatedImg.data, originalImg.data, translatedImg.width, translatedImg.height, [80, 80, 210, 920]);
        const dialogueDiff = regionPixelDiff(translatedImg.data, originalImg.data, translatedImg.width, translatedImg.height, [680, 160, 880, 840]);

        assert.ok(stepSfxDiff.diffPixels > 50, `SFX region must be rendered when skipSfx=false (diffPixels=${stepSfxDiff.diffPixels})`);
        assert.ok(dialogueDiff.diffPixels > 100, `Dialogue region must be rendered (diffPixels=${dialogueDiff.diffPixels})`);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F5] filters out stray single letter "A" -> "เอ" even when mock Vision AI leaks it',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario('lone-a-leak');
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f5-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translatedImg = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        const originalImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', translatedImg, [360, 140, 580, 860]);

        const loneADiff = regionPixelDiff(translatedImg.data, originalImg.data, translatedImg.width, translatedImg.height, [100, 80, 180, 160]);
        const dialogueDiff = regionPixelDiff(translatedImg.data, originalImg.data, translatedImg.width, translatedImg.height, [360, 140, 580, 860]);

        assert.ok(loneADiff.diffRatio < 0.01, `Stray single-letter "A" box must NOT be painted over with "เอ" (diffRatio=${loneADiff.diffRatio})`);
        assert.ok(dialogueDiff.diffPixels > 100, `Real dialogue box must still render (diffPixels=${dialogueDiff.diffPixels})`);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F5] outgoing Vision AI prompt instructs ignoring single stray letters and OCR noise',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'openai',
          apiKey: 'f5-key',
          baseUrl: `${srv.baseUrl}/openai`,
          model: 'gpt-4o-mini',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const combined = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.match(combined, /(single|stray|lone|ตัวอักษรเดี่ยว|noise)/i);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 1 — F6 Local Caching & Zero-API Operations', () => {
  it(
    '[F6] reopening Side Panel on translated chapter replays cached panels with zero repeat AI calls',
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
          apiKey: 'f6-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 4);

        srv.resetTelemetry();
        const sp = await ext.reopenSidePanel();
        const restored = await waitForCachedPanelsReady(sp, 4);
        if (!restored) {
          await ext.triggerTranslate({ waitForIdle: true });
        }

        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls, 'Side Panel reopen cache');
        const panel0 = await inspectRenderedPanel(sp, '[data-panel-index="0"]');
        assert.equal(panel0.complete, true);
        assert.equal(panel0.untainted, true);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F6] toggling ดูต้นฉบับ back and forth incurs zero repeat Vision AI calls',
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
          apiKey: 'f6-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        srv.resetTelemetry();

        const translated = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', translated, [100, 120, 320, 880]);
        await ext.clickToggleOriginal();
        await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');

        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls, 'View Original toggle');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F6] changing Side Panel font size re-renders cached panels with zero repeat Vision AI calls',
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
          apiKey: 'f6-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        srv.resetTelemetry();

        const before = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.setFontSize('small');
        const smallImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', before, [100, 120, 320, 880]);
        await ext.setFontSize('large');
        await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', smallImg, [100, 120, 320, 880]);

        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls, 'Font size live re-render');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F6] returning to previously translated chapter-1 after translating chapter-2 hits cache with zero AI calls',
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
          apiKey: 'f6-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.triggerTranslate({ waitForIdle: true });
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 7);

        srv.resetTelemetry();
        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        const restored = await waitForCachedPanelsReady(sidePanelPage, 4, 3000);
        if (!restored) {
          await ext.triggerTranslate({ waitForIdle: true });
        }

        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls, 'Cross-chapter return cache hit');
        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assert.equal(p0.naturalWidth, 1400);
        assert.equal(p0.naturalHeight, 1800);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F6] changing styleMode invalidates cached panels and triggers fresh Vision AI calls',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f6-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 3);

        srv.resetTelemetry();
        await ext.configureSettings({ styleMode: 'general' });
        await ext.triggerTranslate({ waitForIdle: true });

        assert.equal(srv.getTelemetry().counts.totalAiCalls, 3, 'Changing styleMode must invalidate cache and re-translate all 3 panels');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 1 — F7 Persistent Per-Series Glossary & Editor UI', () => {
  it(
    '[F7] saves per-series glossary entry via UI and injects it into Vision AI prompt',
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
          apiKey: 'f7-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'Spirit Stone', target: 'ศิลาวิญญาณ', category: 'item' }],
          mode: 'replace',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const prompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.ok(prompt.includes('Spirit Stone') && prompt.includes('ศิลาวิญญาณ'), 'Saved glossary term must be injected into Vision AI prompt');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F7] automatically reuses saved per-series glossary across chapter-1 and chapter-2',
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
          apiKey: 'f7-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'Heavenly Sword', target: 'กระบี่สวรรค์', category: 'skill' }],
          mode: 'replace',
        });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const prompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.ok(prompt.includes('Heavenly Sword') && prompt.includes('กระบี่สวรรค์'), 'Glossary must carry over to chapter-2 of same series');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F7] isolates glossary entries by series URL prefix across unrelated series',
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
          apiKey: 'f7-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'fantasy',
        });
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'Crimson Pill', target: 'โอสถชาด', category: 'item' }],
          mode: 'replace',
        });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const prompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.equal(prompt.includes('Crimson Pill'), false, 'Martial Peak glossary must not leak into Fantasy Quest');
        assert.equal(prompt.includes('โอสถชาด'), false, 'Martial Peak glossary translation must not leak into Fantasy Quest');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F7] manually editing a glossary entry updates subsequent translation prompt context',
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
          apiKey: 'f7-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'Yang Kai', target: 'หยางไค', category: 'character' }],
          mode: 'replace',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'Yang Kai', target: 'หยางไค (ประมุขยอดยุทธ์)', category: 'character' }],
          mode: 'replace',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.ok(tel.counts.totalAiCalls > 0, 'Edited glossary must trigger updated translation');
        const prompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.ok(prompt.includes('หยางไค (ประมุขยอดยุทธ์)'), 'Edited glossary target must appear in subsequent prompt');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F7] deleting a glossary entry removes it from storage and subsequent Vision AI prompts',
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
          apiKey: 'f7-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'Old Demon', target: 'มารเฒ่า', category: 'character' }],
          mode: 'replace',
        });

        // Delete all entries and reopen Side Panel to verify persistence of deletion
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [],
          mode: 'replace',
        });
        await ext.reopenSidePanel();
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const prompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.equal(prompt.includes('Old Demon'), false, 'Deleted glossary source must not appear in prompt');
        assert.equal(prompt.includes('มารเฒ่า'), false, 'Deleted glossary target must not appear in prompt');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});
