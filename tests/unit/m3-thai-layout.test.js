import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {
  segmentThaiWords,
  segmentThaiGraphemes,
  wrapThaiLines,
  fitThaiTextInBox,
} from '../../src/render/thaiTextLayout.js';
import { loadBundledThaiFonts, THAI_FONT_FAMILY } from '../../src/render/fontLoader.js';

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

describe('M3 Thai Text Layout & Bundled NotoSansThai Font Verification', () => {
  describe('Node Segmentation, Wrapping & Bounds Scaling', () => {
    it('keeps trailing punctuation and Thai repetition mark attached to preceding word', () => {
      const tokens = segmentThaiWords('ศิษย์พี่หยางไค! รีบหนีไปซะ! ดีๆ');
      assert.ok(tokens.some((t) => t.endsWith('!')), 'Exclamation should stay attached');
      assert.equal(tokens.includes('!'), false, 'Standalone ! must not exist');
      assert.equal(tokens.includes('ๆ'), false, 'Standalone ๆ must not exist');
    });

    it('wraps oversized unspaced Thai strings on grapheme boundaries without detaching combining marks', () => {
      const text = 'ผู้พี่น้ำก็อยู่ที่นี่ทั้งสิ้นไม่มีทางหนี';
      const lines = wrapThaiLines({
        text,
        maxWidth: 45,
        measureFn: (str) => segmentThaiGraphemes(str).length * 10,
      });

      assert.ok(lines.length >= 3, 'Should wrap into multiple lines');
      for (const line of lines) {
        assert.ok(line.length > 0);
        // Combining vowel or tone mark (\p{M}) must NEVER appear at start of any wrapped line
        assert.equal(
          /^\p{M}/u.test(line),
          false,
          `Line "${line}" illegally starts with a detached combining mark`,
        );
      }
    });

    it('scales monotonically across fontScale 0.85, 1.0, 1.2 while staying inside box bounds', () => {
      const measureTextFn = (str, fontStr) => {
        const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(fontStr);
        const fs = sizeMatch ? Number(sizeMatch[1]) : 16;
        const clusters = segmentThaiGraphemes(str).length;
        return {
          width: clusters * fs * 0.52,
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: clusters * fs * 0.52,
          actualBoundingBoxAscent: fs * 0.96,
          actualBoundingBoxDescent: fs * 0.32,
        };
      };

      const text = 'ข้าก็อยู่ที่นี่แล้ว ผู้อาวุโสพี่น้ำ';
      const rSmall = fitThaiTextInBox({ text, boxWidth: 260, boxHeight: 160, fontScale: 0.85, measureTextFn });
      const rMed = fitThaiTextInBox({ text, boxWidth: 260, boxHeight: 160, fontScale: 1.0, measureTextFn });
      const rLarge = fitThaiTextInBox({ text, boxWidth: 260, boxHeight: 160, fontScale: 1.2, measureTextFn });

      assert.equal(rSmall.fits, true);
      assert.equal(rMed.fits, true);
      assert.equal(rLarge.fits, true);
      assert.ok(rSmall.fontSize < rMed.fontSize, `Expected ${rSmall.fontSize} < ${rMed.fontSize}`);
      assert.ok(rMed.fontSize < rLarge.fontSize, `Expected ${rMed.fontSize} < ${rLarge.fontSize}`);
    });

    it('loadBundledThaiFonts deduplicates existing FontFaceSet rules and accepts both signatures', async () => {
      const added = [];
      const mockTarget = new Set();
      mockTarget.add = (face) => {
        Set.prototype.add.call(mockTarget, face);
        added.push(face);
      };
      mockTarget.ready = Promise.resolve();

      class MockFontFace {
        constructor(family, source, descriptors) {
          this.family = family;
          this.source = source;
          this.weight = descriptors.weight;
          this.style = descriptors.style;
          this.status = 'unloaded';
        }
        async load() {
          this.status = 'loaded';
          return this;
        }
      }

      const res1 = await loadBundledThaiFonts({
        getUrlFn: (p) => `chrome-extension://abc/${p}`,
        fontTarget: mockTarget,
        FontFaceClass: MockFontFace,
      });

      assert.equal(res1.family, THAI_FONT_FAMILY);
      assert.equal(res1.loaded, true);
      assert.equal(added.length, 2);
      assert.equal(res1.regular.weight, '400');
      assert.equal(res1.bold.weight, '700');

      // Second call on same fontTarget hits WeakMap cache with zero extra FontFace creation
      const res2 = await loadBundledThaiFonts({
        getUrlFn: (p) => `chrome-extension://abc/${p}`,
        fontTarget: mockTarget,
        FontFaceClass: MockFontFace,
      });
      assert.equal(res2, res1);
      assert.equal(added.length, 2);

      // Fresh FontFaceSet pre-populated with NotoSansThai 400 (simulating @font-face) deduplicates 400
      const targetWithExisting = new Set([res1.regular]);
      let addedCount = 0;
      targetWithExisting.add = (face) => {
        Set.prototype.add.call(targetWithExisting, face);
        addedCount += 1;
      };
      targetWithExisting.ready = Promise.resolve();
      const res3 = await loadBundledThaiFonts({
        getUrlFn: (p) => `chrome-extension://abc/${p}`,
        fontTarget: targetWithExisting,
        FontFaceClass: MockFontFace,
      });
      assert.equal(res3.regular, res1.regular);
      assert.equal(addedCount, 1, 'Only weight 700 should be added when 400 already exists');
    });
  });

  describe('Headless Chromium (chromium-1243) NotoSansThai Ink Bounds & Non-Clipping', () => {
    let context;
    let userDataDir;

    after(async () => {
      if (context) await context.close();
      if (userDataDir) await removeDirWithRetry(userDataDir);
    });

    it('renders ก็, ที่, ผู้, พี่, ข้า, น้ำ, ทั้งสิ้น inside target boxes with zero ink clipping across 400 and 700 weights', async () => {
      const exePath = chromium.executablePath();
      assert.ok(exePath.includes('chromium-1243'));

      userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manga-translator-m3-layout-'));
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

      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'load' });

      const result = await page.evaluate(async () => {
        const { loadBundledThaiFonts } = await import('/src/render/fontLoader.js');
        const { fitThaiTextInBox } = await import('/src/render/thaiTextLayout.js');

        const fontRes = await loadBundledThaiFonts((p) => chrome.runtime.getURL(p));
        const regChecked = document.fonts.check('400 16px NotoSansThai');
        const boldChecked = document.fonts.check('700 16px NotoSansThai');

        const cases = [
          { text: 'ก็ ที่ ผู้ พี่ ข้า น้ำ ทั้งสิ้น', w: 180, h: 90, bold: false },
          { text: 'ข้าก็อยู่ที่นี่แล้ว ผู้อาวุโสพี่น้ำทั้งสิ้น', w: 140, h: 110, bold: true },
          { text: 'ที่ผู้พี่น้ำก็ข้า', w: 96, h: 64, bold: false },
        ];

        const inspections = [];
        for (const c of cases) {
          const pad = 30;
          const canvas = document.createElement('canvas');
          canvas.width = c.w + pad * 2;
          canvas.height = c.h + pad * 2;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const layout = fitThaiTextInBox({
            text: c.text,
            boxWidth: c.w,
            boxHeight: c.h,
            fontScale: 1.0,
            bold: c.bold,
            isComplex: true,
            measureTextFn: (str, fontStr) => {
              ctx.save();
              ctx.font = fontStr;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'alphabetic';
              const m = ctx.measureText(str);
              ctx.restore();
              return m;
            },
          });

          const availH = c.h - layout.padding.y * 2;
          const inkTop = pad + layout.padding.y + Math.max(0, (availH - layout.totalHeight) / 2);
          const firstBaseline = inkTop + layout.ascentTop;
          const centerX = pad + c.w / 2;

          ctx.save();
          ctx.font = layout.fontString;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'alphabetic';
          ctx.lineJoin = 'round';
          ctx.lineWidth = Math.max(2, Math.min(6, Math.round(layout.fontSize * 0.16)));
          ctx.strokeStyle = '#dddddd';
          ctx.fillStyle = '#111111';
          layout.lines.forEach((line, i) => {
            const y = firstBaseline + i * layout.lineHeight;
            ctx.strokeText(line, centerX, y);
            ctx.fillText(line, centerX, y);
          });
          ctx.restore();

          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let insideInk = 0;
          let outsideInk = 0;
          let borderInk = 0;

          for (let py = 0; py < canvas.height; py += 1) {
            for (let px = 0; px < canvas.width; px += 1) {
              const idx = (py * canvas.width + px) * 4;
              const isInk = data[idx] < 250 || data[idx + 1] < 250 || data[idx + 2] < 250;
              if (!isInk) continue;

              const inBox = px >= pad && px < pad + c.w && py >= pad && py < pad + c.h;
              if (!inBox) {
                outsideInk += 1;
              } else {
                insideInk += 1;
                if (px === pad || px === pad + c.w - 1 || py === pad || py === pad + c.h - 1) {
                  borderInk += 1;
                }
              }
            }
          }

          inspections.push({
            text: c.text,
            fits: layout.fits,
            fontSize: layout.fontSize,
            lines: layout.lines,
            insideInk,
            outsideInk,
            borderInk,
          });
        }

        return {
          loadedFamily: fontRes.family,
          regChecked,
          boldChecked,
          inspections,
        };
      });

      assert.equal(result.loadedFamily, 'NotoSansThai');
      assert.equal(result.regChecked, true);
      assert.equal(result.boldChecked, true);

      for (const insp of result.inspections) {
        assert.equal(insp.fits, true, `Expected fits=true for "${insp.text}"`);
        assert.ok(insp.insideInk > 20, `Expected visible Thai ink for "${insp.text}"`);
        assert.equal(insp.outsideInk, 0, `Ink escaped outside box for "${insp.text}"`);
        assert.equal(insp.borderInk, 0, `Ink touched 1px box border for "${insp.text}"`);
      }
    });
  });
});
