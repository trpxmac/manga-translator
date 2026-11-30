import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { scaleNormalizedBoxToPixels } from '../../src/render/canvasRenderer.js';
import { sampleBoxPerimeterAndInterior } from '../e2e/helpers/canvasVerifier.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

async function removeDirWithRetry(dirPath, attempts = 8) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

describe('M3 Full-Resolution Canvas Renderer — Pixel & FontScale Verification', () => {
  let context;
  let page;
  let userDataDir;

  before(async () => {
    const exePath = chromium.executablePath();
    assert.ok(exePath.includes('chromium-1243'), `Expected chromium-1243, got ${exePath}`);

    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-translator-m3-render-'));
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${REPO_ROOT}`,
        `--load-extension=${REPO_ROOT}`,
      ],
    });

    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extensionId = new URL(sw.url()).host;

    page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, {
      waitUntil: 'load',
    });
  });

  after(async () => {
    if (context) await context.close();
    if (userDataDir) await removeDirWithRetry(userDataDir);
  });

  it('scaleNormalizedBoxToPixels clamps 0..1000 coordinates to exact full-res bounds', () => {
    assert.deepEqual(scaleNormalizedBoxToPixels([100, 200, 350, 700], 1600, 2400), {
      x: 320,
      y: 240,
      width: 800,
      height: 600,
    });
    assert.deepEqual(scaleNormalizedBoxToPixels([-20, 950, 1100, 1050], 800, 1000), {
      x: 760,
      y: 0,
      width: 40,
      height: 1000,
    });
  });

  it('renders full-resolution 1600x2400 composite with solid bubble, complex gradient/mist, skipped SFX, and zero clipping', async () => {
    const samplerStr = sampleBoxPerimeterAndInterior.toString();

    const evalRes = await page.evaluate(async (verifierFnStr) => {
      const sampler = new Function(`return (${verifierFnStr});`)();
      const { renderTranslatedPanel } = await import('/src/render/canvasRenderer.js');

      const W = 1600;
      const H = 2400;
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = W;
      srcCanvas.height = H;
      const sctx = srcCanvas.getContext('2d');

      // Background: dark-to-light blue/purple gradient across the whole page
      const grad = sctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, '#182442');
      grad.addColorStop(0.5, '#3b5180');
      grad.addColorStop(1, '#9ab3db');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, W, H);

      // Region 1: Solid white speech bubble [100..260, 120..520] -> px [160..832, 240..624]
      sctx.fillStyle = '#f8f8f6';
      sctx.fillRect(140, 220, 712, 424);
      sctx.fillStyle = '#111111';
      sctx.fillRect(260, 350, 420, 140); // simulated foreign text inside solid bubble

      // Region 2: Floating text over vertical gradient [450..650, 180..820] -> px [288..1312, 1080..1560]
      // Simulated dark foreign text inside gradient region
      sctx.fillStyle = '#0d0d0d';
      sctx.fillRect(420, 1220, 760, 180);

      // Region 3: Skipped SFX region [760..860, 620..920] -> px [992..1472, 1824..2064]
      sctx.fillStyle = '#dc2626';
      sctx.fillRect(1020, 1850, 400, 180);

      const regions = [
        {
          box: [100, 120, 260, 520],
          type: 'dialogue',
          sourceText: 'Brother Yang, watch out!',
          thaiText: 'ศิษย์พี่หยางไค! รีบหนีไปซะ!',
          backgroundType: 'solid',
        },
        {
          box: [450, 180, 650, 820],
          type: 'narration',
          sourceText: 'The mist gathers around us all.',
          thaiText: 'ผู้พี่น้ำก็อยู่ที่ข้าทั้งสิ้น',
          backgroundType: 'complex',
        },
        {
          box: [760, 620, 860, 920],
          type: 'sfx',
          sourceText: 'BOOM',
          thaiText: 'ตูม!',
          backgroundType: 'complex',
        },
      ];

      const beforeData = sctx.getImageData(1200, 1940, 1, 1).data;

      const rendered = await renderTranslatedPanel({
        sourceImage: srcCanvas,
        regions,
        fontScale: 1.0,
        skipSfx: true,
        getUrlFn: (p) => chrome.runtime.getURL(p),
      });

      const rctx = rendered.canvas.getContext('2d');
      const fullData = rctx.getImageData(0, 0, rendered.width, rendered.height).data;
      const sfxCenterAfter = [
        fullData[(1940 * W + 1200) * 4],
        fullData[(1940 * W + 1200) * 4 + 1],
        fullData[(1940 * W + 1200) * 4 + 2],
      ];

      const solidCheck = sampler(fullData, W, H, regions[0].box);
      const complexCheck = sampler(fullData, W, H, regions[1].box);

      return {
        width: rendered.width,
        height: rendered.height,
        canvasW: rendered.canvas.width,
        canvasH: rendered.canvas.height,
        hasDataUrl: typeof rendered.dataUrl === 'string' && rendered.dataUrl.startsWith('data:image/png;base64,'),
        renderedCount: rendered.renderedRegions.length,
        sfxCenterBefore: [beforeData[0], beforeData[1], beforeData[2]],
        sfxCenterAfter,
        solidCheck,
        complexCheck,
      };
    }, samplerStr);

    assert.equal(evalRes.width, 1600);
    assert.equal(evalRes.height, 2400);
    assert.equal(evalRes.canvasW, 1600);
    assert.equal(evalRes.canvasH, 2400);
    assert.equal(evalRes.hasDataUrl, true);
    assert.equal(evalRes.renderedCount, 2, 'SFX region must be skipped when skipSfx=true');
    assert.deepEqual(evalRes.sfxCenterAfter, evalRes.sfxCenterBefore, 'Skipped SFX pixels must remain untouched');

    // Solid speech bubble assertions
    assert.equal(evalRes.solidCheck.isUniformSolidFill, true, 'Solid bubble should have uniform fill');
    assert.equal(evalRes.solidCheck.textInk.hasTextInk, true, 'Solid bubble must have Thai ink');
    assert.equal(evalRes.solidCheck.clipping.hasBorderClipping, false, 'Solid bubble must not clip border');

    // Complex gradient/mist assertions
    assert.equal(evalRes.complexCheck.hasHardFlatRectangleArtifact, false, 'Complex gradient must not have flat rectangle artifact');
    assert.equal(evalRes.complexCheck.hasSmoothGradientClean, true, 'Complex gradient must pass smooth gradient clean');
    assert.equal(evalRes.complexCheck.textInk.hasTextInk, true, 'Complex gradient must have Thai ink');
    assert.equal(evalRes.complexCheck.clipping.hasBorderClipping, false, 'Complex gradient must not clip border');
  });

  it('re-renders cleanly across fontScale 0.85 -> 1.0 -> 1.2 -> 0.85 without mutating inputs or ghosting', async () => {
    const res = await page.evaluate(async () => {
      const { renderTranslatedPanel } = await import('/src/render/canvasRenderer.js');

      const W = 800;
      const H = 600;
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = W;
      srcCanvas.height = H;
      const sctx = srcCanvas.getContext('2d');
      sctx.fillStyle = '#ffffff';
      sctx.fillRect(0, 0, W, H);

      const regions = [
        {
          box: [100, 100, 700, 900],
          type: 'dialogue',
          sourceText: 'Look at that',
          thaiText: 'ข้าก็อยู่ที่นี่แล้ว',
          backgroundType: 'solid',
        },
      ];
      const regionsSnapshot = JSON.stringify(regions);

      const measureInkSpan = (canvas) => {
        const ctx = canvas.getContext('2d');
        const data = ctx.getImageData(0, 0, W, H).data;
        let minY = H;
        let maxY = -1;
        let inkCount = 0;
        for (let y = 0; y < H; y += 1) {
          for (let x = 0; x < W; x += 1) {
            const idx = (y * W + x) * 4;
            if (data[idx] < 245 || data[idx + 1] < 245 || data[idx + 2] < 245) {
              inkCount += 1;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        return { inkCount, inkHeight: maxY >= minY ? maxY - minY + 1 : 0, dataUrl: canvas.toDataURL('image/png') };
      };

      const r085a = await renderTranslatedPanel({ sourceImage: srcCanvas, regions, fontScale: 0.85, getUrlFn: (p) => chrome.runtime.getURL(p) });
      const r100 = await renderTranslatedPanel({ sourceImage: srcCanvas, regions, fontScale: 1.0, getUrlFn: (p) => chrome.runtime.getURL(p) });
      const r120 = await renderTranslatedPanel({ sourceImage: srcCanvas, regions, fontScale: 1.2, getUrlFn: (p) => chrome.runtime.getURL(p) });
      const r085b = await renderTranslatedPanel({ sourceImage: srcCanvas, regions, fontScale: 0.85, getUrlFn: (p) => chrome.runtime.getURL(p) });

      return {
        inputsUnchanged: JSON.stringify(regions) === regionsSnapshot,
        fontSize085: r085a.renderedRegions[0].fontSize,
        fontSize100: r100.renderedRegions[0].fontSize,
        fontSize120: r120.renderedRegions[0].fontSize,
        span085a: measureInkSpan(r085a.canvas),
        span120: measureInkSpan(r120.canvas),
        span085b: measureInkSpan(r085b.canvas),
      };
    });

    assert.equal(res.inputsUnchanged, true);
    assert.ok(res.fontSize085 < res.fontSize100 && res.fontSize100 < res.fontSize120);
    assert.ok(res.span085a.inkHeight < res.span120.inkHeight, 'Larger fontScale must render taller ink');
    assert.equal(res.span085a.dataUrl, res.span085b.dataUrl, 'Stepping back from 1.2 to 0.85 must produce identical output with zero ghosting');
  });
});
