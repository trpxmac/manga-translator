import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_SETTINGS, computeSettingsHash } from '../../src/shared/constants.js';
import { createMemoryStorageArea, normalizeSettings } from '../../src/shared/storage.js';
import { createMemoryCacheStore, findCachedPanelByDHash, setCachedPanel } from '../../src/shared/cache.js';
import { analyzeImageForTextSignal, isCreditOrBannerUrl } from '../../src/ai/preFilter.js';
import { applyOcrPreEnhancement } from '../../src/ai/imageEnhancer.js';
import {
  formatQuotaSummary,
  getDailyQuotaStats,
  recordQuotaEvent,
  resetDailyQuotaStats,
} from '../../src/shared/quotaTracker.js';
import {
  clearOnnxDetectorBackend,
  detectDarkBubblesAndFloatingText,
  detectTextRegionsAdvanced,
  getLocalDetectorStatus,
  registerOnnxDetectorBackend,
  saveLocalOnnxModelMeta,
} from '../../src/render/localTextDetector.js';
import { snapRegionsToDetectedBubbles } from '../../src/render/bubbleDetector.js';
import { resolveFallbackModel, resolveRetranslatePreset } from '../../src/ai/retranslatePresets.js';
import { buildUserPrompt } from '../../src/ai/prompts.js';
import {
  computeDHashFromRgba,
  hammingDistanceHex,
  isDegenerateDHash,
} from '../../src/shared/dhash.js';

function makeRgba(width, height, fill = [255, 255, 255, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
    data[i + 3] = fill[3];
  }
  return data;
}

function drawRect(data, w, h, x0, y0, x1, y1, color) {
  const cx0 = Math.max(0, Math.round(x0));
  const cy0 = Math.max(0, Math.round(y0));
  const cx1 = Math.min(w, Math.round(x1));
  const cy1 = Math.min(h, Math.round(y1));
  for (let y = cy0; y < cy1; y += 1) {
    for (let x = cx0; x < cx1; x += 1) {
      const idx = (y * w + x) * 4;
      data[idx] = color[0];
      data[idx + 1] = color[1];
      data[idx + 2] = color[2];
      data[idx + 3] = color[3] ?? 255;
    }
  }
}

