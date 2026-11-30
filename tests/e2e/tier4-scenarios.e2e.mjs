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
  assert.equal(imgA.width, imgB.width, 'Image widths must match');
  assert.equal(imgA.height, imgB.height, 'Image heights must match');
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

describe('Tier 4: Real-World Daily Reading Scenarios', () => {
  it('Scenario 1: Wuxia Manhwa Multi-Chapter Reading + Glossary Edit Consistency (chapter-1 -> edit -> chapter-2)', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      const ch2 = pages.get('/series/martial-peak/chapter-2');
      srv.setScenario('wuxia');

      // Tailor responses to exact art boxes of chapter-1 panels
      srv.queueProviderResponse([
        {
          provider: 'gemini',
          when: (e) => e.imageWidth === 1000 && e.imageHeight === 1286,
          payload: {
            regions: [
              {
                box: [100, 120, 320, 880],
                type: 'dialogue',
                sourceText: 'SENIOR BROTHER YANG KAI!',
                thaiText: 'ศิษย์พี่หยางไค! ข้ามารับท่านแล้ว',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [
              { source: 'Yang Kai', target: 'หยางไค', category: 'character' },
            ],
          },
        },
        {
          provider: 'gemini',
          when: (e) => e.imageWidth === 800 && e.imageHeight === 1200,
          payload: {
            regions: [
              {
                box: [250, 150, 450, 850],
                type: 'narration',
                sourceText: 'THIS SWORD TECHNIQUE...',
                thaiText: 'วิชาดาบนี้ของท่านช่างลึกล้ำนัก',
                backgroundType: 'complex',
              },
            ],
            glossaryUpdates: [],
          },
        },
        {
          provider: 'gemini',
          when: (e) => e.imageWidth === 800 && e.imageHeight === 1000,
          payload: {
            regions: [
              {
                box: [100, 120, 340, 880],
                type: 'dialogue',
                sourceText: 'AZURE CLOUD SECT OUTER PAVILION',
                thaiText: 'สำนักเมฆคราม ศาลานอก',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [
              { source: 'Azure Cloud Sect', target: 'สำนักเมฆคราม', category: 'sect' },
            ],
          },
        },
      ]);

      const { sidePanelPage: sp1 } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-wuxia',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });
      assertThaiProgressFormat(await ext.getProgress(), { current: 4, total: 4, percent: 100 });

      const tel1 = srv.getTelemetry();
      assert.equal(tel1.counts.totalAiCalls, 4);
      const wideCh1Call = tel1.calls.find((c) => c.imageWidth === 1000);
      assert.ok(wideCh1Call, 'Expected 1400x1800 panel 0 resized to <=1000px JPEG');
      assertApiResizedJpeg({
        width: wideCh1Call.imageWidth,
        height: wideCh1Call.imageHeight,
        mimeType: wideCh1Call.imageMimeType,
        origWidth: 1400,
        origHeight: 1800,
        maxWidth: 1000,
      });

      // Verify full-res rendering across solid, gradient, and <canvas> panels
      const p0 = await inspectRenderedPanel(sp1, '[data-panel-index="0"]', [[100, 120, 320, 880]]);
      assert.equal(p0.untainted, true);
      assertFullResolutionRender({ actualWidth: p0.naturalWidth, actualHeight: p0.naturalHeight, origWidth: 1400, origHeight: 1800 });
      assert.equal(p0.boxInspections[0].isUniformSolidFill, true);
      assert.equal(p0.boxInspections[0].clipping.hasBorderClipping, false);

      const p1 = await inspectRenderedPanel(sp1, '[data-panel-index="1"]', [[250, 150, 450, 850]]);
      assert.equal(p1.untainted, true);
      assertFullResolutionRender({ actualWidth: p1.naturalWidth, actualHeight: p1.naturalHeight, origWidth: 800, origHeight: 1200 });
      assert.equal(p1.boxInspections[0].hasSmoothGradientClean, true);
      assert.equal(p1.boxInspections[0].hasHardFlatRectangleArtifact, false);

      const p2 = await inspectRenderedPanel(sp1, '[data-panel-index="2"]', [[100, 120, 340, 880]]);
      assert.equal(p2.untainted, true);
      assertFullResolutionRender({ actualWidth: p2.naturalWidth, actualHeight: p2.naturalHeight, origWidth: 800, origHeight: 1000 });
      assert.equal(p2.boxInspections[0].isUniformSolidFill, true);

      // Edit glossary using append mode on top of auto-discovered entries
      await ext.configureGlossary({
        seriesPrefix: ch1.seriesPrefix,
        mode: 'append',
        entries: [
          { source: 'Yang Kai', target: 'หยางไคจอมยุทธ์', category: 'character', notes: 'Updated title' },
          { source: 'Elder Mo', target: 'ผู้อาวุโสโม่', category: 'character' },
        ],
      });

      // Navigate to chapter 2
      srv.resetTelemetry();
      const { sidePanelPage: sp2 } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch2.path}`);
      await ext.triggerTranslate({ waitForIdle: true });
      assertThaiProgressFormat(await ext.getProgress(), { current: 3, total: 3, percent: 100 });

      const tel2 = srv.getTelemetry();
      assert.equal(tel2.counts.totalAiCalls, 3);
      for (const call of tel2.calls) {
        const prompt = `${call.systemPrompt}\n${call.userPrompt}`;
        assert.ok(prompt.includes('หยางไคจอมยุทธ์'), 'Expected edited glossary target in chapter-2 prompt');
        assert.ok(prompt.includes('ผู้อาวุโสโม่'), 'Expected appended glossary entry in chapter-2 prompt');
      }
      assertWuxiaRegister('ศิษย์พี่หยางไค! ข้ามารับท่านแล้ว ผู้อาวุโสกำลังรอเจ้าอยู่');

      // Verify 1200w HD srcset image was selected and rendered at full 1200x1600
      const ch2P1 = await inspectRenderedPanel(sp2, '[data-panel-index="1"]', [[100, 120, 320, 880]]);
      assert.equal(ch2P1.untainted, true);
      assertFullResolutionRender({
        actualWidth: ch2P1.naturalWidth,
        actualHeight: ch2P1.naturalHeight,
        origWidth: 1200,
        origHeight: 1600,
        label: 'chapter-2 1200w HD panel',
      });
    });
  });

  it('Scenario 2: Fantasy Comic with Preserved SFX, Stray "A" Filter, & Gradient/Mist Art Boxes', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const fq1 = pages.get('/series/fantasy-quest/chapter-1');
      srv.setScenario('fantasy-sfx');

      // Panel 0 (800x1100): leaked stray 'A' + valid dialogue
      srv.queueProviderResponse([
        {
          provider: 'claude',
          when: (e) => e.imageWidth === 800 && e.imageHeight === 1100,
          payload: {
            regions: [
              {
                box: [100, 80, 180, 160],
                type: 'dialogue',
                sourceText: 'A',
                thaiText: 'เอ',
                backgroundType: 'solid',
              },
              {
                box: [360, 140, 580, 860],
                type: 'dialogue',
                sourceText: 'CAST THE ARCANE SHIELD!',
                thaiText: 'ร่ายโล่เวทมนตร์เดี๋ยวนี้!',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [],
          },
        },
        // Panel 1 (800x1100): STEP / BOOM / SWISH SFX + WATCH OUT dialogue
        {
          provider: 'claude',
          when: (e) => e.imageWidth === 800 && e.imageHeight === 1100,
          payload: {
            regions: [
              { box: [80, 80, 210, 920], type: 'sfx', sourceText: 'STEP', thaiText: 'ตึก', backgroundType: 'complex' },
              { box: [260, 80, 390, 920], type: 'sfx', sourceText: 'BOOM', thaiText: 'ตูม', backgroundType: 'complex' },
              { box: [440, 80, 570, 920], type: 'sfx', sourceText: 'SWISH', thaiText: 'ฟุ่บ', backgroundType: 'complex' },
              { box: [680, 160, 880, 840], type: 'dialogue', sourceText: 'WATCH OUT!', thaiText: 'ระวังตัวด้วย!', backgroundType: 'solid' },
            ],
            glossaryUpdates: [],
          },
        },
        // Panel 2 (800x1200): gradient/mist art box
        {
          provider: 'claude',
          when: (e) => e.imageWidth === 800 && e.imageHeight === 1200,
          payload: {
            regions: [
              {
                box: [250, 150, 450, 850],
                type: 'narration',
                sourceText: 'ANCIENT FOREST SPIRIT',
                thaiText: 'วิญญาณแห่งพงไพรโบราณ',
                backgroundType: 'complex',
              },
            ],
            glossaryUpdates: [],
          },
        },
        // Panel 3 (800x1000 <canvas>): ELVEN GUARD solid bubble
        {
          provider: 'claude',
          when: (e) => e.imageWidth === 800 && e.imageHeight === 1000,
          payload: {
            regions: [
              {
                box: [100, 120, 340, 880],
                type: 'dialogue',
                sourceText: 'ELVEN GUARD HOLD THE GATE',
                thaiText: 'องครักษ์เอลฟ์ จงตรึงประตูไว้!',
                backgroundType: 'solid',
              },
            ],
            glossaryUpdates: [],
          },
        },
      ]);

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${fq1.path}`);
      await ext.configureSettings({
        provider: 'claude',
        apiKey: 'test-claude-fantasy',
        baseUrl: `${srv.baseUrl}/claude`,
        model: 'claude-3-5-sonnet-latest',
        styleMode: 'fantasy',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });
      assertThaiProgressFormat(await ext.getProgress(), { current: 4, total: 4, percent: 100 });

      const panel0Trans = await extractPanelImageData(sidePanelPage, '[data-panel-index="0"]');
      const panel1Trans = await extractPanelImageData(sidePanelPage, '[data-panel-index="1"]');

      const panel2Info = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="2"]', [
        [250, 150, 450, 850],
      ]);
      assert.equal(panel2Info.untainted, true);
      assert.equal(panel2Info.boxInspections[0].hasSmoothGradientClean, true);
      assert.equal(panel2Info.boxInspections[0].hasHardFlatRectangleArtifact, false);
      assert.equal(panel2Info.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(panel2Info.boxInspections[0].clipping.hasBorderClipping, false);

      const panel3Info = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="3"]', [
        [100, 120, 340, 880],
      ]);
      assert.equal(panel3Info.untainted, true);
      assertFullResolutionRender({ actualWidth: panel3Info.naturalWidth, actualHeight: panel3Info.naturalHeight, origWidth: 800, origHeight: 1000 });
      assert.equal(panel3Info.boxInspections[0].isUniformSolidFill, true);
      assert.equal(panel3Info.boxInspections[0].textInk.hasTextInk, true);

      // Check DOM text does not leak stray 'เอ'
      const domTexts = await sidePanelPage.evaluate(() =>
        Array.from(document.querySelectorAll('[data-panel-index]')).map((el) => el.innerText || ''),
      );
      assertNoStrayLetterTranslation(domTexts, { label: 'Scenario 2 DOM' });

      // Toggle to original to verify stray 'A' and SFX boxes remained untouched
      await ext.clickToggleOriginal();
      const panel0Orig = await pollUntil(async () => {
        const cur = await extractPanelImageData(sidePanelPage, '[data-panel-index="0"]');
        return countDifferentPixelsInRegion(panel0Trans, cur, [360, 140, 580, 860]) > 200 ? cur : null;
      }, { label: 'Scenario 2 toggle original panel 0' });
      const panel1Orig = await extractPanelImageData(sidePanelPage, '[data-panel-index="1"]');

      assert.equal(countDifferentPixelsInRegion(panel0Trans, panel0Orig, [100, 80, 180, 160]), 0, 'Stray A must not be overwritten');
      assert.ok(countDifferentPixelsInRegion(panel0Trans, panel0Orig, [360, 140, 580, 860]) > 200, 'Dialogue must be translated');
      assert.equal(countDifferentPixelsInRegion(panel1Trans, panel1Orig, [80, 80, 210, 920]), 0, 'STEP SFX preserved');
      assert.equal(countDifferentPixelsInRegion(panel1Trans, panel1Orig, [260, 80, 390, 920]), 0, 'BOOM SFX preserved');
      assert.equal(countDifferentPixelsInRegion(panel1Trans, panel1Orig, [440, 80, 570, 920]), 0, 'SWISH SFX preserved');
      assert.ok(countDifferentPixelsInRegion(panel1Trans, panel1Orig, [680, 160, 880, 840]) > 200, 'WATCH OUT translated');
    });
  });

  it('Scenario 3: Side Panel Reopen & ดูต้นฉบับ Zero-API Cache Replay + Font Size Live Adjustment', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      srv.setScenario('wuxia');

      const { sidePanelPage: sp1 } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-cache',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
        fontSize: 'small',
      });

      await ext.triggerTranslate({ waitForIdle: true });
      const aiCallsBefore = srv.getTelemetry().counts.totalAiCalls;
      assert.equal(aiCallsBefore, 4);

      const bubbleBox = [100, 120, 320, 880];
      const translatedSmallP0 = await extractPanelImageData(sp1, '[data-panel-index="0"]');

      // 1. Toggle ดูต้นฉบับ -> reverts to original with 0 AI calls
      await ext.clickToggleOriginal();
      await pollUntil(async () => {
        const cur = await extractPanelImageData(sp1, '[data-panel-index="0"]');
        return countDifferentPixelsInRegion(translatedSmallP0, cur, bubbleBox) > 200;
      }, { label: 'Scenario 3 toggle to original' });
      assertZeroRepeatAiCalls(aiCallsBefore, srv.getTelemetry().counts.totalAiCalls, 'toggle original');

      // 2. Toggle back -> restores translated with 0 AI calls
      await ext.clickToggleOriginal();
      await pollUntil(async () => {
        const cur = await extractPanelImageData(sp1, '[data-panel-index="0"]');
        return countDifferentPixelsInRegion(translatedSmallP0, cur, bubbleBox) === 0;
      }, { label: 'Scenario 3 toggle back to translated' });
      assertZeroRepeatAiCalls(aiCallsBefore, srv.getTelemetry().counts.totalAiCalls, 'toggle back');

      // 3. Font size live adjustment small -> large with 0 AI calls
      const smallInk = countInkPixelsInBox(translatedSmallP0, bubbleBox);
      await ext.setFontSize('large');
      const translatedLargeP0 = await pollUntil(async () => {
        const cur = await extractPanelImageData(sp1, '[data-panel-index="0"]');
        return countDifferentPixelsInRegion(translatedSmallP0, cur, bubbleBox) > 50 ? cur : null;
      }, { label: 'Scenario 3 fontSize large re-render' });
      assertZeroRepeatAiCalls(aiCallsBefore, srv.getTelemetry().counts.totalAiCalls, 'font size live adjust');
      const largeInk = countInkPixelsInBox(translatedLargeP0, bubbleBox);
      assert.ok(largeInk > smallInk, `Expected large ink (${largeInk}) > small ink (${smallInk})`);

      // 4. Reopen Side Panel -> zero-API cache replay of all 4 panels
      const sp2 = await ext.reopenSidePanel();
      await pollUntil(async () => {
        const p3 = await inspectRenderedPanel(sp2, '[data-panel-index="3"]');
        return p3.found && p3.untainted;
      }, { label: 'Scenario 3 cached panels replay after reopen' });
      assertZeroRepeatAiCalls(aiCallsBefore, srv.getTelemetry().counts.totalAiCalls, 'reopenSidePanel');
    });
  });

  it('Scenario 4: Mid-Chapter หยุด Abort + Per-Panel Re-translate this panel Recovery', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      const ch2 = pages.get('/series/martial-peak/chapter-2');

      await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-stop',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      // Part A: Mid-chapter Stop abort
      srv.setScenario({ name: 'slow', delayMs: 750 });
      await ext.triggerTranslate({ waitForIdle: false });

      await pollUntil(() => srv.getTelemetry().counts.totalAiCalls >= 1, {
        timeoutMs: 10000,
        intervalMs: 50,
        label: 'first slow AI call',
      });
      await ext.clickStop();
      await new Promise((r) => setTimeout(r, 1100));

      const callsAfterAbort = srv.getTelemetry().counts.totalAiCalls;
      assert.ok(callsAfterAbort < ch1.expectedPanelCount, `Expected < 4 calls after abort, got ${callsAfterAbort}`);
      const progress = await ext.getProgress();
      const parsedProg = assertThaiProgressFormat(progress, { total: ch1.expectedPanelCount });
      assert.ok(parsedProg.current < ch1.expectedPanelCount);

      // Part B: Faulty panel 1 followed by per-panel Re-translate recovery on chapter 2
      srv.setScenario('wuxia');
      srv.resetTelemetry();
      srv.queueProviderResponse({
        provider: 'gemini',
        when: (e) => e.imageWidth === 1000, // mp-c2-p2-hd.png (1200x1600 -> 1000x1333)
        payload: { regions: [], glossaryUpdates: [] },
      });

      const { sidePanelPage: sp2 } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch2.path}`);
      await ext.triggerTranslate({ waitForIdle: true });
      assert.equal(srv.getTelemetry().counts.totalAiCalls, 3);

      const faultyP1 = await extractPanelImageData(sp2, '[data-panel-index="1"]');

      srv.queueProviderResponse({
        provider: 'gemini',
        payload: {
          regions: [
            {
              box: [100, 120, 320, 880],
              type: 'dialogue',
              sourceText: 'DISCIPLE REPORT!',
              thaiText: 'ศิษย์น้องรายงานแล้ว ท่านผู้อาวุโส!',
              backgroundType: 'solid',
            },
          ],
          glossaryUpdates: [],
        },
      });

      await ext.clickRetranslatePanel(1);

      const recoveredP1 = await pollUntil(async () => {
        if (srv.getTelemetry().counts.totalAiCalls < 4) return null;
        const cur = await extractPanelImageData(sp2, '[data-panel-index="1"]');
        return countDifferentPixelsInRegion(faultyP1, cur, [100, 120, 320, 880]) > 100 ? cur : null;
      }, { label: 'Scenario 4 panel 1 recovery render' });

      await new Promise((r) => setTimeout(r, 300));
      assert.equal(srv.getTelemetry().counts.totalAiCalls, 4, 'Per-panel retry must increment AI calls by exactly 1');
      assert.ok(countInkPixelsInBox(recoveredP1, [100, 120, 320, 880]) > 50);

      const p1Info = await inspectRenderedPanel(sp2, '[data-panel-index="1"]', [[100, 120, 320, 880]]);
      assert.equal(p1Info.boxInspections[0].clipping.hasBorderClipping, false);
    });
  });

  it('Scenario 5: Multi-Provider Switching (Gemini -> Claude -> OpenAI 400 fallback) on Mixed <img> + <canvas> + Lazy-Load', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const ch1 = pages.get('/series/martial-peak/chapter-1');
      srv.setScenario('default');

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${ch1.path}`);

      // 1. Gemini
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'key-gem',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });
      await ext.triggerTranslate({ waitForIdle: true });
      const gemTel = srv.getTelemetry();
      assert.equal(gemTel.counts.gemini, 4);
      const gemWide = gemTel.calls.find((c) => c.imageWidth === 1000);
      assert.ok(gemWide);
      assertApiResizedJpeg({
        width: gemWide.imageWidth,
        height: gemWide.imageHeight,
        mimeType: gemWide.imageMimeType,
        origWidth: 1400,
        origHeight: 1800,
      });

      // 2. Claude
      srv.resetTelemetry();
      await ext.configureSettings({
        provider: 'claude',
        apiKey: 'key-claude',
        baseUrl: `${srv.baseUrl}/claude`,
        model: 'claude-3-5-sonnet-latest',
        styleMode: 'fantasy',
        skipSfx: true,
      });
      await ext.triggerTranslate({ waitForIdle: true });
      const claudeTel = srv.getTelemetry();
      assert.equal(claudeTel.counts.claude, 4);
      assert.equal(claudeTel.calls[0].headers['x-api-key'], 'key-claude');

      // 3. OpenAI-compatible with response_format 400 fallback
      srv.resetTelemetry();
      srv.setScenario('openai-400-response-format');
      await ext.configureSettings({
        provider: 'openai',
        apiKey: 'key-openai',
        baseUrl: `${srv.baseUrl}/openai/v1`,
        model: 'gpt-4o-mini',
        styleMode: 'general',
        skipSfx: false,
      });
      await ext.triggerTranslate({ waitForIdle: true });
      const oaiTel = srv.getTelemetry();
      assert.ok(oaiTel.calls.some((c) => c.hasResponseFormat === true), 'Expected initial OpenAI response_format attempt');
      assert.equal(oaiTel.calls.filter((c) => !c.hasResponseFormat).length, 4, 'Expected 4 successful retries without response_format');
      assert.equal(oaiTel.calls[0].headers.authorization, 'Bearer key-openai');

      for (let i = 0; i < ch1.expectedPanelCount; i++) {
        const panel = await inspectRenderedPanel(sidePanelPage, `[data-panel-index="${i}"]`);
        assert.equal(panel.untainted, true);
        assertFullResolutionRender({
          actualWidth: panel.naturalWidth,
          actualHeight: panel.naturalHeight,
          origWidth: ch1.panels[i].width,
          origHeight: ch1.panels[i].height,
        });
      }
    });
  });

  it('Scenario 6: Tall Webtoon Strip (800x3600) + Stacked Thai Vowels/Tone Marks Non-Clipping End-to-End Flow', async () => {
    await withIsolatedEnv(async ({ srv, ext }) => {
      const { pages } = buildChapterFixtures(srv.baseUrl);
      const edge1 = pages.get('/series/edge-cases/chapter-1');
      srv.setScenario('thai-tall-vowels');

      const { sidePanelPage } = await ext.openChapterAndSidePanel(`${srv.baseUrl}${edge1.path}`);
      await ext.configureSettings({
        provider: 'gemini',
        apiKey: 'test-gem-tall',
        baseUrl: `${srv.baseUrl}/gemini`,
        model: 'gemini-2.5-flash',
        styleMode: 'wuxia',
        skipSfx: true,
      });

      await ext.triggerTranslate({ waitForIdle: true });
      assertThaiProgressFormat(await ext.getProgress(), { current: 3, total: 3, percent: 100 });

      assertToneMarksIntact('ก็ที่ผู้พี่ข้าดื่มน้ำนี้เพื่อรู้ความจริงเถิด', [
        'ก็',
        'ที่',
        'ผู้',
        'พี่',
        'ข้า',
        'น้ำ',
      ]);

      const box = [180, 120, 680, 880];
      const tallPanel = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]', [box]);
      assert.equal(tallPanel.found, true);
      assert.equal(tallPanel.untainted, true);
      assertFullResolutionRender({
        actualWidth: tallPanel.naturalWidth,
        actualHeight: tallPanel.naturalHeight,
        origWidth: 800,
        origHeight: 3600,
        label: 'Scenario 6 tall strip',
      });
      assert.equal(tallPanel.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(tallPanel.boxInspections[0].clipping.hasBorderClipping, false);

      const widePanel = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="1"]', [box]);
      assert.equal(widePanel.untainted, true);
      assertFullResolutionRender({
        actualWidth: widePanel.naturalWidth,
        actualHeight: widePanel.naturalHeight,
        origWidth: 1600,
        origHeight: 1200,
        label: 'Scenario 6 wide hi-res strip',
      });
      assert.equal(widePanel.boxInspections[0].textInk.hasTextInk, true);
      assert.equal(widePanel.boxInspections[0].clipping.hasBorderClipping, false);
    });
  });
});
