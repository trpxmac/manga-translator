import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createSolidBubblePng } from './fixtures/pngBuilder.mjs';
import { startMockServer } from './helpers/mockServer.mjs';
import { launchExtensionContext } from './helpers/extensionRunner.mjs';

const PROJECT_ROOT = 'D:\\manga-translator';
const TEST_TIMEOUT_MS = 90000;

async function pollUntil(predicate, { timeoutMs = 20000, intervalMs = 120, label = 'condition' } = {}) {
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

describe('Phase 1 Features E2E (P1, P6, P17, P19)', () => {
  it(
    '[P1] translates viewport + prefetch panels first, continues on scroll, and auto-aborts on tab navigation',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        const overrides = {};
        const panelTags = [];
        for (let i = 0; i < 8; i += 1) {
          const imgPath = `/images/p1-panel-${i}.png`;
          overrides[imgPath] = createSolidBubblePng({
            width: 800,
            height: 1000,
            text: `PANEL ${i}`,
          });
          panelTags.push(
            `<img class="panel-item" src="${srv.baseUrl}${imgPath}" width="800" height="1000" alt="Panel ${i}">` +
              `<div style="height:1200px;width:100%;"></div>`,
          );
        }
        srv.setImageBehavior({ overrideBuffers: overrides });
        srv.setCustomPage(
          '/series/phase1-vp/chapter-1',
          `<!doctype html><html><body style="margin:0;background:#111;">${panelTags.join('')}</body></html>`,
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/phase1-vp/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p1-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
          viewportFirst: true,
        });

        await ext.triggerTranslate({ waitForIdle: false });

        // Wait until viewport + prefetch (default 3 -> panels 0..3) settle and wait for scroll
        await pollUntil(async () => {
          const p = await ext.getProgress();
          const statusText = await sidePanelPage.locator('#status-message').textContent();
          return (p.current ?? 0) >= 4 && /เลื่อนหน้าเพื่อแปลต่อ/.test(statusText || '');
        }, { label: 'initial viewport-first batch' });

        const telBeforeScroll = srv.getTelemetry();
        assert.ok(
          telBeforeScroll.counts.totalAiCalls >= 1 && telBeforeScroll.counts.totalAiCalls <= 5,
          `Expected viewport-first to translate <= 5 panels initially (not all 8), got ${telBeforeScroll.counts.totalAiCalls}`,
        );

        // Scroll down to panel 5 -> viewport observer wakes queue and translates panel 5 + prefetch (6, 7)
        await chapterPage.evaluate(() => {
          const target = document.querySelector('img[data-tmt-panel-idx="5"]');
          target?.scrollIntoView({ behavior: 'instant', block: 'center' });
        });

        await pollUntil(async () => {
          const p = await ext.getProgress();
          return (p.current ?? 0) >= 6;
        }, { label: 'post-scroll translation progress' });

        // Navigate chapter tab to another chapter -> active viewport queue must auto-abort cleanly
        await chapterPage.goto(`${srv.baseUrl}/series/martial-peak/chapter-2`, { waitUntil: 'load' });

        await pollUntil(async () => {
          return sidePanelPage.evaluate(() => {
            const btn = document.querySelector('#translate-btn');
            return Boolean(btn && !btn.disabled);
          });
        }, { label: 'auto-abort on chapter navigation' });

        const abortStatus = await sidePanelPage.locator('#status-message').textContent();
        assert.match(abortStatus || '', /หยุดคิวแปลอัตโนมัติ/);
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );

  it(
    '[P6 & P17] applies True Black Kakao UI, Theater Mode, Hold-to-Peek, Cache stats/clear, and Glossary JSON I/O',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/p6-panel-0.png': createSolidBubblePng({
              width: 800,
              height: 1000,
              text: 'KAKAO STYLE',
            }),
          },
        });
        srv.setCustomPage(
          '/series/phase1-kakao/chapter-1',
          `<!doctype html>
          <html>
            <body style="margin:0;background:#ffffff;">
              <header class="site-header" style="height:60px;background:#ccc;">Site Header</header>
              <aside class="sidebar" style="width:200px;height:200px;background:#ddd;">Sidebar Ad</aside>
              <main id="reader-wrap">
                <img src="${srv.baseUrl}/images/p6-panel-0.png" width="800" height="1000" alt="K1">
              </main>
            </body>
          </html>`,
        );

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/phase1-kakao/chapter-1`,
        );

        // Verify True Black Side Panel theme colors
        const themeColors = await sidePanelPage.evaluate(() => {
          return {
            bodyBg: getComputedStyle(document.body).backgroundColor,
            headerBg: getComputedStyle(document.querySelector('.app-header')).backgroundColor,
            primaryBg: getComputedStyle(document.querySelector('#translate-btn')).backgroundColor,
          };
        });
        assert.equal(themeColors.bodyBg, 'rgb(9, 9, 11)'); // #09090b
        assert.equal(themeColors.headerBg, 'rgb(20, 20, 23)'); // #141417
        assert.equal(themeColors.primaryBg, 'rgb(250, 204, 21)'); // #facc15

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p6-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
          theaterMode: true,
          theaterWidth: '65%',
        });

        await ext.triggerTranslate({ waitForIdle: true });

        // Verify 2px top progress bar, Glassmorphism HUD, Fade-In, and Theater Mode
        const p6State = await chapterPage.evaluate(() => {
          const progress = document.getElementById('tmt-top-progress');
          const fill = document.getElementById('tmt-top-progress-fill');
          const bar = document.getElementById('tmt-inpage-bar');
          const overlay = document.querySelector('img.tmt-overlay-img');
          const header = document.querySelector('header.site-header');
          const sidebar = document.querySelector('aside.sidebar');
          return {
            progressHeight: progress ? getComputedStyle(progress).height : '',
            fillWidth: fill ? fill.style.width : '',
            hudBackdrop: bar ? getComputedStyle(bar).backdropFilter : '',
            hasFadeIn: overlay ? overlay.classList.contains('tmt-fade-in') : false,
            theaterActive: document.documentElement.classList.contains('tmt-theater-active'),
            theaterWidth: document.documentElement.dataset.tmtTheaterWidth || '',
            bodyBg: getComputedStyle(document.body).backgroundColor,
            headerDisplay: header ? getComputedStyle(header).display : '',
            sidebarDisplay: sidebar ? getComputedStyle(sidebar).display : '',
          };
        });

        assert.equal(p6State.progressHeight, '2px');
        assert.equal(p6State.fillWidth, '100%');
        assert.match(p6State.hudBackdrop, /blur/i);
        assert.equal(p6State.hasFadeIn, true);
        assert.equal(p6State.theaterActive, true);
        assert.equal(p6State.theaterWidth, '65%');
        assert.equal(p6State.bodyBg, 'rgb(0, 0, 0)');
        assert.equal(p6State.headerDisplay, 'none');
        assert.equal(p6State.sidebarDisplay, 'none');

        // Cycle width button 65% -> 80% -> 100%, then turn off Theater Mode
        await chapterPage.click('#tmt-width-btn');
        assert.equal(
          await chapterPage.evaluate(() => document.documentElement.dataset.tmtTheaterWidth),
          '80%',
        );
        await chapterPage.click('#tmt-theater-btn');
        const restoredTheater = await chapterPage.evaluate(() => ({
          theaterActive: document.documentElement.classList.contains('tmt-theater-active'),
          sidebarDisplay: getComputedStyle(document.querySelector('aside.sidebar')).display,
        }));
        assert.equal(restoredTheater.theaterActive, false);
        assert.notEqual(restoredTheater.sidebarDisplay, 'none');

        // Hold-to-Peek with KeyO
        await chapterPage.bringToFront();
        await chapterPage.keyboard.down('KeyO');
        const peekingState = await chapterPage.evaluate(() => ({
          peeking: document.documentElement.dataset.tmtPeeking,
          showing: document.querySelector('img[data-tmt-panel-idx="0"]')?.dataset?.tmtShowing,
        }));
        assert.equal(peekingState.peeking, '1');
        assert.equal(peekingState.showing, 'original');

        await chapterPage.keyboard.up('KeyO');
        const releasedState = await chapterPage.evaluate(() => ({
          peeking: document.documentElement.dataset.tmtPeeking,
          showing: document.querySelector('img[data-tmt-panel-idx="0"]')?.dataset?.tmtShowing,
        }));
        assert.equal(releasedState.peeking, '0');
        assert.equal(releasedState.showing, 'translated');

        // P17: Glossary Export / Import round-trip in Side Panel
        await ext.configureGlossary({
          seriesPrefix: `${srv.baseUrl}/series/phase1-kakao`,
          entries: [{ source: 'Kakao', target: 'คาเคา', category: 'term' }],
          mode: 'replace',
        });

        await sidePanelPage.click('#glossary-toggle-btn');
        const downloadPromise = sidePanelPage.waitForEvent('download');
        await sidePanelPage.click('#glossary-export-btn');
        const download = await downloadPromise;
        const downloadedPath = await download.path();
        assert.ok(downloadedPath && fs.existsSync(downloadedPath), 'Expected glossary JSON download');
        const exportedJson = fs.readFileSync(downloadedPath, 'utf8');
        assert.match(exportedJson, /คาเคา/);

        // Delete entry then re-import JSON
        await sidePanelPage.click('.glossary-delete-btn');
        await sidePanelPage.click('#glossary-save-btn');
        await sidePanelPage.click('#glossary-toggle-btn');
        await sidePanelPage.setInputFiles('#glossary-import-input', downloadedPath);
        await pollUntil(async () => {
          const text = await sidePanelPage.locator('#glossary-list').textContent();
          return (text || '').includes('คาเคา');
        }, { label: 'glossary import UI refresh' });
        await sidePanelPage.click('#glossary-save-btn');

        // P17: Cache stats UI & per-series clear in Settings
        await sidePanelPage.click('#settings-toggle-btn');
        await pollUntil(async () => {
          const summary = await sidePanelPage.locator('#cache-stats-summary').textContent();
          return (summary || '').includes('1 รูป');
        }, { label: 'cache stats UI summary' });
        await sidePanelPage.click('.cache-clear-series-btn');
        await pollUntil(async () => {
          const summary = await sidePanelPage.locator('#cache-stats-summary').textContent();
          return (summary || '').includes('0 รูป');
        }, { label: 'per-series cache clear' });
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );

  it(
    '[P19] batches 3 contiguous short 800x600 panels into 1 Vision AI call and renders all 3 separately',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/batch-s0.png': createSolidBubblePng({ width: 800, height: 600, text: 'FIRST' }),
            '/images/batch-s1.png': createSolidBubblePng({ width: 800, height: 600, text: 'SECOND' }),
            '/images/batch-s2.png': createSolidBubblePng({ width: 800, height: 600, text: 'THIRD' }),
          },
        });
        srv.setCustomPage(
          '/series/phase1-batch/chapter-1',
          `<!doctype html><html><body style="margin:0;background:#111;">
            <img src="${srv.baseUrl}/images/batch-s0.png" width="800" height="600" alt="B0">
            <img src="${srv.baseUrl}/images/batch-s1.png" width="800" height="600" alt="B1">
            <img src="${srv.baseUrl}/images/batch-s2.png" width="800" height="600" alt="B2">
          </body></html>`,
        );

        // Queue 1 response spanning the 3 vertically stitched 800x600 segments (total height 1832px)
        srv.queueProviderResponse([
          {
            provider: 'gemini',
            when: (e) => e.imageWidth === 800 && e.imageHeight > 1500,
            payload: {
              regions: [
                { box: [50, 120, 180, 880], type: 'dialogue', sourceText: 'FIRST', thaiText: 'ภาพหนึ่ง', backgroundType: 'solid' },
                { box: [380, 120, 500, 880], type: 'dialogue', sourceText: 'SECOND', thaiText: 'ภาพสอง', backgroundType: 'solid' },
                { box: [720, 120, 860, 880], type: 'dialogue', sourceText: 'THIRD', thaiText: 'ภาพสาม', backgroundType: 'solid' },
              ],
              glossaryUpdates: [],
            },
          },
        ]);

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/phase1-batch/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'p19-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'general',
          smartBatching: true,
        });

        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.equal(
          tel.counts.totalAiCalls,
          1,
          `Expected 1 batched API call for 3 short panels, got ${tel.counts.totalAiCalls}`,
        );

        const t0 = await sidePanelPage.getAttribute('[data-panel-index="0"]', 'data-translated-text');
        const t1 = await sidePanelPage.getAttribute('[data-panel-index="1"]', 'data-translated-text');
        const t2 = await sidePanelPage.getAttribute('[data-panel-index="2"]', 'data-translated-text');
        assert.match(t0 || '', /ภาพหนึ่ง/);
        assert.match(t1 || '', /ภาพสอง/);
        assert.match(t2 || '', /ภาพสาม/);
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );
});
