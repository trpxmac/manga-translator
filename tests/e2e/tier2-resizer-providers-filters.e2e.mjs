import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createSolidBubblePng,
  createTallWebtoonPng,
} from './fixtures/pngBuilder.mjs';
import { startMockServer } from './helpers/mockServer.mjs';
import {
  launchExtensionContext,
  resolveChromiumExecutable,
  resolveSidePanelPath,
} from './helpers/extensionRunner.mjs';
import { inspectRenderedPanel, extractPanelImageData } from './helpers/canvasVerifier.mjs';
import {
  assertApiResizedJpeg,
  assertFullResolutionRender,
  assertWuxiaRegister,
  assertNoStrayLetterTranslation,
  assertThaiProgressFormat,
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
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return capturePanelRgba(sp, selector);
}

describe('Tier 2 — F1 Extension Manifest, Startup & Architecture Boundaries', () => {
  it(
    '[F1] launchExtensionContext fails explicitly on missing directory or directory lacking manifest.json',
    async () => {
      await assert.rejects(
        () => launchExtensionContext({ extensionDir: path.join(PROJECT_ROOT, 'nonexistent-ext-dir-xyz') }),
        /does not exist/i,
      );
      await assert.rejects(
        () => launchExtensionContext({ extensionDir: path.join(PROJECT_ROOT, 'icons') }),
        /manifest\.json not found/i,
      );
    },
  );

  it(
    '[F1] resolveChromiumExecutable never returns chromium_headless_shell and selects highest Chromium revision',
    () => {
      const hostExec = resolveChromiumExecutable();
      if (hostExec) {
        assert.doesNotMatch(hostExec, /headless[-_]shell/i);
        assert.equal(fs.existsSync(hostExec), true);
      }

      const fakeRoot = 'C:\\fake\\ms-playwright';
      const oldExe = `${fakeRoot}\\chromium-1140\\chrome-win64\\chrome.exe`;
      const newExe = `${fakeRoot}\\chromium-1158\\chrome-win64\\chrome.exe`;
      const shellExe = `${fakeRoot}\\chromium_headless_shell-1160\\chrome-win64\\chrome.exe`;

      const picked = resolveChromiumExecutable({
        localAppData: 'C:\\fake',
        platform: 'win32',
        readdirSync: () => ['chromium-1140', 'chromium-1158', 'chromium_headless_shell-1160'],
        existsSync: (p) => p === oldExe || p === newExe || p === shellExe,
        env: {},
      });
      assert.equal(picked, newExe);

      const rejectedExplicit = resolveChromiumExecutable({
        executablePath: shellExe,
        localAppData: 'C:\\nonexistent',
        existsSync: () => true,
        env: {},
      });
      assert.equal(rejectedExplicit, null);
    },
  );

  it(
    '[F1] manifest.json enforces MV3 security hygiene (no auto content_scripts, no unsafe-eval, resolveSidePanelPath normalizes slashes)',
    () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'manifest.json'), 'utf8'));
      assert.equal(manifest.content_scripts, undefined, 'Extension must inject on demand via scripting, not static content_scripts');
      const csp = JSON.stringify(manifest.content_security_policy || {});
      assert.equal(csp.includes('unsafe-eval'), false, 'CSP must never allow unsafe-eval');
      assert.ok(manifest.permissions.includes('unlimitedStorage'), 'unlimitedStorage required for full-res chapter cache');

      assert.equal(resolveSidePanelPath(PROJECT_ROOT), 'src/sidepanel/sidepanel.html');
      assert.equal(resolveSidePanelPath(PROJECT_ROOT, { sidePanelPath: '/custom/panel.html' }), 'custom/panel.html');
    },
  );

  it(
    '[F1] bundled NotoSansThai fonts are fetched over chrome-extension://<id>/fonts/ with HTTP 200 and exact disk byte length',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let ext = null;
      try {
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const page = await ext.context.newPage();
        await page.goto(ext.sidePanelUrl, { waitUntil: 'domcontentloaded' });

        const regDiskSize = fs.statSync(path.join(PROJECT_ROOT, 'fonts', 'NotoSansThai-Regular.ttf')).size;
        const boldDiskSize = fs.statSync(path.join(PROJECT_ROOT, 'fonts', 'NotoSansThai-Bold.ttf')).size;

        const fetched = await page.evaluate(async () => {
          const results = [];
          for (const rel of ['fonts/NotoSansThai-Regular.ttf', 'fonts/NotoSansThai-Bold.ttf']) {
            const res = await fetch(chrome.runtime.getURL(rel));
            const buf = new Uint8Array(await res.arrayBuffer());
            results.push({
              rel,
              status: res.status,
              byteLength: buf.byteLength,
              header: Array.from(buf.slice(0, 4)),
            });
          }
          return results;
        });

        assert.equal(fetched[0].status, 200);
        assert.equal(fetched[0].byteLength, regDiskSize);
        assert.deepEqual(fetched[0].header, [0x00, 0x01, 0x00, 0x00]);

        assert.equal(fetched[1].status, 200);
        assert.equal(fetched[1].byteLength, boldDiskSize);
        assert.deepEqual(fetched[1].header, [0x00, 0x01, 0x00, 0x00]);
      } finally {
        await ext?.close();
      }
    },
  );

  it(
    '[F1] opening Side Panel across multiple tabs in the same extension context stays healthy after closing first tab',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let ext = null;
      try {
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const errors = [];
        ext.context.on('weberror', (err) => errors.push(err.error()?.message || String(err)));

        const tab1 = await ext.context.newPage();
        await tab1.goto(ext.sidePanelUrl, { waitUntil: 'domcontentloaded' });
        const tab2 = await ext.context.newPage();
        await tab2.goto(ext.sidePanelUrl, { waitUntil: 'domcontentloaded' });
        await tab1.close();

        const loaded = await tab2.evaluate(async () => {
          await document.fonts.ready;
          return {
            title: document.title,
            textLen: document.body?.textContent?.trim().length || 0,
            fontCount: document.fonts.size,
          };
        });

        assert.ok(loaded.textLen > 0);
        assert.ok(loaded.fontCount >= 2);
        assert.deepEqual(errors, []);
      } finally {
        await ext?.close();
      }
    },
  );
});

