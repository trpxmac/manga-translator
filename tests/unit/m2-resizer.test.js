import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import {
  computeTargetDimensions,
  computeVerticalSlices,
  resizeImageForApi,
  scaleNormalizedBoxToPixels,
} from '../../src/ai/resizer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

async function removeDirWithRetry(dirPath, attempts = 8) {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

describe('M2 Resizer (resizer.js)', () => {
  it('computes proportional target dimensions bounded by maxWidth', () => {
    assert.deepEqual(computeTargetDimensions(2000, 3000, 1000), {
      width: 1000,
      height: 1500,
      scale: 0.5,
    });
    assert.deepEqual(computeTargetDimensions(800, 1200, 1000), {
      width: 800,
      height: 1200,
      scale: 1,
    });
    const tall = computeTargetDimensions(1200, 9600, 1000);
    assert.equal(tall.width, 1000);
    assert.equal(tall.height, 8000);
    assert.ok(Math.abs(tall.scale - 1000 / 1200) < 1e-9);

    assert.throws(() => computeTargetDimensions(0, 100, 1000), RangeError);
    assert.throws(() => computeTargetDimensions(100, -10, 1000), RangeError);
    assert.throws(() => computeTargetDimensions(NaN, 100, 1000), RangeError);
  });

  it('scales normalized 0..1000 boxes to full-resolution pixels and clamps bounds', () => {
    assert.deepEqual(scaleNormalizedBoxToPixels([100, 200, 500, 800], 2000, 3000), {
      x: 400,
      y: 300,
      width: 1200,
      height: 1200,
    });
    assert.deepEqual(scaleNormalizedBoxToPixels([-50, 900, 1200, 1500], 2000, 3000), {
      x: 1800,
      y: 0,
      width: 200,
      height: 3000,
    });
    assert.deepEqual(scaleNormalizedBoxToPixels([500, 500, 500, 600], 1000, 1000), {
      x: 500,
      y: 500,
      width: 100,
      height: 0,
    });
    assert.throws(() => scaleNormalizedBoxToPixels([0, 0, 100], 1000, 1000), TypeError);
  });

  it('supports injectable Node encoder without mutating caller full-res input metadata', async () => {
    const fullRes = { width: 2400, height: 3600 };
    const frozenInput = Object.freeze({ ...fullRes });
    let capturedParams = null;

    const result = await resizeImageForApi(frozenInput, {
      maxWidth: 1000,
      quality: 0.82,
      encoder: async (_img, params) => {
        capturedParams = params;
        return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
      },
    });

    assert.deepEqual(capturedParams, {
      width: 1000,
      height: 1500,
      origWidth: 2400,
      origHeight: 3600,
      quality: 0.82,
      mimeType: 'image/jpeg',
    });
    assert.equal(result.mimeType, 'image/jpeg');
    assert.equal(result.width, 1000);
    assert.equal(result.height, 1500);
    assert.equal(result.origWidth, 2400);
    assert.equal(result.origHeight, 3600);
    assert.ok(result.base64.length > 0);
  });

  it('performs real Canvas JPEG resize in headless Chromium 1243 without mutating full-res originals', async () => {
    const exePath = chromium.executablePath();
    assert.ok(
      exePath.includes('chromium-1243'),
      `Expected Playwright chromium-1243 executable, got: ${exePath}`,
    );

    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));
    const sidePanelPath = manifest.side_panel.default_path.replace(/^\//, '');
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-translator-m2-resizer-'));

    const swErrors = [];
    const consoleErrors = [];
    const pageErrors = [];
    let context;

    try {
      context = await chromium.launchPersistentContext(userDataDir, {
        channel: 'chromium',
        headless: true,
        args: [
          `--disable-extensions-except=${REPO_ROOT}`,
          `--load-extension=${REPO_ROOT}`,
        ],
      });

      let [serviceWorker] = context.serviceWorkers();
      if (!serviceWorker) {
        serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15000 });
      }
      serviceWorker.on('pageerror', (err) => swErrors.push(String(err)));

      const extensionId = new URL(serviceWorker.url()).host;
      const page = await context.newPage();
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (err) => pageErrors.push(String(err)));

      await page.goto(`chrome-extension://${extensionId}/${sidePanelPath}`, { waitUntil: 'load' });

      const check = await page.evaluate(async () => {
        const { resizeImageForApi } = await import('/src/ai/resizer.js');

        function decodeBase64(b64) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          return bytes;
        }

        // Case A: HTMLCanvasElement 2000x3000 -> resized to 1000x1500 JPEG, original untouched
        const hiResCanvas = document.createElement('canvas');
        hiResCanvas.width = 2000;
        hiResCanvas.height = 3000;
        const hiCtx = hiResCanvas.getContext('2d');
        hiCtx.fillStyle = '#224488';
        hiCtx.fillRect(0, 0, 2000, 3000);
        hiCtx.fillStyle = '#ffffff';
        hiCtx.fillRect(200, 200, 600, 400);

        const resA = await resizeImageForApi(hiResCanvas, { maxWidth: 1000, quality: 0.82 });
        const bytesA = decodeBase64(resA.base64);
        const decodedBitmapA = await createImageBitmap(new Blob([bytesA], { type: 'image/jpeg' }));
        const caseA = {
          origCanvasWidthAfter: hiResCanvas.width,
          origCanvasHeightAfter: hiResCanvas.height,
          mimeType: resA.mimeType,
          width: resA.width,
          height: resA.height,
          origWidth: resA.origWidth,
          origHeight: resA.origHeight,
          jpegHeaderOk: bytesA[0] === 0xff && bytesA[1] === 0xd8 && bytesA[2] === 0xff,
          jpegFooterOk: bytesA[bytesA.length - 2] === 0xff && bytesA[bytesA.length - 1] === 0xd9,
          decodedWidth: decodedBitmapA.width,
          decodedHeight: decodedBitmapA.height,
        };
        decodedBitmapA.close();

        // Case B: Transparent PNG Blob 1600x800 -> resized to 1000x500 JPEG with white background fill
        const pngCanvas = new OffscreenCanvas(1600, 800);
        const pCtx = pngCanvas.getContext('2d');
        pCtx.clearRect(0, 0, 1600, 800);
        pCtx.fillStyle = '#111111';
        pCtx.fillRect(700, 300, 200, 200);
        const pngBlob = await pngCanvas.convertToBlob({ type: 'image/png' });

        const resB = await resizeImageForApi(pngBlob, { maxWidth: 1000, quality: 0.85 });
        const bytesB = decodeBase64(resB.base64);
        const decodedBitmapB = await createImageBitmap(new Blob([bytesB], { type: 'image/jpeg' }));
        const inspectCanvas = new OffscreenCanvas(decodedBitmapB.width, decodedBitmapB.height);
        const iCtx = inspectCanvas.getContext('2d');
        iCtx.drawImage(decodedBitmapB, 0, 0);
        const cornerPixel = Array.from(iCtx.getImageData(5, 5, 1, 1).data);
        decodedBitmapB.close();

        const caseB = {
          width: resB.width,
          height: resB.height,
          origWidth: resB.origWidth,
          origHeight: resB.origHeight,
          jpegHeaderOk: bytesB[0] === 0xff && bytesB[1] === 0xd8 && bytesB[2] === 0xff,
          cornerPixel,
        };

        // Case C: ImageBitmap 800x1200 (<= 1000px) keeps dimensions and stays open
        const smallCanvas = new OffscreenCanvas(800, 1200);
        const sCtx = smallCanvas.getContext('2d');
        sCtx.fillStyle = '#eeeeee';
        sCtx.fillRect(0, 0, 800, 1200);
        const smallBitmap = await createImageBitmap(smallCanvas);
        const resC = await resizeImageForApi(smallBitmap, { maxWidth: 1000, quality: 0.82 });
        const caseC = {
          width: resC.width,
          height: resC.height,
          origWidth: resC.origWidth,
          origHeight: resC.origHeight,
          bitmapStillUsableWidth: smallBitmap.width,
        };
        smallBitmap.close();

        return { caseA, caseB, caseC };
      });

      assert.equal(check.caseA.origCanvasWidthAfter, 2000);
      assert.equal(check.caseA.origCanvasHeightAfter, 3000);
      assert.equal(check.caseA.mimeType, 'image/jpeg');
      assert.equal(check.caseA.width, 1000);
      assert.equal(check.caseA.height, 1500);
      assert.equal(check.caseA.origWidth, 2000);
      assert.equal(check.caseA.origHeight, 3000);
      assert.equal(check.caseA.jpegHeaderOk, true);
      assert.equal(check.caseA.jpegFooterOk, true);
      assert.equal(check.caseA.decodedWidth, 1000);
      assert.equal(check.caseA.decodedHeight, 1500);

      assert.equal(check.caseB.width, 1000);
      assert.equal(check.caseB.height, 500);
      assert.equal(check.caseB.origWidth, 1600);
      assert.equal(check.caseB.origHeight, 800);
      assert.equal(check.caseB.jpegHeaderOk, true);
      assert.ok(check.caseB.cornerPixel[0] > 240, 'Transparent corner should be white-filled R>240');
      assert.ok(check.caseB.cornerPixel[1] > 240, 'Transparent corner should be white-filled G>240');
      assert.ok(check.caseB.cornerPixel[2] > 240, 'Transparent corner should be white-filled B>240');

      assert.equal(check.caseC.width, 800);
      assert.equal(check.caseC.height, 1200);
      assert.equal(check.caseC.origWidth, 800);
      assert.equal(check.caseC.origHeight, 1200);
      assert.equal(check.caseC.bitmapStillUsableWidth, 800);

      assert.deepEqual(swErrors, []);
      assert.deepEqual(consoleErrors, []);
      assert.deepEqual(pageErrors, []);
    } finally {
      if (context) {
        await context.close();
      }
      await removeDirWithRetry(userDataDir);
    }
  });

  it('computes overlapping vertical slices only for tall webtoon strips without tiny trailing remainders', () => {
    assert.deepEqual(computeVerticalSlices(800, 1200), [{ yStart: 0, yEnd: 1200 }]);
    assert.deepEqual(computeVerticalSlices(800, 1600), [{ yStart: 0, yEnd: 1600 }]);

    const tallSlices = computeVerticalSlices(800, 4500);
    assert.ok(tallSlices.length >= 3, `Expected >= 3 slices for 800x4500, got ${tallSlices.length}`);
    assert.equal(tallSlices[0].yStart, 0);
    assert.equal(tallSlices[tallSlices.length - 1].yEnd, 4500);

    for (let i = 0; i < tallSlices.length; i += 1) {
      const s = tallSlices[i];
      const h = s.yEnd - s.yStart;
      assert.ok(h >= 350, `Slice ${i} height ${h} should not be a tiny sliver`);
      if (i > 0) {
        assert.ok(s.yStart < tallSlices[i - 1].yEnd, `Slice ${i} must overlap previous slice`);
      }
    }
  });
});