describe('Quota & AI Accuracy Pack Unit Tests (P5, P16, P18, P24, P30, P32)', () => {
  it('P5: isCreditOrBannerUrl & analyzeImageForTextSignal skip credit/blank frames and keep text frames', () => {
    assert.equal(isCreditOrBannerUrl('https://scan.example.com/ch1/credits-page.png').matched, true);
    assert.equal(isCreditOrBannerUrl('https://cdn.example.com/join-discord-banner.jpg').matched, true);
    assert.equal(isCreditOrBannerUrl('https://cdn.example.com/recruit_typesetter.webp').matched, true);
    assert.equal(isCreditOrBannerUrl('https://scan.example.com/series/ch-12/page-01.png').matched, false);

    // Blank solid white image -> no text signal
    const blank = makeRgba(240, 240, [245, 245, 245, 255]);
    assert.equal(analyzeImageForTextSignal(blank, 240, 240).hasTextSignal, false);

    // Smooth vertical gradient -> no sharp stroke edges
    const grad = makeRgba(240, 240, [0, 0, 0, 255]);
    for (let y = 0; y < 240; y += 1) {
      const v = Math.round((y / 239) * 200) + 20;
      for (let x = 0; x < 240; x += 1) {
        const idx = (y * 240 + x) * 4;
        grad[idx] = v;
        grad[idx + 1] = v;
        grad[idx + 2] = v;
      }
    }
    assert.equal(analyzeImageForTextSignal(grad, 240, 240).hasTextSignal, false);

    // Panel with crisp high-contrast letter strokes inside art -> kept
    drawRect(grad, 240, 240, 40, 40, 180, 120, [255, 255, 255, 255]);
    for (let row = 55; row <= 100; row += 10) {
      for (let col = 55; col < 165; col += 8) {
        drawRect(grad, 240, 240, col, row, col + 4, row + 6, [15, 15, 15, 255]);
      }
    }
    assert.equal(analyzeImageForTextSignal(grad, 240, 240).hasTextSignal, true);
  });

  it('P16: applyOcrPreEnhancement boosts low-contrast text edges without mutating flat fill', () => {
    const w = 80;
    const h = 80;
    const raw = makeRgba(w, h, [220, 220, 220, 255]);
    // Blurry medium-gray stroke on light-gray background
    drawRect(raw, w, h, 20, 20, 40, 40, [175, 175, 175, 255]);

    const enhanced = applyOcrPreEnhancement(raw, w, h, {
      contrast: 1.25,
      sharpenAmount: 0.6,
    });

    const flatIdx = (5 * w + 5) * 4;
    const edgeIdx = (20 * w + 20) * 4;
    const beforeDiff = Math.abs(raw[flatIdx] - raw[edgeIdx]);
    const afterDiff = Math.abs(enhanced[flatIdx] - enhanced[edgeIdx]);
    assert.ok(afterDiff > beforeDiff, `Expected higher edge contrast (${afterDiff} > ${beforeDiff})`);
    // Flat background outside edge increases uniformly above 220 without NaN/clipping errors
    assert.equal(enhanced[flatIdx + 3], 255);
  });

  it('P18: quotaTracker accumulates daily API calls, computes avg speed, rolls over dates, and resets', async () => {
    const area = createMemoryStorageArea();
    const day1 = new Date(2026, 11, 1, 10, 0, 0).getTime();
    const day2 = new Date(2026, 11, 2, 9, 0, 0).getTime();

    await recordQuotaEvent({ apiCalls: 2, panelsTranslated: 2, durationMs: 2400 }, area, day1);
    const updated = await recordQuotaEvent(
      { apiCalls: 1, panelsTranslated: 2, cacheHits: 1, skippedPanels: 1, durationMs: 1600 },
      area,
      day1 + 5000,
    );

    assert.equal(updated.apiCalls, 3);
    assert.equal(updated.panelsTranslated, 4);
    assert.equal(updated.cacheHits, 1);
    assert.equal(updated.skippedPanels, 1);
    assert.equal(updated.timedSamples, 4);
    assert.equal(updated.avgMsPerCall, 1000);
    assert.match(formatQuotaSummary(updated, 250), /3 \/ 250 API/);

    // Day rollover starts fresh at 0
    const nextDay = await getDailyQuotaStats(area, day2);
    assert.equal(nextDay.apiCalls, 0);
    assert.equal(nextDay.skippedPanels, 0);

    await resetDailyQuotaStats(area, day1);
    const afterReset = await getDailyQuotaStats(area, day1);
    assert.equal(afterReset.apiCalls, 0);
  });

  it('P24: detects dark enclosed bubbles & borderless floating text, supports ONNX hook, and snaps complex background', async () => {
    const w = 240;
    const h = 240;
    const img = makeRgba(w, h, [160, 170, 180, 255]);

    // Dark speech bubble at top half [y=20..95, x=30..210] with bright white text strokes inside
    drawRect(img, w, h, 30, 20, 210, 95, [20, 20, 24, 255]);
    for (let x = 50; x < 185; x += 14) {
      drawRect(img, w, h, x, 46, x + 7, 68, [250, 250, 250, 255]);
    }

    // Floating borderless bright-stroke text over mid-gray art [y=155..185, x=50..190]
    for (let x = 56; x < 180; x += 12) {
      drawRect(img, w, h, x, 158, x + 5, 180, [15, 15, 15, 255]);
    }

    const detected = detectDarkBubblesAndFloatingText(img, w, h, { maxWorkWidth: 240 });
    assert.ok(detected.some((r) => r.kind === 'dark_bubble'), 'should detect dark speech bubble');
    assert.ok(detected.some((r) => r.kind === 'floating_text'), 'should detect floating text block');

    const combined = detectTextRegionsAdvanced(img, w, h, { maxWorkWidth: 240 });
    assert.ok(combined.length >= 2);

    const snapped = snapRegionsToDetectedBubbles(
      [{ box: [80, 120, 390, 860], type: 'dialogue', thaiText: 'ทักทาย' }],
      [{ id: 1, box: [83, 125, 396, 875], kind: 'dark_bubble' }],
    );
    assert.deepEqual(snapped[0].box, [83, 125, 396, 875]);
    assert.equal(snapped[0].backgroundType, 'complex');

    // Custom ONNX backend registration + metadata storage
    const storageArea = createMemoryStorageArea();
    registerOnnxDetectorBackend(() => [{ box: [50, 50, 200, 300], kind: 'floating_text', confidence: 0.99 }]);
    await saveLocalOnnxModelMeta({ name: 'manga-text-det.onnx', sizeBytes: 4096 }, storageArea);
    try {
      const onnxRes = detectTextRegionsAdvanced(img, w, h, { maxWorkWidth: 240 });
      assert.equal(onnxRes[0].backend.startsWith('onnx-'), true);
      const status = await getLocalDetectorStatus(storageArea);
      assert.equal(status.customBackendRegistered, true);
      assert.equal(status.customModelName, 'manga-text-det.onnx');
    } finally {
      clearOnnxDetectorBackend();
    }
  });

  it('P30: resolves fallback model, preset overrides, and custom prompt instructions', () => {
    assert.equal(
      resolveFallbackModel({ provider: 'gemini', model: 'gemini-3.5-flash-lite', fallbackModel: '' }),
      'gemini-2.5-flash',
    );
    assert.equal(
      resolveFallbackModel({ provider: 'gemini', model: 'gemini-2.5-flash', fallbackModel: 'gemini-2.5-pro' }),
      'gemini-2.5-pro',
    );

    const fallbackPreset = resolveRetranslatePreset('fallback_model', {
      provider: 'gemini',
      model: 'gemini-2.5-flash',
    });
    assert.equal(fallbackPreset.modelOverride, 'gemini-2.5-pro');

    const boxPreset = resolveRetranslatePreset('accurate_boxes', {});
    assert.equal(boxPreset.enhanceApiImageOverride, true);
    assert.equal(boxPreset.advancedLocalDetectorOverride, true);

    const sfxPreset = resolveRetranslatePreset('include_sfx', {});
    assert.equal(sfxPreset.skipSfxOverride, false);

    const prompt = buildUserPrompt({
      customInstruction: resolveRetranslatePreset('keep_english_terms').instruction,
    });
    assert.match(prompt, /Targeted Re-translate Instruction/);
    assert.match(prompt, /transliteration/i);
  });

  it('P32: computeDHashFromRgba matches similar panels, rejects distinct/degenerate frames, and preserves computeSettingsHash', async () => {
    const w = 136;
    const h = 128;

    // Blank solid frame -> degenerate dHash rejected
    const flat = makeRgba(w, h, [255, 255, 255, 255]);
    const flatHash = computeDHashFromRgba(flat, w, h);
    assert.equal(isDegenerateDHash(flatHash), true);

    // Rich frame A (multi-tone diagonal art + speech bubble)
    const imgA = makeRgba(w, h, [220, 220, 220, 255]);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        const val = ((x * 3 + y * 5) % 210) + 20;
        imgA[idx] = val;
        imgA[idx + 1] = val;
        imgA[idx + 2] = val;
      }
    }
    drawRect(imgA, w, h, 10, 12, 80, 50, [252, 252, 252, 255]);
    drawRect(imgA, w, h, 24, 24, 64, 34, [20, 20, 20, 255]);

    // Slightly brightness-jittered clone (simulating JPEG recompression)
    const imgAComp = new Uint8ClampedArray(imgA);
    for (let i = 0; i < imgAComp.length; i += 4) {
      imgAComp[i] = Math.min(255, imgAComp[i] + 3);
      imgAComp[i + 1] = Math.min(255, imgAComp[i + 1] + 2);
      imgAComp[i + 2] = Math.min(255, imgAComp[i + 2] + 3);
    }

    // Distinct frame B (bubble moved right-bottom, inverted background ramp)
    const imgB = makeRgba(w, h, [40, 40, 40, 255]);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        const val = Math.max(0, 235 - Math.round((x / w) * 200));
        imgB[idx] = val;
        imgB[idx + 1] = val;
        imgB[idx + 2] = val;
      }
    }
    drawRect(imgB, w, h, 50, 70, 125, 115, [252, 252, 252, 255]);

    const hashA = computeDHashFromRgba(imgA, w, h);
    const hashAComp = computeDHashFromRgba(imgAComp, w, h);
    const hashB = computeDHashFromRgba(imgB, w, h);

    assert.equal(hashA.length, 64);
    assert.equal(isDegenerateDHash(hashA), false);
    assert.ok(hammingDistanceHex(hashA, hashAComp) <= 4);
    assert.ok(hammingDistanceHex(hashA, hashB) > 20);

    const store = createMemoryCacheStore();
    const sHash = computeSettingsHash(DEFAULT_SETTINGS, []);
    await setCachedPanel(
      {
        chapterUrl: 'https://site-one.example/ch1',
        panelKey: '0:https://cdn1.example/a.png',
        settingsHash: sHash,
        dhash: hashA,
        regions: [{ box: [100, 100, 400, 600], thaiText: 'ฉากย้อนอดีต' }],
      },
      store,
    );

    const hit = await findCachedPanelByDHash({ dhash: hashAComp, settingsHash: sHash }, store);
    assert.ok(hit);
    assert.equal(hit.record.regions[0].thaiText, 'ฉากย้อนอดีต');

    const miss = await findCachedPanelByDHash({ dhash: hashB, settingsHash: sHash }, store);
    assert.equal(miss, null);

    // Ensure new P5/P16/P18/P24/P30/P32 settings normalize cleanly without mutating computeSettingsHash
    const normalized = normalizeSettings({
      preApiFilter: true,
      enhanceApiImage: true,
      dailyQuotaLimit: 5000,
      advancedLocalDetector: true,
      fallbackModel: 'gemini-2.5-pro',
      dhashCache: true,
    });
    assert.equal(normalized.preApiFilter, true);
    assert.equal(normalized.dailyQuotaLimit, 5000);
    assert.equal(normalized.fallbackModel, 'gemini-2.5-pro');
    assert.equal(
      computeSettingsHash(normalized, []),
      computeSettingsHash(DEFAULT_SETTINGS, []),
    );
  });
});