describe('Tier 2 — F2 Multi-Provider Resilience & Error Boundaries', () => {
  it(
    '[F2] OpenAI 400 response_format unsupported triggers automatic retry without response_format and completes chapter',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario('openai-400-response-format');
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'openai',
          apiKey: 'oai-fallback-key',
          baseUrl: `${srv.baseUrl}/openai`,
          model: 'gpt-4o-mini',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.ok(tel.calls.some((c) => c.hasResponseFormat === true), 'Initial attempt should request JSON response_format');
        assert.ok(tel.calls.some((c) => c.hasResponseFormat === false), 'Retry after 400 must omit response_format');
        assertThaiProgressFormat(await ext.getProgress(), { current: 3, total: 3, percent: 100 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F2] HTTP 429 rate limit with Retry-After triggers automatic retry and finishes chapter',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario('rate-limit-429');
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'gem-429-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.ok(tel.counts.totalAiCalls >= 4, `Expected 429 retry + 3 panels (>=4 calls), got ${tel.counts.totalAiCalls}`);
        assertThaiProgressFormat(await ext.getProgress(), { current: 3, total: 3, percent: 100 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F2] markdown-fenced JSON response (```json ... ```) parses cleanly and renders Thai text',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario('markdown-fenced');
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'claude',
          apiKey: 'cld-fence-key',
          baseUrl: `${srv.baseUrl}/claude`,
          model: 'claude-3-5-sonnet-latest',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const panel0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[100, 120, 320, 880]]);
        assert.equal(panel0.untainted, true);
        assert.equal(panel0.boxInspections[0].textInk.hasTextInk, true);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F2] upstream HTTP 500 error on one panel degrades gracefully without crashing Side Panel or blocking sibling panels',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        // mp-c2-p1.png is 800x1200; fail all attempts for 800px-wide panel 0 while allowing panels 1 (1200w) & 2 (900w)
        for (let attempt = 0; attempt < 4; attempt++) {
          srv.queueProviderResponse({
            when: (entry) => entry.imageWidth <= 800,
            status: 500,
            payload: { error: { message: 'Simulated upstream 500 for panel 0' } },
          });
        }
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'gem-500-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });

        await ext.triggerTranslate({ waitForIdle: false });
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
          const done = await sidePanelPage.evaluate(() => {
            const btn = document.querySelector('#translate-btn');
            return btn && !btn.disabled && document.querySelectorAll('[data-panel-index]').length >= 2;
          });
          if (done && srv.getTelemetry().counts.totalAiCalls >= 3) break;
          await new Promise((r) => setTimeout(r, 150));
        }

        const p1 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]');
        const p2 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="2"]');
        assert.equal(p1.untainted, true, 'Panel 1 must still render after panel 0 500 failure');
        assert.equal(p2.untainted, true, 'Panel 2 must still render after panel 0 500 failure');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F2] switching providers sequentially (Gemini -> Claude -> OpenAI) routes each session cleanly',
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
          apiKey: 'k-gem',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        assert.equal(srv.getTelemetry().counts.gemini, 3);

        srv.resetTelemetry();
        await ext.configureSettings({
          provider: 'claude',
          apiKey: 'k-cld',
          baseUrl: `${srv.baseUrl}/claude`,
          model: 'claude-3-5-sonnet-latest',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        assert.equal(srv.getTelemetry().counts.claude, 3);
        assert.equal(srv.getTelemetry().calls[0].headers['x-api-key'], 'k-cld');

        srv.resetTelemetry();
        await ext.configureSettings({
          provider: 'openai',
          apiKey: 'k-oai',
          baseUrl: `${srv.baseUrl}/openai`,
          model: 'gpt-4o-mini',
          styleMode: 'fantasy',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        assert.equal(srv.getTelemetry().counts.openai, 3);
        assert.equal(srv.getTelemetry().calls[0].headers.authorization, 'Bearer k-oai');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 2 — F3 Dual-Resolution Dimension Boundaries', () => {
  it(
    '[F3] exact maxApiWidth boundary (1000x1400) is not upscaled in API JPEG and renders at 1000x1400',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/mp-c2-p1.png': createSolidBubblePng({ width: 1000, height: 1400, text: 'BOUNDARY 1000' }),
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f3-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const call0 = srv.getTelemetry().calls[0];
        assertApiResizedJpeg({
          width: call0.imageWidth,
          height: call0.imageHeight,
          mimeType: call0.imageMimeType,
          origWidth: 1000,
          origHeight: 1400,
          maxWidth: 1000,
        });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 1000, origHeight: 1400 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F3] just-above maxApiWidth boundary (1001x1400) scales down to <=1000px wide while rendering at 1001x1400',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/mp-c2-p1.png': createSolidBubblePng({ width: 1001, height: 1400, text: 'BOUNDARY 1001' }),
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f3-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const call0 = srv.getTelemetry().calls[0];
        assertApiResizedJpeg({
          width: call0.imageWidth,
          height: call0.imageHeight,
          mimeType: call0.imageMimeType,
          origWidth: 1001,
          origHeight: 1400,
          maxWidth: 1000,
        });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 1001, origHeight: 1400 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F3] ultra-tall 1600x5000 webtoon scales down proportionally to <=1000px JPEG while rendering full 1600x5000',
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
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f3-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const call0 = srv.getTelemetry().calls[0];
        assertApiResizedJpeg({
          width: call0.imageWidth,
          height: call0.imageHeight,
          mimeType: call0.imageMimeType,
          origWidth: 1600,
          origHeight: 5000,
          maxWidth: 1000,
        });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 1600, origHeight: 5000 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F3] small 400x533 comic panel is never upscaled in Vision AI payload and renders at 400x533',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/mp-c2-p1.png': createSolidBubblePng({ width: 400, height: 533, text: 'SMALL', textScale: 2 }),
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f3-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const call0 = srv.getTelemetry().calls[0];
        assertApiResizedJpeg({
          width: call0.imageWidth,
          height: call0.imageHeight,
          mimeType: call0.imageMimeType,
          origWidth: 400,
          origHeight: 533,
          maxWidth: 400,
        });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 400, origHeight: 533 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F3] ultra-wide landscape 2000x800 panel scales down to <=1000x400 JPEG while rendering full 2000x800',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/mp-c2-p1.png': createSolidBubblePng({ width: 2000, height: 800, text: 'WIDE 2000', textScale: 4 }),
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f3-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const call0 = srv.getTelemetry().calls[0];
        assertApiResizedJpeg({
          width: call0.imageWidth,
          height: call0.imageHeight,
          mimeType: call0.imageMimeType,
          origWidth: 2000,
          origHeight: 800,
          maxWidth: 1000,
        });
        assert.ok(call0.imageHeight <= 410, `Expected proportional height <=410, got ${call0.imageHeight}`);

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 2000, origHeight: 800 });
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 2 — F4 Style Mode & Region Edge Cases', () => {
  it(
    '[F4] Wuxia mode preserves honorific and hair compounds (คุณชาย, คุณหนู, ผมขาว) while rendering cleanly',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        const wuxiaText = 'คุณชายและคุณหนูผมขาวผู้นั้น ข้ามารายงานท่านแล้ว';
        assertWuxiaRegister(wuxiaText);

        srv.queueProviderResponse({
          payload: {
            regions: [
              {
                box: [100, 120, 320, 880],
                type: 'dialogue',
                sourceText: 'YOUNG MASTER!',
                thaiText: wuxiaText,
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
          apiKey: 'f4-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[100, 120, 320, 880]]);
        assert.equal(p0.boxInspections[0].textInk.hasTextInk, true);
        assert.equal(p0.boxInspections[0].clipping.hasBorderClipping, false);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F4] empty regions array [] returned for textless panel leaves original pixels untouched without error',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.queueProviderResponse({
          payload: { regions: [], glossaryUpdates: [] },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f4-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const rendered = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        const original = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        const diff = regionPixelDiff(rendered.data, original.data, rendered.width, rendered.height, [0, 0, 1000, 1000]);
        assert.equal(diff.diffPixels, 0, 'Textless panel with empty regions [] must match original pixels identically');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F4] renders multiple stacked dialogue and narration regions in a single panel pass',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/mp-c2-p1.png': createSolidBubblePng({
              width: 800,
              height: 1200,
              bubbles: [
                { box: [80, 100, 240, 900], text: 'FIRST LINE' },
                { box: [340, 100, 500, 900], text: 'SECOND LINE' },
                { box: [600, 100, 760, 900], text: 'THIRD LINE' },
              ],
            }),
          },
        });
        srv.queueProviderResponse({
          payload: {
            regions: [
              { box: [80, 100, 240, 900], type: 'dialogue', sourceText: 'FIRST LINE', thaiText: 'ประโยคที่หนึ่ง', backgroundType: 'solid' },
              { box: [340, 100, 500, 900], type: 'narration', sourceText: 'SECOND LINE', thaiText: 'คำบรรยายที่สอง', backgroundType: 'solid' },
              { box: [600, 100, 760, 900], type: 'dialogue', sourceText: 'THIRD LINE', thaiText: 'ประโยคที่สาม', backgroundType: 'solid' },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/martial-peak/chapter-2`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f4-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const p0 = await inspectRenderedPanel(
          sidePanelPage,
          '[data-panel-index="0"]',
          [
            [80, 100, 240, 900],
            [340, 100, 500, 900],
            [600, 100, 760, 900],
          ],
        );
        for (let i = 0; i < 3; i++) {
          assert.equal(p0.boxInspections[i].textInk.hasTextInk, true, `Box ${i} must render Thai ink`);
          assert.equal(p0.boxInspections[i].clipping.hasBorderClipping, false, `Box ${i} must not clip`);
        }
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F4] switching styleMode mid-session (wuxia -> fantasy) updates prompt immediately on next translate',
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
          apiKey: 'f4-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });
        assert.match(`${srv.getTelemetry().calls[0].systemPrompt}\n${srv.getTelemetry().calls[0].userPrompt}`, /(กำลังภายใน|wuxia)/i);

        srv.resetTelemetry();
        await ext.configureSettings({ styleMode: 'fantasy' });
        await ext.triggerTranslate({ waitForIdle: true });
        const prompt2 = `${srv.getTelemetry().calls[0].systemPrompt}\n${srv.getTelemetry().calls[0].userPrompt}`;
        assert.match(prompt2, /(แฟนตาซี|fantasy)/i);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F4] Wuxia mode sanitizes stray modern polite particles (ครับ/ค่ะ) if leaked in AI response',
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
                box: [100, 120, 320, 880],
                type: 'dialogue',
                sourceText: 'GREETINGS SENIOR BROTHER!',
                thaiText: 'ศิษย์พี่หยางไคครับ ข้ามารายงานท่านค่ะ',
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
          apiKey: 'f4-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const p0 = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [[100, 120, 320, 880]]);
        assert.equal(p0.untainted, true);
        assert.equal(p0.boxInspections[0].textInk.hasTextInk, true);
        assert.equal(p0.boxInspections[0].clipping.hasBorderClipping, false);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});

describe('Tier 2 — F5 Stray Letter & SFX Filter Corner Cases', () => {
  it(
    '[F5] lone "A"-only panel (edge-lone-a-only.png) with lone-a-leak scenario leaves panel untouched',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setScenario('lone-a-leak');
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/edge-cases/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f5-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translated = await capturePanelRgba(sidePanelPage, '[data-panel-index="2"]');
        await ext.clickToggleOriginal();
        const original = await capturePanelRgba(sidePanelPage, '[data-panel-index="2"]');

        const loneADiff = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [100, 80, 180, 160]);
        assert.ok(loneADiff.diffRatio < 0.01, `Lone "A" panel must not render "เอ" (diffRatio=${loneADiff.diffRatio})`);
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F5] filters out other single ASCII letters ("x", "I") while rendering valid dialogue',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.queueProviderResponse({
          payload: {
            regions: [
              { box: [100, 80, 180, 160], type: 'dialogue', sourceText: 'x', thaiText: 'เอ็กซ์', backgroundType: 'solid' },
              { box: [200, 80, 280, 160], type: 'dialogue', sourceText: 'I', thaiText: 'ไอ', backgroundType: 'solid' },
              { box: [360, 140, 580, 860], type: 'dialogue', sourceText: 'CAST THE ARCANE SHIELD!', thaiText: 'ร่ายโล่เวทมนตร์เดี๋ยวนี้!', backgroundType: 'solid' },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f5-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'fantasy',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translated = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        const original = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', translated, [360, 140, 580, 860]);

        const diffX = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [100, 80, 180, 160]);
        const diffI = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [200, 80, 280, 160]);
        const diffDlg = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [360, 140, 580, 860]);

        assert.ok(diffX.diffRatio < 0.01, `Single letter "x" must be filtered (diffRatio=${diffX.diffRatio})`);
        assert.ok(diffI.diffRatio < 0.01, `Single letter "I" must be filtered (diffRatio=${diffI.diffRatio})`);
        assert.ok(diffDlg.diffPixels > 100, 'Dialogue must render');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F5] preserves valid Thai words containing "เอ" substring (เกม, เธอ, เอง) without false positive stripping',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        const validThai = 'เธอเล่นเกมนี้ด้วยตัวเองเถิด!';
        assertNoStrayLetterTranslation(validThai);

        srv.queueProviderResponse({
          payload: {
            regions: [
              {
                box: [100, 120, 320, 880],
                type: 'dialogue',
                sourceText: 'PLAY THIS GAME YOURSELF!',
                thaiText: validThai,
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
          apiKey: 'f5-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translated = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        const original = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', translated, [100, 120, 320, 880]);
        const diff = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [100, 120, 320, 880]);
        assert.ok(diff.diffPixels > 100, 'Valid Thai words containing เ-อ vowel must NOT be stripped');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F5] with skipSfx=true, narration boxes still translate while sfx boxes remain untouched',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.queueProviderResponse({
          when: (entry) => entry.imageWidth === 800 && entry.imageHeight === 1100,
          payload: {
            regions: [
              { box: [80, 80, 210, 920], type: 'sfx', sourceText: 'STEP', thaiText: 'ตึก', backgroundType: 'complex' },
              { box: [680, 160, 880, 840], type: 'narration', sourceText: 'WATCH OUT!', thaiText: 'การต่อสู้กำลังจะเริ่มต้นแล้ว', backgroundType: 'solid' },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f5-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'fantasy',
          skipSfx: true,
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translated = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        const original = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', translated, [680, 160, 880, 840]);

        const sfxDiff = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [80, 80, 210, 920]);
        const narrationDiff = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [680, 160, 880, 840]);
        assert.ok(sfxDiff.diffRatio < 0.01, 'SFX box must remain untouched when skipSfx=true');
        assert.ok(narrationDiff.diffPixels > 100, 'Narration box must still translate when skipSfx=true');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );

  it(
    '[F5] filters whitespace-padded stray single letter ("  A  ") returned by Vision AI',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.queueProviderResponse({
          payload: {
            regions: [
              { box: [100, 80, 180, 160], type: 'dialogue', sourceText: '  A  ', thaiText: 'เอ', backgroundType: 'solid' },
              { box: [360, 140, 580, 860], type: 'dialogue', sourceText: 'STAND BACK!', thaiText: 'ถอยออกไปให้พ้น!', backgroundType: 'solid' },
            ],
            glossaryUpdates: [],
          },
        });
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}/series/fantasy-quest/chapter-1`);
        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'f5-b',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });
        await ext.triggerTranslate({ waitForIdle: true });

        const translated = await capturePanelRgba(sidePanelPage, '[data-panel-index="0"]');
        await ext.clickToggleOriginal();
        const original = await waitForPanelPixelChange(sidePanelPage, '[data-panel-index="0"]', translated, [360, 140, 580, 860]);

        const paddedADiff = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [100, 80, 180, 160]);
        const dlgDiff = regionPixelDiff(translated.data, original.data, translated.width, translated.height, [360, 140, 580, 860]);
        assert.ok(paddedADiff.diffRatio < 0.01, `Whitespace-padded "  A  " must be filtered (diffRatio=${paddedADiff.diffRatio})`);
        assert.ok(dlgDiff.diffPixels > 100, 'Dialogue box must render');
      } finally {
        await ext?.close();
        await srv?.close();
      }
    },
  );
});
