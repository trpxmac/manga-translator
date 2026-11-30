import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSpeechBubbles,
  snapRegionsToDetectedBubbles,
} from '../../src/render/bubbleDetector.js';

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

describe('M3 Speech-Bubble Detector & SoM Snapper', () => {
  it('detects enclosed white speech bubbles with interior text while ignoring white gutters and colored art', () => {
    const w = 320;
    const h = 400;

    // Top gutter [0..320, 0..35] is full-width pure white (must be ignored)
    // Colored artwork background [85, 65, 110]
    // Bubble 1: [40..170, 50..140] with 3px black border + dark text lines inside
    // Bubble 2: [140..285, 220..320] with 3px black border + dark text lines inside
    const rgba = createBuffer(w, h, (x, y) => {
      if (y < 35) return [255, 255, 255];

      const inB1 = x >= 43 && x < 167 && y >= 53 && y < 137;
      const borderB1 = x >= 40 && x < 170 && y >= 50 && y < 140 && !inB1;
      if (borderB1) return [15, 15, 15];
      if (inB1) {
        if (x >= 60 && x < 150 && ((y >= 72 && y < 82) || (y >= 96 && y < 106))) {
          return [20, 20, 20];
        }
        return [253, 253, 253];
      }

      const inB2 = x >= 143 && x < 282 && y >= 223 && y < 317;
      const borderB2 = x >= 140 && x < 285 && y >= 220 && y < 320 && !inB2;
      if (borderB2) return [15, 15, 15];
      if (inB2) {
        if (x >= 160 && x < 265 && ((y >= 245 && y < 255) || (y >= 268 && y < 278))) {
          return [20, 20, 20];
        }
        return [252, 252, 252];
      }

      return [85, 65, 110];
    });

    const bubbles = detectSpeechBubbles(rgba, w, h);
    assert.equal(bubbles.length, 2, `Expected 2 bubbles, got ${JSON.stringify(bubbles)}`);
    assert.equal(bubbles[0].id, 1);
    assert.equal(bubbles[1].id, 2);

    // Bubble 1 box should sit strictly inside [50..140, 40..170] normalized -> y ~[125..350], x ~[125..531]
    assert.ok(bubbles[0].box[0] >= 125 && bubbles[0].box[0] <= 200);
    assert.ok(bubbles[0].box[1] >= 125 && bubbles[0].box[1] <= 210);
    assert.ok(bubbles[0].box[2] >= 250 && bubbles[0].box[2] <= 350);
    assert.ok(bubbles[0].box[3] >= 440 && bubbles[0].box[3] <= 531);

    // Bubble 2 box should sit strictly inside [220..320, 140..285] normalized -> y ~[550..800], x ~[437..890]
    assert.ok(bubbles[1].box[0] >= 550 && bubbles[1].box[0] <= 630);
    assert.ok(bubbles[1].box[1] >= 437 && bubbles[1].box[1] <= 520);
    assert.ok(bubbles[1].box[2] >= 680 && bubbles[1].box[2] <= 800);
    assert.ok(bubbles[1].box[3] >= 800 && bubbles[1].box[3] <= 890);
  });

  it('snaps both explicit bubbleId matches and wildly drifted predictions via reading-order pairing', () => {
    const detected = [
      { id: 1, box: [80, 250, 380, 750] },
    ];

    // Case 1: Explicit bubbleId match overrides drifted box
    const snappedExplicit = snapRegionsToDetectedBubbles(
      [
        {
          bubbleId: 1,
          box: [810, 240, 990, 760],
          type: 'dialogue',
          sourceText: 'WE WILL NEVER MAKE IT',
          thaiText: 'พวกเราไปไม่ทันแน่',
          backgroundType: 'complex',
        },
      ],
      detected,
    );
    assert.deepEqual(snappedExplicit[0].box, [80, 250, 380, 750]);
    assert.equal(snappedExplicit[0].backgroundType, 'solid');

    // Case 2: Omitted bubbleId + wildly drifted box still snaps cleanly via 1:1 cardinality pairing
    const snappedFallback = snapRegionsToDetectedBubbles(
      [
        {
          box: [820, 240, 990, 760],
          type: 'dialogue',
          sourceText: 'WE WILL NEVER MAKE IT',
          thaiText: 'พวกเราไปไม่ทันแน่',
          backgroundType: 'solid',
        },
      ],
      detected,
    );
    assert.deepEqual(snappedFallback[0].box, [80, 250, 380, 750]);
    assert.equal(snappedFallback[0].backgroundType, 'solid');
  });

  it('splits a connected figure-8 double speech bubble at 800x600 without leaking across thin outlines into margins or forest', () => {
    const w = 800;
    const h = 600;
    const cx1 = 290;
    const cy1 = 200;
    const r1 = 120;
    const cx2 = 440;
    const cy2 = 340;
    const r2 = 120;

    const rgba = createBuffer(w, h, (x, y) => {
      const d1 = Math.hypot(x - cx1, y - cy1);
      const d2 = Math.hypot(x - cx2, y - cy2);
      const inInterior = d1 < r1 - 2 || d2 < r2 - 2;
      const inOuter = d1 <= r1 || d2 <= r2;

      if (inInterior) {
        const inText1 = x >= 225 && x < 345 && ((y >= 160 && y < 176) || (y >= 195 && y < 211));
        const inText2 = x >= 375 && x < 505 && ((y >= 315 && y < 331) || (y >= 350 && y < 366));
        if (inText1 || inText2) {
          return [18, 18, 18];
        }
        return [254, 254, 254];
      }

      if (inOuter) {
        return [14, 14, 14];
      }

      // White panel gutter above y=100, green forest below
      return y < 100 ? [255, 255, 255] : [80, 120, 70];
    });

    const bubbles = detectSpeechBubbles(rgba, w, h);
    assert.equal(bubbles.length, 2, `Expected 2 split bubbles, got ${JSON.stringify(bubbles)}`);

    // Upper-left lobe box
    assert.ok(bubbles[0].box[0] >= 160 && bubbles[0].box[2] <= 480, `Upper lobe Y out of bounds: ${bubbles[0].box}`);
    assert.ok(bubbles[0].box[1] >= 200 && bubbles[0].box[3] <= 520, `Upper lobe X out of bounds: ${bubbles[0].box}`);

    // Lower-right lobe box
    assert.ok(bubbles[1].box[0] >= 460 && bubbles[1].box[2] <= 750, `Lower lobe Y out of bounds: ${bubbles[1].box}`);
    assert.ok(bubbles[1].box[1] >= 400 && bubbles[1].box[3] <= 700, `Lower lobe X out of bounds: ${bubbles[1].box}`);
  });
});
