import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  createSolidPng,
  createSolidBubblePng,
  createTallWebtoonPng,
  createInvalidImageBuffer,
} from './fixtures/pngBuilder.mjs';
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
      // retry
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

async function startCustomHtmlServer(routes) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const entry = routes.get(reqUrl.pathname);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const body = typeof entry.body === 'function' ? entry.body(reqUrl) : entry.body;
    res.writeHead(200, { 'Content-Type': entry.contentType });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe('Tier 2 — F6 Cache Invalidation & Zero-API Boundaries', () => {
  it(
    '[F6] cached chapter replays even when upstream image server returns 503 after initial translation',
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
          apiKey: 'f6-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        srv.setImageBehavior({
          statusMap: {
            '/images/mp-c2-p1.png': 503,
            '/images/mp-c2-p2-hd.png': 503,
            '/images/mp-c2-p3.png': 503,
          },
        });

        const sp = await ext.reopenSidePanel();
        const ready = await waitForCachedPanelsReady(sp, 3, 4000);
        if (!ready) {
          await ext.triggerTranslate({ waitForIdle: true });
        }

        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls, 'Offline/503 image server cache replay');
        const p0 = await inspectRenderedPanel(sp, '[data-panel-index="0"]');
        assert.equal(p0.complete, true);
        assert.equal(p0.untainted, true);
        assert.equal(p0.naturalWidth, 800);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F6] changing only apiKey does not invalidate cached chapter panels',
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
          apiKey: 'alpha-key-1',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        await ext.configureSettings({ apiKey: 'beta-key-2' });
        await ext.triggerTranslate({ waitForIdle: true });

        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls, 'apiKey-only change must hit cache');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F6] cycling fontSize small -> medium -> large re-renders locally with zero AI calls',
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
          apiKey: 'f6-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        srv.resetTelemetry();

        const initial = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.setFontSize('small');
        const smallImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', initial, [100, 120, 320, 880], 1500);
        await ext.setFontSize('medium');
        const medImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', smallImg, [100, 120, 320, 880], 1500);
        await ext.setFontSize('large');
        await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', medImg, [100, 120, 320, 880], 1500);

        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls, 'Font size cycling');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F6] Re-translate this panel invalidates only that panel while keeping sibling panels cached',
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
          apiKey: 'f6-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        const p0Before = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        srv.queueProviderResponse({
          payload: {
            regions: [
              {
                box: [100, 120, 320, 880],
                type: 'dialogue',
                sourceText: 'YANG KAI RETURNS!',
                thaiText: 'หยางไคกลับมาถึงสำนักแล้วในวันนี้!',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [],
          },
        });
        await ext.clickRetranslatePanel(0);

        await waitForCondition(
          async () => srv.getTelemetry().counts.totalAiCalls === 1,
          { timeoutMs: 10000, label: 'panel 0 retranslate call' },
        );
        await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', p0Before, [100, 120, 320, 880]);
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 1);

        // Reopen Side Panel -> updated panel 0 + sibling panels 1..2 all replay from cache with 0 new AI calls
        const reopened = await ext.reopenSidePanel();
        const ready = await waitForCachedPanelsReady(reopened, 3, 4000);
        if (!ready) {
          await ext.triggerTranslate({ waitForIdle: true });
        }
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 1, 'Sibling panels and retried panel must stay cached');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F6] modifying glossary invalidates cache and triggers fresh Vision AI calls with updated terms',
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
          apiKey: 'f6-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'Elder', target: 'ผู้อาวุโสสูงสุด', category: 'title' }],
          mode: 'replace',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 3);
        const prompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.ok(prompt.includes('ผู้อาวุโสสูงสุด'));
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 2 — F7 Per-Series Glossary Prefix & Merge Corner Cases', () => {
  it(
    '[F7] longest-prefix matching respects path boundaries (/series/foo does NOT match /series/foo-2)',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let custom = null;
      let ext = null;
      try {
        srv = await startMockServer();
        const panelPng = createSolidBubblePng({ width: 800, height: 1000, text: 'BOUNDARY CHECK' });
        custom = await startCustomHtmlServer(
          new Map([
            [
              '/series/foo/chapter-1',
              {
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><html><body><img src="/img.png"></body></html>`,
              },
            ],
            [
              '/series/foo-2/chapter-1',
              {
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><html><body><img src="/img.png"></body></html>`,
              },
            ],
            ['/img.png', { contentType: 'image/png', body: panelPng }],
          ]),
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        await ext.openChapterAndSidePanel(`${custom.baseUrl}/series/foo/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f7-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.configureGlossary({
          seriesPrefix: `${custom.baseUrl}/series/foo`,
          entries: [{ source: 'FooSect', target: 'สำนักฟู', category: 'sect' }],
          mode: 'replace',
        });

        await ext.openChapterAndSidePanel(`${custom.baseUrl}/series/foo-2/chapter-1`);
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.totalAiCalls, 1);
        const prompt = `${tel.calls[0].systemPrompt}\n${tel.calls[0].userPrompt}`;
        assert.equal(prompt.includes('FooSect'), false, '/series/foo glossary must not match /series/foo-2');
        assert.equal(prompt.includes('สำนักฟู'), false);
      } finally {
        await ext?.close();
        await custom?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F7] chapter URL containing query string and hash still matches parent series glossary prefix',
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
          apiKey: 'f7-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'QuerySect', target: 'สำนักคิวรี', category: 'sect' }],
          mode: 'replace',
        });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2?page=3#top`);
        await ext.triggerTranslate({ waitForIdle: true });

        const prompt = `${srv.getTelemetry().calls[0].systemPrompt}\n${srv.getTelemetry().calls[0].userPrompt}`;
        assert.ok(prompt.includes('QuerySect') && prompt.includes('สำนักคิวรี'));
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F7] auto-discovered glossaryUpdates from Vision AI persist across chapters of the same series',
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
          apiKey: 'f7-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        // Default wuxia scenario returns glossaryUpdates: Yang Kai -> หยางไค, Azure Cloud Sect -> สำนักเมฆคราม
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.triggerTranslate({ waitForIdle: true });

        const prompt = `${srv.getTelemetry().calls[0].systemPrompt}\n${srv.getTelemetry().calls[0].userPrompt}`;
        assert.ok(
          prompt.includes('หยางไค') && prompt.includes('สำนักเมฆคราม'),
          'Auto-discovered glossaryUpdates from chapter-1 must persist into chapter-2 prompts',
        );
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F7] manual user glossary entry is NOT overwritten by conflicting AI glossaryUpdates',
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
          apiKey: 'f7-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [{ source: 'Yang Kai', target: 'หยางไค (กำหนดเอง)', category: 'character' }],
          mode: 'replace',
        });
        // Default wuxia response sends conflicting glossaryUpdates: Yang Kai -> หยางไค
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.triggerTranslate({ waitForIdle: true });

        const prompt = `${srv.getTelemetry().calls[0].systemPrompt}\n${srv.getTelemetry().calls[0].userPrompt}`;
        assert.ok(prompt.includes('หยางไค (กำหนดเอง)'), 'Manual glossary edit must not be overwritten by AI glossaryUpdates');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F7] ignores empty/whitespace-only glossary inputs without corrupting saved valid entries',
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
          apiKey: 'f7-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/martial-peak`,
          entries: [
            { source: 'ValidTerm', target: 'คำศัพท์ถูกต้อง', category: 'other' },
            { source: '   ', target: '   ', category: 'other' },
          ],
          mode: 'replace',
        });

        await ext.triggerTranslate({ waitForIdle: true });
        const prompt = `${srv.getTelemetry().calls[0].systemPrompt}\n${srv.getTelemetry().calls[0].userPrompt}`;
        assert.ok(prompt.includes('ValidTerm') && prompt.includes('คำศัพท์ถูกต้อง'));
        assert.equal(sidePanelPage.isClosed(), false);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 2 — F8 Lazy-Load Extraction & Failure Boundaries', () => {
  it(
    '[F8] resolves real data-src URL when img src is a 1x1 placeholder.gif',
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
          apiKey: 'f8-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        // Panel 1 on mp-c1 uses src=placeholder.gif and data-src=mp-c1-p2.png (800x1200)
        assert.equal(tel.calls[1].imageWidth, 800);
        assert.equal(tel.calls[1].imageHeight, 1200);
        const p1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]');
        assertFullResolutionRender({ actualWidth: p1.naturalWidth, actualHeight: p1.naturalHeight, origWidth: 800, origHeight: 1200 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F8] selects highest-width candidate in srcset and data-srcset regardless of descriptor order',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let custom = null;
      let ext = null;
      try {
        srv = await startMockServer();
        const lowPng = createSolidBubblePng({ width: 400, height: 533, text: 'LOW', textScale: 2 });
        const hdPng = createSolidBubblePng({ width: 1200, height: 1600, text: 'HD', textScale: 4 });
        custom = await startCustomHtmlServer(
          new Map([
            [
              '/series/srcset-order/chapter-1',
              {
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><html><body>
                  <img srcset="/low.png 400w, /hd.png 1200w" src="/low.png">
                  <img data-srcset="/hd.png 1200w, /low.png 400w">
                </body></html>`,
              },
            ],
            ['/low.png', { contentType: 'image/png', body: lowPng }],
            ['/hd.png', { contentType: 'image/png', body: hdPng }],
          ]),
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${custom.baseUrl}/series/srcset-order/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        for (const idx of [0, 1]) {
          const panel = await inspectRenderedPanel(sidePanelPage, `[data-panel-index="${idx}"]`);
          assertFullResolutionRender({
            actualWidth: panel.naturalWidth,
            actualHeight: panel.naturalHeight,
            origWidth: 1200,
            origHeight: 1600,
            label: `srcset panel ${idx}`,
          });
        }
      } finally {
        await ext?.close();
        await custom?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F8] handles 503 image fetch failure and corrupted broken.png bytes without aborting healthy panels',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          statusMap: { '/images/mp-c2-p1.png': 503 },
          overrideBuffers: { '/images/mp-c2-p3.png': createInvalidImageBuffer() },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });

        await ext.triggerTranslate({ waitForIdle: false });
        await waitForCondition(
          async () => {
            const btnReady = await sidePanelPage.evaluate(() => {
              const btn = document.querySelector('#translate-btn');
              return Boolean(btn && !btn.disabled);
            });
            return btnReady && srv.getTelemetry().counts.totalAiCalls >= 1;
          },
          { timeoutMs: 20000, label: 'healthy panel 1 to complete despite 503 & broken.png' },
        );

        const p1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]');
        assert.equal(p1.untainted, true);
        assertFullResolutionRender({ actualWidth: p1.naturalWidth, actualHeight: p1.naturalHeight, origWidth: 1200, origHeight: 1600 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F8] preserves exact DOM order across duplicate image URLs and multiple canvas panels',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let custom = null;
      let ext = null;
      try {
        srv = await startMockServer();
        const imgPng = createSolidBubblePng({ width: 800, height: 1200, text: 'DUP URL' });
        custom = await startCustomHtmlServer(
          new Map([
            [
              '/series/order/chapter-1',
              {
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><html><body>
                  <canvas id="c1" width="600" height="800"></canvas>
                  <img src="/shared.png" alt="First">
                  <img src="/shared.png" alt="Duplicate">
                  <canvas id="c2" width="700" height="900"></canvas>
                  <script>
                    for (const id of ['c1', 'c2']) {
                      const c = document.getElementById(id);
                      const ctx = c.getContext('2d');
                      ctx.fillStyle = '#ffffff';
                      ctx.fillRect(0, 0, c.width, c.height);
                    }
                  </script>
                </body></html>`,
              },
            ],
            ['/shared.png', { contentType: 'image/png', body: imgPng }],
          ]),
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${custom.baseUrl}/series/order/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const expected = [
          [600, 800],
          [800, 1200],
          [800, 1200],
          [700, 900],
        ];
        for (let i = 0; i < expected.length; i++) {
          const panel = await inspectRenderedPanel(sidePanelPage, `[data-panel-index="${i}"]`);
          assertFullResolutionRender({
            actualWidth: panel.naturalWidth,
            actualHeight: panel.naturalHeight,
            origWidth: expected[i][0],
            origHeight: expected[i][1],
            label: `ordered panel ${i}`,
          });
        }
      } finally {
        await ext?.close();
        await custom?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F8] handles zero-panel page (only <=64px UI icons) gracefully without hanging or firing AI calls',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let custom = null;
      let ext = null;
      try {
        srv = await startMockServer();
        const icon32 = createSolidPng({ width: 32, height: 32, color: [80, 90, 200, 255] });
        const icon64 = createSolidPng({ width: 64, height: 64, color: [100, 180, 120, 255] });
        custom = await startCustomHtmlServer(
          new Map([
            [
              '/series/empty/chapter-1',
              {
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><html><body>
                  <header><img src="/i32.png" width="32" height="32"><img src="/i64.png" width="64" height="64"></header>
                  <main><p>No comic panels here.</p></main>
                </body></html>`,
              },
            ],
            ['/i32.png', { contentType: 'image/png', body: icon32 }],
            ['/i64.png', { contentType: 'image/png', body: icon64 }],
          ]),
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${custom.baseUrl}/series/empty/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f8-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });

        await ext.triggerTranslate({ waitForIdle: false });
        await waitForCondition(
          async () =>
            sidePanelPage.evaluate(() => {
              const btn = document.querySelector('#translate-btn');
              return Boolean(btn && !btn.disabled);
            }),
          { timeoutMs: 8000, label: 'translate button to recover on zero-panel page' },
        );

        assert.equal(srv.getTelemetry().counts.totalAiCalls, 0, 'Zero-panel page must incur 0 Vision AI calls');
        assert.equal(await sidePanelPage.locator('[data-panel-index]').count(), 0);
      } finally {
        await ext?.close();
        await custom?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 2 — F9 Canvas Geometry, Thai Typography & Background Boundaries', () => {
  it(
    '[F9] thin edge-touching box [10, 10, 160, 990] renders Thai text without out-of-bounds crash or border clipping',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.queueProviderResponse({
          payload: {
            regions: [
              {
                box: [10, 10, 160, 990],
                type: 'dialogue',
                sourceText: 'EDGE TEST',
                thaiText: 'ข้อความติดขอบภาพก็ยังอ่านชัดเจน',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[10, 10, 160, 990]]);
        assert.equal(p0.boxInspections[0].textInk.hasTextInk, true);
        assert.equal(p0.boxInspections[0].clipping.hasBorderClipping, false);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F9] long multi-line Thai paragraph with stacked tone marks fits inside narrow box [200, 250, 520, 750] without clipping',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.queueProviderResponse({
          payload: {
            regions: [
              {
                box: [200, 250, 520, 750],
                type: 'dialogue',
                sourceText: 'LONG PARAGRAPH',
                thaiText: 'ก็ที่ผู้พี่ข้าดื่มน้ำนี้เพื่อรู้ความจริงอันยิ่งใหญ่ของสำนักเมฆครามเถิดนะศิษย์น้อง',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[200, 250, 520, 750]]);
        assert.equal(p0.boxInspections[0].textInk.hasTextInk, true);
        assert.equal(p0.boxInspections[0].clipping.hasBorderClipping, false);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F9] dark saturated forest gradient (fq-c1-p3.png) cleans smoothly without hard flat rectangle artifact',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.queueProviderResponse({
          when: (entry) => entry.imageWidth === 800 && entry.imageHeight === 1200,
          payload: {
            regions: [
              {
                box: [250, 150, 450, 850],
                type: 'dialogue',
                sourceText: 'ANCIENT FOREST SPIRIT',
                thaiText: 'วิญญาณแห่งป่าโบราณกำลังตื่นขึ้นแล้ว!',
                backgroundType: 'complex',
              },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'fantasy',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const p2 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="2"]', [[250, 150, 450, 850]]);
        assert.equal(p2.boxInspections[0].hasHardFlatRectangleArtifact, false);
        assert.equal(p2.boxInspections[0].hasSmoothGradientClean, true);
        assert.equal(p2.boxInspections[0].textInk.hasTextInk, true);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F9] ultra-tall 1600x5000 webtoon renders untainted at full 1600x5000 across solid and gradient bands',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/mp-c2-p1.png': createTallWebtoonPng({ width: 1600, height: 5000 }),
          },
        });
        srv.queueProviderResponse({
          payload: {
            regions: [
              { box: [80, 120, 220, 880], type: 'dialogue', sourceText: 'WELCOME TO THE TOWER', thaiText: 'ยินดีต้อนรับสู่หอคอย', backgroundType: 'solid' },
              { box: [380, 120, 520, 880], type: 'dialogue', sourceText: 'WATCH YOUR STEP', thaiText: 'จงระวังฝีเท้าของเจ้าให้ดี', backgroundType: 'complex' },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f9-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const p0 = await inspectRenderedPanel(
          sidePanelPage,
          '[data-panel-index="0"]',
          [
            [80, 120, 220, 880],
            [380, 120, 520, 880],
          ],
        );
        assert.equal(p0.untainted, true);
        assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 1600, origHeight: 5000 });
        assert.equal(p0.boxInspections[0].textInk.hasTextInk, true);
        assert.equal(p0.boxInspections[1].textInk.hasTextInk, true);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F9] large fontScale (fontSize: large) shrinks/wraps Thai text cleanly inside box bounds without clipping',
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
          apiKey: 'f9-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
          fontSize: 'large',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[180, 120, 680, 880]]);
        assert.equal(p0.boxInspections[0].textInk.hasTextInk, true);
        assert.equal(p0.boxInspections[0].clipping.hasBorderClipping, false);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 2 — F10 Side Panel Reader Controls & Recovery Corner Cases', () => {
  it(
    '[F10] double-toggling ดูต้นฉบับ quickly restores translated pixels cleanly with 0 AI calls',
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
          apiKey: 'f10-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        srv.resetTelemetry();

        const translated = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        await ext.clickToggleOriginal();
        await new Promise((r) => setTimeout(r, 300));

        const after = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        const diff = regionPixelDiff(translated.data, after.data, translated.width, translated.height, [100, 120, 320, 880]);
        assert.ok(diff.diffPixels < 50, `Double toggle must restore translated view cleanly (diffPixels=${diff.diffPixels})`);
        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F10] aborting mid-chapter with หยุด followed by re-clicking แปลหน้านี้ completes chapter to 100%',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario({ name: 'slow', delayMs: 1200 });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f10-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });

        await ext.triggerTranslate({ waitForIdle: false });
        await waitForCondition(
          async () => srv.getTelemetry().counts.totalAiCalls >= 1,
          { timeoutMs: 10000, label: 'slow AI call start' },
        );
        await ext.clickStop();
        await new Promise((r) => setTimeout(r, 400));

        srv.setScenario('default');
        await ext.triggerTranslate({ waitForIdle: true });
        assertThaiProgressFormat(await ext.getProgress(), { current: 3, total: 3, percent: 100 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F10] Re-translate this panel on the last panel scrolls into view, updates pixels, and makes 1 AI call',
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
          apiKey: 'f10-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        srv.resetTelemetry();
        const lastBefore = await capturePanelRgba(sidePanelPage, '[data-panel-index="3"]');
        srv.queueProviderResponse({
          payload: {
            regions: [
              {
                box: [100, 120, 320, 880],
                type: 'dialogue',
                sourceText: 'WAIT FOR ME!',
                thaiText: 'รอข้าด้วยสิ! ข้ากำลังจะตามเจ้าไปเดี๋ยวนี้!',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [],
          },
        });
        await ext.clickRetranslatePanel(3);

        await waitForCondition(
          async () => srv.getTelemetry().counts.totalAiCalls === 1,
          { timeoutMs: 10000, label: 'last panel retranslate AI call' },
        );
        const lastAfter = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="3"]', lastBefore, [100, 120, 320, 880]);
        const diff = regionPixelDiff(lastBefore.data, lastAfter.data, lastBefore.width, lastBefore.height, [100, 120, 320, 880]);
        assert.ok(diff.diffPixels > 25, 'Last panel pixels must update after re-translate');
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 1);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F10] switching active chapter tab (4 panels -> 3 panels) resets reader list and progress without stale panels',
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
          apiKey: 'f10-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        assertThaiProgressFormat(await ext.getProgress(), { current: 4, total: 4, percent: 100 });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.triggerTranslate({ waitForIdle: true });
        assertThaiProgressFormat(await ext.getProgress(), { current: 3, total: 3, percent: 100 });
        assert.equal(await sidePanelPage.locator('[data-panel-index]').count(), 3, 'No stale 4th panel from previous chapter may remain');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F10] cycling fontSize small -> large -> medium produces measurably distinct text pixel footprints with 0 AI calls',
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
          apiKey: 'f10-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        srv.resetTelemetry();

        const base = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.setFontSize('small');
        const smallImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', base, [100, 120, 320, 880], 1500);
        await ext.setFontSize('large');
        const largeImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', smallImg, [100, 120, 320, 880]);
        await ext.setFontSize('medium');
        const mediumImg = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', largeImg, [100, 120, 320, 880]);

        const diffSL = regionPixelDiff(smallImg.data, largeImg.data, smallImg.width, smallImg.height, [100, 120, 320, 880]);
        const diffLM = regionPixelDiff(largeImg.data, mediumImg.data, largeImg.width, largeImg.height, [100, 120, 320, 880]);

        assert.ok(diffSL.diffPixels > 50, `small vs large must differ (diff=${diffSL.diffPixels})`);
        assert.ok(diffLM.diffPixels > 50, `large vs medium must differ (diff=${diffLM.diffPixels})`);
        assertZeroRepeatAiCalls(0, srv.getTelemetry().counts.totalAiCalls);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});
