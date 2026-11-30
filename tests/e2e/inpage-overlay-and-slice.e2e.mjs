import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createSolidBubblePng, createTallWebtoonPng } from './fixtures/pngBuilder.mjs';
import { startMockServer } from './helpers/mockServer.mjs';
import { launchExtensionContext } from './helpers/extensionRunner.mjs';
import { inspectRenderedPanel } from './helpers/canvasVerifier.mjs';

const PROJECT_ROOT = 'D:\\manga-translator';
const TEST_TIMEOUT_MS = 90000;

describe('In-Page Overlay & Tall Webtoon Auto-Slicing', () => {
  it(
    'applies translated overlay directly onto webpage <img> elements and toggles cleanly via in-page bar',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

        const { chapterPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/martial-peak/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'overlay-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-2.5-flash',
          styleMode: 'wuxia',
        });

        await ext.triggerTranslate({ waitForIdle: true });

        const stateAfter = await chapterPage.evaluate(() => {
          const img0 = document.querySelector('img[data-tmt-panel-idx="0"]');
          const overlay0 = document.querySelector('img.tmt-overlay-img[data-tmt-overlay-for="0"]');
          const bar = document.getElementById('tmt-inpage-bar');
          const status = document.getElementById('tmt-inpage-status');
          const toggle = document.getElementById('tmt-inpage-toggle-btn');
          return {
            scrollY: window.scrollY,
            src0: img0?.src || '',
            orig0: img0?.dataset?.tmtOrigSrc || '',
            showing0: img0?.dataset?.tmtShowing || '',
            overlayDisplay: overlay0 ? getComputedStyle(overlay0).display : 'missing',
            overlaySrc: overlay0?.src || '',
            barDisplay: bar ? getComputedStyle(bar).display : 'missing',
            statusText: status?.textContent || '',
            toggleText: toggle?.textContent || '',
          };
        });

        assert.equal(stateAfter.scrollY, 0, 'Page must not scroll');
        assert.ok(
          stateAfter.src0.startsWith('data:image/jpeg;base64,'),
          `Expected webpage panel 0 src to become translated data URL, got ${stateAfter.src0.slice(0, 60)}`,
        );
        assert.equal(stateAfter.overlayDisplay, 'block', 'Sibling overlay must be visible');
        assert.ok(stateAfter.overlaySrc.startsWith('data:image/jpeg;base64,'));
        assert.ok(
          stateAfter.orig0.includes('/images/mp-c1-p1.png'),
          `Expected preserved original URL, got ${stateAfter.orig0}`,
        );
        assert.equal(stateAfter.showing0, 'translated');
        assert.equal(stateAfter.barDisplay, 'flex');
        assert.match(stateAfter.statusText, /แปลครบ 4 รูป/);
        assert.equal(stateAfter.toggleText, 'ดูต้นฉบับ');

        // Click in-page toggle button -> switches webpage <img> back to original
        await chapterPage.click('#tmt-inpage-toggle-btn');
        const stateOriginal = await chapterPage.evaluate(() => {
          const img0 = document.querySelector('img[data-tmt-panel-idx="0"]');
          const overlay0 = document.querySelector('img.tmt-overlay-img[data-tmt-overlay-for="0"]');
          return {
            src0: img0?.src || '',
            showing0: img0?.dataset?.tmtShowing || '',
            overlayDisplay: overlay0 ? getComputedStyle(overlay0).display : 'missing',
            toggleText: document.getElementById('tmt-inpage-toggle-btn')?.textContent || '',
          };
        });
        assert.ok(stateOriginal.src0.includes('/images/mp-c1-p1.png'));
        assert.equal(stateOriginal.showing0, 'original');
        assert.equal(stateOriginal.overlayDisplay, 'none');
        assert.equal(stateOriginal.toggleText, 'ดูฉบับแปล');

        // Click again -> restores translated overlay
        await chapterPage.click('#tmt-inpage-toggle-btn');
        const stateRestored = await chapterPage.evaluate(() => {
          const img0 = document.querySelector('img[data-tmt-panel-idx="0"]');
          return {
            src0: img0?.src || '',
            showing0: img0?.dataset?.tmtShowing || '',
          };
        });
        assert.ok(stateRestored.src0.startsWith('data:image/jpeg;base64,'));
        assert.equal(stateRestored.showing0, 'translated');
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );

  it(
    'auto-slices tall 800x4200 webtoon strips for lite models and maps regions back to full-res canvas + page',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/edge-tall-webtoon.png': createTallWebtoonPng({ width: 800, height: 4200 }),
          },
        });

        srv.queueProviderResponse([
          {
            provider: 'gemini',
            when: (e) => e.imageWidth === 800 && e.imageHeight <= 1400,
            payload: {
              regions: [
                {
                  box: [120, 120, 320, 880],
                  type: 'dialogue',
                  sourceText: 'TOP SLICE TEXT',
                  thaiText: 'ข้อความส่วนบน',
                  backgroundType: 'solid',
                },
              ],
              glossaryUpdates: [],
            },
          },
          {
            provider: 'gemini',
            when: (e) => e.imageWidth === 800 && e.imageHeight <= 1400,
            payload: {
              regions: [
                {
                  box: [450, 120, 650, 880],
                  type: 'dialogue',
                  sourceText: 'SLICE 1 TEXT',
                  thaiText: 'ข้อความท่อนที่1',
                  backgroundType: 'solid',
                },
              ],
              glossaryUpdates: [],
            },
          },
          {
            provider: 'gemini',
            when: (e) => e.imageWidth === 800 && e.imageHeight <= 1400,
            payload: {
              regions: [
                {
                  box: [450, 120, 650, 880],
                  type: 'dialogue',
                  sourceText: 'SLICE 2 TEXT',
                  thaiText: 'ข้อความท่อนที่2',
                  backgroundType: 'solid',
                },
              ],
              glossaryUpdates: [],
            },
          },
          {
            provider: 'gemini',
            when: (e) => e.imageWidth === 800 && e.imageHeight <= 1400,
            payload: {
              regions: [
                {
                  box: [450, 120, 650, 880],
                  type: 'dialogue',
                  sourceText: 'SLICE 3 TEXT',
                  thaiText: 'ข้อความท่อนที่3',
                  backgroundType: 'solid',
                },
              ],
              glossaryUpdates: [],
            },
          },
        ]);

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/edge-cases/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'slice-lite-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-3.5-flash-lite',
          styleMode: 'fantasy',
        });

        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        const sliceCalls = tel.calls.filter((c) => c.imageWidth === 800 && c.imageHeight <= 1400);
        assert.ok(
          sliceCalls.length >= 3,
          `Expected 800x4200 strip with lite model to send >= 3 vertical slices, got ${sliceCalls.length}`,
        );

        const rendered = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
        assert.equal(rendered.naturalWidth, 800);
        assert.equal(rendered.naturalHeight, 4200);

        const translatedText = await sidePanelPage.getAttribute(
          '[data-panel-index="0"]',
          'data-translated-text',
        );
        assert.ok(translatedText?.includes('ข้อความส่วนบน'), `Missing top slice text: ${translatedText}`);
        assert.ok(
          translatedText?.includes('ข้อความท่อนที่2') || translatedText?.includes('ข้อความท่อนที่3'),
          `Missing lower slice text: ${translatedText}`,
        );

        const pageImgSrc = await chapterPage.evaluate(
          () => document.querySelector('img[data-tmt-panel-idx="0"]')?.src || '',
        );
        assert.ok(pageImgSrc.startsWith('data:image/jpeg;base64,'));
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );

  it(
    'snaps wildly drifted lite-model predictions back into the detected top white speech bubble via Set-of-Mark',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      let srv = null;
      let ext = null;
      try {
        srv = await startMockServer();
        srv.setImageBehavior({
          overrideBuffers: {
            '/images/mp-c1-p1.png': createSolidBubblePng({
              width: 800,
              height: 1200,
              bgColor: [60, 75, 95, 255],
              bubbleBox: [100, 120, 320, 880],
              text: 'RUN NOW!',
            }),
          },
        });

        srv.queueProviderResponse([
          {
            provider: 'gemini',
            when: (e) => e.imageWidth === 800 && e.imageHeight === 1200,
            payload: {
              regions: [
                {
                  // Wildly drifted box at bottom (like lite model drifting onto cloak)
                  box: [780, 300, 950, 850],
                  type: 'dialogue',
                  sourceText: 'RUN NOW!',
                  thaiText: 'รีบหนีเร็วเข้า!',
                  backgroundType: 'solid',
                },
              ],
              glossaryUpdates: [],
            },
          },
        ]);

        ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });
        const { sidePanelPage } = await ext.openChapterAndSidePanel(
          `${srv.baseUrl}/series/martial-peak/chapter-1`,
        );

        await ext.configureSettings({
          provider: 'gemini',
          apiKey: 'som-snap-key',
          baseUrl: `${srv.baseUrl}/gemini`,
          model: 'gemini-3.5-flash-lite',
          styleMode: 'general',
        });

        await ext.triggerTranslate({ waitForIdle: true });

        const tel = srv.getTelemetry();
        assert.ok(
          tel.calls[0]?.userPrompt?.includes('Bubble #1'),
          `Expected Set-of-Mark Bubble #1 prompt injection, got: ${tel.calls[0]?.userPrompt}`,
        );

        const inspected = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [
          [100, 120, 320, 880],
          [780, 300, 950, 850],
        ]);
        assert.equal(inspected.naturalWidth, 800);
        assert.equal(inspected.naturalHeight, 1200);
        assert.equal(
          inspected.boxInspections[0].textInk.hasTextInk,
          true,
          'Snapped Thai text must render inside the top white speech bubble',
        );
        assert.equal(
          inspected.boxInspections[1].textInk.hasTextInk,
          false,
          'Drifted bottom box must NOT receive Thai text ink',
        );
      } finally {
        await ext?.close().catch(() => {});
        await srv?.close().catch(() => {});
      }
    },
  );
});
