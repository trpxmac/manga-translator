import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLuminance,
  selectTextColors,
  samplePerimeter,
  classifyBackground,
  cleanRegionPixels,
} from '../../src/render/backgroundCleaner.js';
import { sampleBoxPerimeterAndInterior } from '../e2e/helpers/canvasVerifier.mjs';

function createBuffer(width, height, fillFn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = fillFn(x, y);
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  return data;
}

describe('M3 Background Cleaner — Pure Pixel-Buffer & Luminance', () => {
  it('computes exact BT.709 luminance on 0..255 scale and selects contrasting text colors', () => {
    assert.equal(computeLuminance(0, 0, 0), 0);
    assert.equal(computeLuminance(255, 255, 255), 255);
    assert.ok(Math.abs(computeLuminance(255, 0, 0) - 54.213) < 0.01);
    assert.ok(Math.abs(computeLuminance(0, 255, 0) - 182.376) < 0.01);
    assert.ok(Math.abs(computeLuminance(0, 0, 255) - 18.411) < 0.01);

    const onLight = selectTextColors([245, 245, 245], { isComplex: false });
    assert.equal(onLight.isDark, false);
    assert.equal(onLight.fillColor, '#111111');

    const onDarkComplex = selectTextColors([25, 35, 60], { isComplex: true });
    assert.equal(onDarkComplex.isDark, true);
    assert.equal(onDarkComplex.fillColor, '#ffffff');
    assert.equal(onDarkComplex.strokeColor, '#111111');
    assert.ok(onDarkComplex.shadowBlur > 0);
  });

  it('clamps perimeter sampling and cleaning safely at image corners and out-of-bounds boxes', () => {
    const w = 120;
    const h = 120;
    const src = createBuffer(w, h, (x, y) => [
      Math.round((x / w) * 200),
      Math.round((y / h) * 200),
      120,
    ]);
    const dst = new Uint8ClampedArray(src);

    // Top-left corner (0,0) and bottom-right out-of-bounds box
    const res1 = cleanRegionPixels(src, dst, w, h, { x: -5, y: -5, width: 45, height: 40 }, { backgroundType: 'complex' });
    const res2 = cleanRegionPixels(src, dst, w, h, { x: 85, y: 85, width: 50, height: 50 }, { backgroundType: 'complex' });

    assert.equal(res1.bounds.x0, 0);
    assert.equal(res1.bounds.y0, 0);
    assert.equal(res2.bounds.x1, w);
    assert.equal(res2.bounds.y1, h);
    assert.ok(Number.isFinite(res1.luminance));
    assert.ok(Number.isFinite(res2.luminance));
  });

  it('fills solid speech bubbles uniformly without leaking outer dark bubble border', () => {
    const w = 200;
    const h = 200;
    // White bubble [36..164, 36..164] surrounded by 4px black outline [32..168], gray exterior outside
    const src = createBuffer(w, h, (x, y) => {
      const inBubble = x >= 36 && x < 164 && y >= 36 && y < 164;
      const onOutline = x >= 32 && x < 168 && y >= 32 && y < 168 && !inBubble;
      if (onOutline) return [15, 15, 15];
      if (inBubble) {
        // Simulated dark foreign text inside [60..140, 70..130]
        if (x >= 60 && x < 140 && y >= 70 && y < 130) {
          return [20, 20, 20];
        }
        return [250, 248, 244];
      }
      return [180, 180, 180];
    });

    const dst = new Uint8ClampedArray(src);
    // Box [40..160, 40..160] is right inside the 4px black border
    const boxPx = { x: 38, y: 38, width: 124, height: 124 };
    const result = cleanRegionPixels(src, dst, w, h, boxPx, { backgroundType: 'solid' });

    assert.equal(result.mode, 'solid');
    assert.ok(result.fillRgb[0] > 240 && result.fillRgb[1] > 240 && result.fillRgb[2] > 240);

    // Check interior pixels are uniformly cleaned to ~[250, 248, 244]
    for (let y = 45; y < 155; y += 5) {
      for (let x = 45; x < 155; x += 5) {
        const idx = (y * w + x) * 4;
        assert.ok(dst[idx] >= 245, `Old foreign ink should be erased at (${x},${y})`);
      }
    }

    // Verify via canvasVerifier.mjs
    const normBox = [
      Math.round((boxPx.y / h) * 1000),
      Math.round((boxPx.x / w) * 1000),
      Math.round(((boxPx.y + boxPx.height) / h) * 1000),
      Math.round(((boxPx.x + boxPx.width) / w) * 1000),
    ];
    const check = sampleBoxPerimeterAndInterior(dst, w, h, normBox);
    assert.equal(check.interiorBgVariance < 5, true);
  });

  it('uses 4-edge Coons gradient interpolation + feathering on gradients (both explicit complex and auto-detected)', () => {
    const w = 300;
    const h = 300;
    const boxPx = { x: 60, y: 60, width: 180, height: 180 };

    const makeGradientWithForeignText = () =>
      createBuffer(w, h, (x, y) => {
        const t = y / (h - 1);
        const s = x / (w - 1);
        const r = Math.round(25 + t * 185);
        const g = Math.round(40 + s * 140);
        const b = Math.round(90 + t * 130);
        // Foreign black text inside the middle of the box
        if (x >= 90 && x < 210 && y >= 100 && y < 200) {
          return [10, 10, 10];
        }
        return [r, g, b];
      });

    for (const hint of ['complex', undefined]) {
      const src = makeGradientWithForeignText();
      const dst = new Uint8ClampedArray(src);

      const stats = samplePerimeter(src, w, h, boxPx);
      const cls = classifyBackground(stats, hint);
      assert.equal(cls.mode, 'complex');

      const res = cleanRegionPixels(src, dst, w, h, boxPx, { backgroundType: hint });
      assert.equal(res.mode, 'complex');

      const normBox = [
        Math.round((boxPx.y / h) * 1000),
        Math.round((boxPx.x / w) * 1000),
        Math.round(((boxPx.y + boxPx.height) / h) * 1000),
        Math.round(((boxPx.x + boxPx.width) / w) * 1000),
      ];
      const metrics = sampleBoxPerimeterAndInterior(dst, w, h, normBox);

      assert.equal(metrics.hasHardFlatRectangleArtifact, false, `Must not have flat rectangle artifact (hint=${hint})`);
      assert.equal(metrics.hasSmoothGradientClean, true, `Must pass smooth gradient clean (hint=${hint})`);
      assert.equal(metrics.textInk.inkPixelCount, 0, 'All old foreign ink must be erased');
      assert.ok(metrics.edgeContinuity.maxJump < 10, `Expected maxJump < 10, got ${metrics.edgeContinuity.maxJump}`);
    }
  });

  it('expands slightly clipped solid speech bubble bounds to erase protruding edge letters without crossing dark bubble borders', () => {
    const w = 280;
    const h = 180;
    // White bubble [20..260, 20..160] surrounded by 4px black border [16..264, 16..164]
    // Two dark horizontal text lines across [40..220]
    const src = createBuffer(w, h, (x, y) => {
      const inBubble = x >= 20 && x < 260 && y >= 20 && y < 160;
      const onOutline = x >= 16 && x < 264 && y >= 16 && y < 164 && !inBubble;
      if (onOutline) return [12, 12, 12];
      if (inBubble) {
        if (x >= 40 && x < 220 && ((y >= 62 && y < 76) || (y >= 92 && y < 106))) {
          return [18, 18, 18];
        }
        return [252, 252, 252];
      }
      return [140, 150, 165];
    });

    const dst = new Uint8ClampedArray(src);
    // Shifted Vision AI box leaves dark letters [40..70] protruding on the left
    const shiftedBox = { x: 70, y: 50, width: 165, height: 80 };
    const res = cleanRegionPixels(src, dst, w, h, shiftedBox, { backgroundType: 'solid' });

    assert.equal(res.mode, 'solid');
    assert.ok(res.bounds.x0 <= 40, `Expected x0 <= 40 to erase protruding ink, got ${res.bounds.x0}`);

    // Confirm protruding text pixels on both lines [40..70] are cleanly erased
    for (const y of [66, 72, 96, 102]) {
      for (let x = 42; x < 70; x += 4) {
        const idx = (y * w + x) * 4;
        assert.ok(dst[idx] >= 245, `Protruding ink at (${x},${y}) must be erased`);
      }
    }

    // Confirm outer black bubble border at x = 18 remains intact
    const borderIdx = (90 * w + 18) * 4;
    assert.ok(dst[borderIdx] < 30, `Outer dark bubble border at x=18 must remain intact, got ${dst[borderIdx]}`);
  });

  it('preserves curved bubble outlines and green forest corners when cleaning solid ovals', () => {
    const w = 240;
    const h = 220;
    const cx = 120;
    const cy = 110;
    const rx = 95;
    const ry = 80;

    const src = createBuffer(w, h, (x, y) => {
      const nd = Math.hypot((x - cx) / rx, (y - cy) / ry);
      if (nd <= 0.94) {
        if (x >= 75 && x < 165 && y >= 90 && y < 130) {
          return [18, 18, 18];
        }
        return [252, 252, 252];
      }
      if (nd <= 1.0) {
        return [14, 14, 14];
      }
      return [85, 130, 75];
    });

    const dst = new Uint8ClampedArray(src);
    // Box corners extend outside the curved ellipse over the black border and green forest
    const boxPx = { x: 50, y: 52, width: 140, height: 116 };
    const res = cleanRegionPixels(src, dst, w, h, boxPx, { backgroundType: 'solid' });

    assert.equal(res.mode, 'solid');
    assert.ok(res.bounds.bw > 0 && res.bounds.bh > 0);
    assert.ok(res.bounds.x0 >= boxPx.x && res.bounds.x1 <= boxPx.x + boxPx.width);

    // Interior dark text must be cleanly erased to white
    for (const [tx, ty] of [[90, 100], [120, 110], [150, 120]]) {
      const idx = (ty * w + tx) * 4;
      assert.ok(dst[idx] >= 245 && dst[idx + 1] >= 245 && dst[idx + 2] >= 245, `Text at (${tx},${ty}) must be erased`);
    }

    // Green forest corner at (50, 52) inside boxPx must remain intact green
    const cornerIdx = (52 * w + 50) * 4;
    assert.equal(dst[cornerIdx], 85);
    assert.equal(dst[cornerIdx + 1], 130);
    assert.equal(dst[cornerIdx + 2], 75);

    // Black outline pixels crossed inside boxPx must remain dark
    let outlineIdx = -1;
    for (let y = boxPx.y; y < boxPx.y + boxPx.height && outlineIdx === -1; y += 1) {
      for (let x = boxPx.x; x < boxPx.x + boxPx.width; x += 1) {
        const nd = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (nd > 0.95 && nd <= 0.99) {
          outlineIdx = (y * w + x) * 4;
          break;
        }
      }
    }
    assert.ok(outlineIdx >= 0, 'Expected at least one outline sample inside boxPx');
    assert.ok(dst[outlineIdx] < 30, `Curved black outline must remain intact, got R=${dst[outlineIdx]}`);
  });
});
