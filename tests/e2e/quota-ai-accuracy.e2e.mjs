import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createGradientArtPng,
  createSolidBubblePng,
  createSolidPng,
} from './fixtures/pngBuilder.mjs';
import { startMockServer } from './helpers/mockServer.mjs';
import { launchExtensionContext } from './helpers/extensionRunner.mjs';

const PROJECT_ROOT = 'D:\\manga-translator';
const TEST_TIMEOUT_MS = 90000;

async function pollUntil(predicate, { timeoutMs = 25000, intervalMs = 120, label = 'condition' } = {}) {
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
  const suffix = lastError ? ` (${lastError.message})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
}

describe('Quota & AI Accuracy Pack E2E (P5, P16, P18, P24, P30, P32)', () => {
  it(
    '[P5, P18] Pre-API Filter skips credit banner URL & blank panel and Quota Meter tracks API calls, skips, speed, and reset',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/p5-story.png': createSolidBubblePng({
              width: 800,
              height: 1000,
              text: 'PREPARE FOR BATTLE!',
            }),
            '/images/p5-credits-banner.png': createSolidBubblePng({
              width: 800,
              height: 1000,
              text: 'JOIN OUR DISCORD',
            }),
            '/images/p5-scenery.png': createSolidPng({
              width: 800,
              height: 1000,
              color: [244, 244, 244, 255],
            }),
          },
        });
        srv.setCustomPage(
          '/series/quota-p5/chapter-1',
          `<!doctype html><html><body style="margin:0;background:#111;">
            <img src="${srv.baseUrl}/images/p5-story.png" width="800" height="1000" alt="Story">
            <img src="${srv.baseUrl}/images/p5-credits-banner.png" width="800" height="1000" alt="Credits">
            <img src="${srv.baseUrl}/images/p5-scenery.png" width="800" height="1000" alt="Scenery">
          </body></html>`,
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/quota-p5/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p5-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
          preApiFilter: true,
          dailyQuotaLimit: 150,
        });

        await ext.triggerTranslate({ waitForIdle: true });

        assert.equal(srv.getTelemetry().counts.totalAiCalls, 1);
        assert.equal(
          await sidePanelPage.getAttribute('[data-panel-index="1"]', 'data-skipped-reason'),
          'credit_banner_url',
        );
        assert.equal(
          await sidePanelPage.getAttribute('[data-panel-index="2"]', 'data-skipped-reason'),
          'no_text_signal',
        );

        const miniBadge = await sidePanelPage.textContent('#quota-mini-badge');
        assert.match(miniBadge || '', /API: 1\/150/);

        await sidePanelPage.click('#settings-toggle-btn');
        await pollUntil(async () => {
          const text = await sidePanelPage.textContent('#quota-stats-summary');
          return /1 \/ 150 API/.test(text || '') && /ข้าม 2/.test(text || '');
        }, { label: 'quota summary stats' });

        await sidePanelPage.click('#quota-reset-btn');
        await pollUntil(async () => {
          const text = await sidePanelPage.textContent('#quota-stats-summary');
          return /0 \/ 150 API/.test(text || '');
        }, { label: 'quota reset summary' });
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );

  it(
    '[P16, P24] OCR Pre-Sharpen/Contrast + Advanced Local Text Detector works on dark bubble panels with zero external network requests',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/p16-dark-bubble.png': createSolidBubblePng({
              width: 800,
              height: 1000,
              background: [130, 140, 155, 255],
              bubbleBox: [120, 120, 380, 880],
              bubbleColor: [20, 20, 24, 255],
              borderColor: [10, 10, 14, 255],
              textColor: [248, 248, 248, 255],
              text: 'DARK REALM SPEECH',
            }),
          },
        });
        srv.setCustomPage(
          '/series/detector-p24/chapter-1',
          `<!doctype html><html><body style="margin:0;background:#111;">
            <img src="${srv.baseUrl}/images/p16-dark-bubble.png" width="800" height="1000" alt="DarkBubble">
          </body></html>`,
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/detector-p24/chapter-1`,
        );

        const externalRequests = [];
        sidePanelPage.on('request', (req) => {
          const u = req.url();
          if (
            !u.startsWith('chrome-extension://') &&
            !u.startsWith('http://127.0.0.1:') &&
            !u.startsWith('data:') &&
            !u.startsWith('blob:')
          ) {
            externalRequests.push(u);
          }
        });

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p24-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-3.5-flash-lite',
          styleMode: 'wuxia',
          enhanceApiImage: true,
          advancedLocalDetector: true,
        });

        await sidePanelPage.click('#settings-toggle-btn');
        const detectorStatus = await sidePanelPage.textContent('#detector-backend-status');
        assert.match(detectorStatus || '', /Local Detector:/);
        await sidePanelPage.click('#settings-toggle-btn');

        await ext.triggerTranslate({ waitForIdle: true });

        const calls = srv.getTelemetry().calls;
        assert.equal(calls.length, 1);
        assert.match(calls[0].userPrompt || '', /Detected Speech Bubbles/);
        assert.equal(externalRequests.length, 0);
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );

  it(
    '[P30, P32] Targeted Re-translate uses fallback model & quick preset and dHash reuses cache across chapter/path change',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        const flashbackSceneBuffer = createSolidBubblePng({
          width: 800,
          height: 1000,
          background: [232, 236, 245, 255],
          bubbleBox: [80, 90, 320, 880],
          text: 'SCENE ALPHA ORIGINAL',
        });
        const distinctSceneBuffer = createGradientArtPng({
          width: 800,
          height: 1000,
          textBox: [620, 140, 860, 860],
          text: 'SCENE BETA GRADIENT',
        });

        srv.setImageBehavior({
          overrideBuffers: {
            '/images/p32-alpha.png': flashbackSceneBuffer,
            '/images/p32-beta.png': distinctSceneBuffer,
            '/images/cdn-mirror/flashback-repost.png': flashbackSceneBuffer,
          },
        });
        srv.setCustomPage(
          '/series/p30-32/chapter-1',
          `<!doctype html><html><body style="margin:0;background:#111;">
            <img src="${srv.baseUrl}/images/p32-alpha.png" width="800" height="1000" alt="Alpha">
            <img src="${srv.baseUrl}/images/p32-beta.png" width="800" height="1000" alt="Beta">
          </body></html>`,
        );
        srv.setCustomPage(
          '/mirror-domain/flashback/chapter-99',
          `<!doctype html><html><body style="margin:0;background:#111;">
            <img src="${srv.baseUrl}/images/cdn-mirror/flashback-repost.png" width="800" height="1000" alt="Flashback">
          </body></html>`,
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/p30-32/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p30-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          fallbackModel: 'gemini-2.5-pro',
          styleMode: 'general',
          dhashCache: true,
        });

        await ext.triggerTranslate({ waitForIdle: true });
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 2);

        // P30 Part A: Select 'fallback_model' in panel 0 dropdown and click Re-translate this panel
        srv.resetTelemetry();
        srv.queueProviderResponse([
          {
            provider: 'gemini',
            payload: {
              regions: [
                {
                  box: [80, 90, 320, 880],
                  type: 'dialogue',
                  sourceText: 'SCENE ALPHA ORIGINAL',
                  thaiText: 'คำแปลจากโมเดลสำรอง Pro',
                  backgroundType: 'solid',
                },
              ],
              glossaryUpdates: [],
            },
          },
        ]);

        const panel0 = sidePanelPage.locator('[data-panel-index="0"]');
        await panel0.locator('.retranslate-preset-select').selectOption('fallback_model');
        await panel0.locator('.retranslate-panel-btn').click();

        await pollUntil(async () => {
          const text = await panel0.getAttribute('data-translated-text');
          return (text || '').includes('คำแปลจากโมเดลสำรอง Pro');
        }, { label: 'P30 fallback model retranslate' });

        assert.equal(srv.getTelemetry().counts.totalAiCalls, 1);
        assert.equal(srv.getTelemetry().calls[0].model, 'gemini-2.5-pro');

        // P30 Part B: Targeted 'keep_english_terms' via background dispatcher
        srv.resetTelemetry();
        srv.queueProviderResponse([
          {
            provider: 'gemini',
            payload: {
              regions: [
                {
                  box: [80, 90, 320, 880],
                  type: 'dialogue',
                  sourceText: 'SCENE ALPHA ORIGINAL',
                  thaiText: 'ท่าน Arthur แห่ง Sword Sect',
                  backgroundType: 'solid',
                },
              ],
              glossaryUpdates: [],
            },
          },
        ]);

        await sidePanelPage.evaluate(async (imgUrl) => {
          await chrome.runtime.sendMessage({
            type: 'TRIGGER_CONTEXT_RETRANSLATE',
            srcUrl: imgUrl,
            preset: 'keep_english_terms',
          });
        }, `${srv.baseUrl}/images/p32-alpha.png`);

        await pollUntil(async () => {
          const text = await panel0.getAttribute('data-translated-text');
          return (text || '').includes('ท่าน Arthur แห่ง Sword Sect');
        }, { label: 'P30 keep_english_terms retranslate' });

        assert.equal(srv.getTelemetry().counts.totalAiCalls, 1);
        assert.match(srv.getTelemetry().calls[0].userPrompt || '', /Targeted Re-translate Instruction/);

        // Reopen Side Panel -> cached under canonical settingsHash with 0 repeat AI calls
        srv.resetTelemetry();
        const reopened = await ext.reopenSidePanel();
        await pollUntil(async () => {
          const text = await reopened.getAttribute('[data-panel-index="0"]', 'data-translated-text');
          return (text || '').includes('ท่าน Arthur แห่ง Sword Sect');
        }, { label: 'P30 persistence on reopen' });
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 0);

        // P32: Open completely different chapter path + different image URL hosting same flashback content
        srv.resetTelemetry();
        const { sidePanelPage: c99Panel } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/mirror-domain/flashback/chapter-99`,
        );
        await ext.triggerTranslate({ waitForIdle: true });

        assert.equal(srv.getTelemetry().counts.totalAiCalls, 0);
        const flashbackText = await c99Panel.getAttribute(
          '[data-panel-index="0"]',
          'data-translated-text',
        );
        assert.match(flashbackText || '', /ท่าน Arthur แห่ง Sword Sect/);
        assert.equal(
          await c99Panel.getAttribute('[data-panel-index="0"]', 'data-cache-hit'),
          'dhash',
        );
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );
});
