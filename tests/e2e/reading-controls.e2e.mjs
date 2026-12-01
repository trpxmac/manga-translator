import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createSolidBubblePng } from './fixtures/pngBuilder.mjs';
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

describe('Reading & Controls Pack E2E (P2, P7, P14, P21, P29)', () => {
  it(
    '[P2] supports Force Re-translate page, Context-Menu single-panel retranslate, and KeyT toggle hotkey',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/p2-a.png': createSolidBubblePng({ width: 800, height: 1000, text: 'ALPHA' }),
            '/images/p2-b.png': createSolidBubblePng({ width: 800, height: 1000, text: 'BETA' }),
          },
        });
        srv.setCustomPage(
          '/series/controls-p2/chapter-1',
          `<!doctype html><html><body style="margin:0;background:#111;">
            <img src="${srv.baseUrl}/images/p2-a.png" width="800" height="1000" alt="A">
            <img src="${srv.baseUrl}/images/p2-b.png" width="800" height="1000" alt="B">
          </body></html>`,
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/controls-p2/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p2-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
        });

        await ext.triggerTranslate({ waitForIdle: true });
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 2);

        // KeyT persistent toggle -> original -> translated
        await chapterPage.bringToFront();
        await chapterPage.keyboard.press('KeyT');
        assert.equal(
          await chapterPage.evaluate(() => document.querySelector('img[data-tmt-panel-idx="0"]')?.dataset?.tmtShowing),
          'original',
        );
        await chapterPage.keyboard.press('KeyT');
        assert.equal(
          await chapterPage.evaluate(() => document.querySelector('img[data-tmt-panel-idx="0"]')?.dataset?.tmtShowing),
          'translated',
        );

        // Context menu single-panel retranslate via service worker dispatch -> exactly 1 AI call
        srv.resetTelemetry();
        srv.queueProviderResponse([
          {
            provider: 'gemini',
            payload: {
              regions: [
                {
                  box: [100, 120, 320, 880],
                  type: 'dialogue',
                  sourceText: 'BETA',
                  thaiText: 'แปลใหม่จากคลิกขวา',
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
          });
        }, `${srv.baseUrl}/images/p2-b.png`);

        await pollUntil(async () => {
          const text = await sidePanelPage.getAttribute('[data-panel-index="1"]', 'data-translated-text');
          return (text || '').includes('แปลใหม่จากคลิกขวา');
        }, { label: 'context-menu single-panel retranslate' });
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 1);

        // Force Re-translate whole page (clears cache + re-translates both panels = 2 AI calls)
        srv.resetTelemetry();
        await sidePanelPage.click('#force-retranslate-btn');
        await pollUntil(async () => {
          const p = await ext.getProgress();
          const disabled = await sidePanelPage.locator('#translate-btn').isDisabled();
          return !disabled && p.current === 2 && p.total === 2 && srv.getTelemetry().counts.totalAiCalls === 2;
        }, { label: 'force re-translate completion' });
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 2);
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );

  it(
    '[P7] detects Next Chapter link on HUD and auto-translates Chapter 2 when site auto-translate is enabled',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/p7-c1.png': createSolidBubblePng({ width: 800, height: 1000, text: 'CH1' }),
            '/images/p7-c2.png': createSolidBubblePng({ width: 800, height: 1000, text: 'CH2' }),
          },
        });
        srv.setCustomPage(
          '/series/controls-p7/chapter-1',
          `<!doctype html><html><body style="margin:0;background:#111;">
            <img src="${srv.baseUrl}/images/p7-c1.png" width="800" height="1000" alt="C1">
            <nav><a class="prev-btn" href="/series/controls-p7/chapter-0">ตอนก่อนหน้า</a>
            <a class="next-btn" href="${srv.baseUrl}/series/controls-p7/chapter-2">ตอนถัดไป →</a></nav>
          </body></html>`,
        );
        srv.setCustomPage(
          '/series/controls-p7/chapter-2',
          `<!doctype html><html><body style="margin:0;background:#111;">
            <img src="${srv.baseUrl}/images/p7-c2.png" width="800" height="1000" alt="C2">
          </body></html>`,
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/controls-p7/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p7-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
          autoTranslateSite: true,
        });

        await ext.triggerTranslate({ waitForIdle: true });

        const nextBtnHref = await chapterPage.evaluate(() => {
          const btn = document.getElementById('tmt-next-chapter-btn');
          return btn && !btn.hidden ? btn.dataset.tmtNextHref : '';
        });
        assert.equal(nextBtnHref, `${srv.baseUrl}/series/controls-p7/chapter-2`);

        srv.resetTelemetry();
        await chapterPage.click('#tmt-next-chapter-btn');

        await pollUntil(async () => {
          const curUrl = chapterPage.url();
          const p = await ext.getProgress();
          const disabled = await sidePanelPage.locator('#translate-btn').isDisabled();
          const tel = srv.getTelemetry();
          return (
            curUrl.endsWith('/series/controls-p7/chapter-2') &&
            !disabled &&
            p.current === 1 &&
            p.total === 1 &&
            tel.counts.totalAiCalls >= 1
          );
        }, { label: 'auto-translate on Next Chapter navigation' });
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );

  it(
    '[P14, P21, P29] runs Auto-Scroll with Space pause, applies Night Dimmer + Warm Paper, and hides page clutter in Theater Mode',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/p29-0.png': createSolidBubblePng({ width: 800, height: 1200, text: 'ONE' }),
            '/images/p29-1.png': createSolidBubblePng({ width: 800, height: 1200, text: 'TWO' }),
            '/images/p29-2.png': createSolidBubblePng({ width: 800, height: 1200, text: 'THREE' }),
          },
        });
        srv.setCustomPage(
          '/series/controls-reader/chapter-1',
          `<!doctype html><html><body style="margin:0;background:#fff;">
            <div class="floating-promo" style="position:fixed;top:12px;left:12px;width:120px;height:40px;background:red;">Ad</div>
            <main>
              <img src="${srv.baseUrl}/images/p29-0.png" width="800" height="1200" alt="0">
              <img src="${srv.baseUrl}/images/p29-1.png" width="800" height="1200" alt="1">
              <img src="${srv.baseUrl}/images/p29-2.png" width="800" height="1200" alt="2">
            </main>
            <div class="share-buttons">Share</div>
            <section id="comments">Comments</section>
          </body></html>`,
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/controls-reader/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p14-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
          theaterMode: true,
          hideClutter: true,
          nightDimmer: 75,
          warmPaper: true,
          autoScrollSpeed: 180,
        });

        await ext.triggerTranslate({ waitForIdle: true });

        // Verify P29 clutter hiding + P21 Night Dimmer & Warm Paper on both page and Side Panel
        const readerCheck = await chapterPage.evaluate(() => ({
          promoDisplay: getComputedStyle(document.querySelector('.floating-promo')).display,
          shareDisplay: getComputedStyle(document.querySelector('.share-buttons')).display,
          commentsDisplay: getComputedStyle(document.querySelector('#comments')).display,
          pageFilter: document.documentElement.dataset.tmtReaderFilter || '',
        }));
        assert.equal(readerCheck.promoDisplay, 'none');
        assert.equal(readerCheck.shareDisplay, 'none');
        assert.equal(readerCheck.commentsDisplay, 'none');
        assert.equal(readerCheck.pageFilter, 'brightness(0.75) sepia(0.18) saturate(0.92)');

        const spFilter = await sidePanelPage.evaluate(() =>
          getComputedStyle(document.querySelector('.panel-canvas')).filter,
        );
        assert.match(spFilter, /brightness\(0\.75\)/);
        assert.match(spFilter, /sepia\(0\.18\)/);

        // Turn off Theater Mode via HUD -> clutter restores cleanly
        await chapterPage.click('#tmt-theater-btn');
        assert.notEqual(
          await chapterPage.evaluate(() => getComputedStyle(document.querySelector('#comments')).display),
          'none',
        );

        // P14: Start Auto-Scroll with KeyA -> scrolls down -> pause with Space -> resume with Space
        await chapterPage.bringToFront();
        await chapterPage.keyboard.press('KeyA');
        await pollUntil(async () => {
          return chapterPage.evaluate(() => window.scrollY > 40);
        }, { label: 'auto-scroll advances scrollY' });

        await chapterPage.keyboard.press('Space');
        const pausedState = await chapterPage.evaluate(() => ({
          status: document.documentElement.dataset.tmtAutoscroll,
          y: window.scrollY,
        }));
        assert.equal(pausedState.status, 'paused');

        await new Promise((r) => setTimeout(r, 250));
        const afterPauseY = await chapterPage.evaluate(() => window.scrollY);
        assert.equal(afterPauseY, pausedState.y);

        await chapterPage.keyboard.press('Space');
        assert.equal(
          await chapterPage.evaluate(() => document.documentElement.dataset.tmtAutoscroll),
          'running',
        );
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );
});
