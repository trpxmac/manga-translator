/**
 * Pure pixel-buffer & Canvas 2D background cleaning for manga/manhwa regions.
 *
 * Distinguishes uniform solid speech bubbles (robust median fill) from
 * floating text over gradients, mist, or artwork (clamped 4-edge Coons patch
 * interpolation + smoothstep feathered edge blend) and selects high-contrast
 * Thai text/outline/shadow colors using BT.709 luminance (0..255).
 */

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

function clamp255(val) {
  return Math.round(clamp(val, 0, 255));
}

function rgbDist(a, b) {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Computes BT.709 perceived luminance on `[0, 255]` scale.
 *
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {number}
 */
export function computeLuminance(r, g, b) {
  const cr = clamp(Number(r) || 0, 0, 255);
  const cg = clamp(Number(g) || 0, 0, 255);
  const cb = clamp(Number(b) || 0, 0, 255);
  if (cr === cg && cg === cb) return cr;
  return 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
}

/**
 * Selects high-contrast Thai text, outline, and shadow colors for a cleaned background.
 *
 * @param {number | [number, number, number]} bgRgbOrLum
 * @param {{ isComplex?: boolean, backgroundType?: string }} [options]
 */
export function selectTextColors(bgRgbOrLum, options = {}) {
  const isComplex =
    typeof options?.isComplex === 'boolean'
      ? options.isComplex
      : options?.backgroundType === 'complex';

  const luminance = Array.isArray(bgRgbOrLum)
    ? computeLuminance(bgRgbOrLum[0], bgRgbOrLum[1], bgRgbOrLum[2])
    : clamp(Number(bgRgbOrLum) || 0, 0, 255);

  const isDark = luminance < 140;

  if (isDark) {
    const fillColor = '#ffffff';
    const strokeColor = '#111111';
    const shadowColor = isComplex ? 'rgba(0, 0, 0, 0.85)' : 'rgba(0, 0, 0, 0.45)';
    return {
      fillColor,
      textColor: fillColor,
      strokeColor,
      outlineColor: strokeColor,
      shadowColor,
      shadowBlur: isComplex ? 4 : 0,
      shadowOffsetY: isComplex ? 1 : 0,
      isDark: true,
      luminance,
    };
  }

  const fillColor = '#111111';
  const strokeColor = '#ffffff';
  const shadowColor = isComplex ? 'rgba(255, 255, 255, 0.8)' : 'transparent';
  return {
    fillColor,
    textColor: fillColor,
    strokeColor,
    outlineColor: strokeColor,
    shadowColor,
    shadowBlur: isComplex ? 3 : 0,
    shadowOffsetY: 0,
    isDark: false,
    luminance,
  };
}

export const selectContrastColors = selectTextColors;

function medianRgb(pixels) {
  if (!pixels || pixels.length === 0) return [255, 255, 255];
  const n = pixels.length;
  const rs = new Array(n);
  const gs = new Array(n);
  const bs = new Array(n);
  for (let i = 0; i < n; i += 1) {
    rs[i] = pixels[i][0];
    gs[i] = pixels[i][1];
    bs[i] = pixels[i][2];
  }
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  return [rs[mid], gs[mid], bs[mid]];
}

function robustFillRgb(pixels) {
  if (!pixels || pixels.length === 0) return [255, 255, 255];
  const med = medianRgb(pixels);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  for (let i = 0; i < pixels.length; i += 1) {
    if (rgbDist(pixels[i], med) <= 14) {
      sumR += pixels[i][0];
      sumG += pixels[i][1];
      sumB += pixels[i][2];
      count += 1;
    }
  }
  if (count === 0) return med;
  return [Math.round(sumR / count), Math.round(sumG / count), Math.round(sumB / count)];
}

function trimmedStdDev(pixels) {
  if (!pixels || pixels.length <= 1) return 0;
  const med = medianRgb(pixels);
  const withDist = new Array(pixels.length);
  for (let i = 0; i < pixels.length; i += 1) {
    withDist[i] = { px: pixels[i], d: rgbDist(pixels[i], med) };
  }
  withDist.sort((a, b) => a.d - b.d);
  const keepCount = Math.max(1, Math.floor(withDist.length * 0.9));

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < keepCount; i += 1) {
    sumR += withDist[i].px[0];
    sumG += withDist[i].px[1];
    sumB += withDist[i].px[2];
  }
  const meanR = sumR / keepCount;
  const meanG = sumG / keepCount;
  const meanB = sumB / keepCount;

  let varSum = 0;
  for (let i = 0; i < keepCount; i += 1) {
    const dr = withDist[i].px[0] - meanR;
    const dg = withDist[i].px[1] - meanG;
    const db = withDist[i].px[2] - meanB;
    varSum += (dr * dr + dg * dg + db * db) / 3;
  }
  return Math.sqrt(varSum / keepCount);
}

function smoothProfile1D(profile, radius = 3) {
  const n = profile.length;
  if (n <= 2) return profile;
  const smoothed = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const a = Math.max(0, i - radius);
    const b = Math.min(n - 1, i + radius);
    const slice = profile.slice(a, b + 1);
    smoothed[i] = medianRgb(slice);
  }
  return smoothed;
}

function clampBoxToImage(boxPx, width, height) {
  const rawX = Number(boxPx?.x) || 0;
  const rawY = Number(boxPx?.y) || 0;
  const rawW = Number(boxPx?.width) || 0;
  const rawH = Number(boxPx?.height) || 0;

  const x0 = clamp(Math.round(rawX), 0, Math.max(0, width - 1));
  const y0 = clamp(Math.round(rawY), 0, Math.max(0, height - 1));
  const x1 = clamp(Math.round(rawX + rawW), x0, width);
  const y1 = clamp(Math.round(rawY + rawH), y0, height);

  return {
    x0,
    y0,
    x1,
    y1,
    bw: x1 - x0,
    bh: y1 - y0,
  };
}

/**
 * Samples clamped 4-edge outer ring profiles and inner perimeter fallback
 * around `boxPx` inside an RGBA pixel buffer.
 *
 * @param {Uint8ClampedArray | Uint8Array} pixelData
 * @param {number} width
 * @param {number} height
 * @param {{ x: number, y: number, width: number, height: number }} boxPx
 * @param {{ ringDepth?: number, smoothRadius?: number }} [options]
 */
export function samplePerimeter(pixelData, width, height, boxPx, options = {}) {
  const ringDepth = Math.max(1, options.ringDepth ?? 3);
  const smoothRadius = Math.max(0, options.smoothRadius ?? 3);
  const { x0, y0, x1, y1, bw, bh } = clampBoxToImage(boxPx, width, height);

  if (bw <= 0 || bh <= 0 || width <= 0 || height <= 0) {
    return {
      bounds: { x0, y0, x1, y1, bw: 0, bh: 0 },
      outerPixels: [],
      innerPixels: [],
      topEdge: [],
      bottomEdge: [],
      leftEdge: [],
      rightEdge: [],
      outerStdDev: 0,
      innerStdDev: 0,
      outerEdgeDelta: 0,
      innerEdgeDelta: 0,
      outerMed: [255, 255, 255],
      innerMed: [255, 255, 255],
      corners: {
        c00: [255, 255, 255],
        c10: [255, 255, 255],
        c01: [255, 255, 255],
        c11: [255, 255, 255],
      },
    };
  }

  const rgbAt = (px, py) => {
    const cx = clamp(px, 0, width - 1);
    const cy = clamp(py, 0, height - 1);
    const idx = (cy * width + cx) * 4;
    return [pixelData[idx], pixelData[idx + 1], pixelData[idx + 2]];
  };

  const outerPixels = [];
  const rawTop = new Array(bw);
  const rawBottom = new Array(bw);
  const rawLeft = new Array(bh);
  const rawRight = new Array(bh);

  for (let dx = 0; dx < bw; dx += 1) {
    const px = x0 + dx;
    const topStrip = [];
    for (let k = 1; k <= ringDepth; k += 1) {
      const py = y0 > 0 ? clamp(y0 - k, 0, height - 1) : clamp(y0 + k - 1, y0, y1 - 1);
      const rgb = rgbAt(px, py);
      topStrip.push(rgb);
      if (y0 > 0) outerPixels.push(rgb);
    }
    rawTop[dx] = medianRgb(topStrip);

    const bottomStrip = [];
    for (let k = 0; k < ringDepth; k += 1) {
      const py = y1 < height ? clamp(y1 + k, 0, height - 1) : clamp(y1 - 1 - k, y0, y1 - 1);
      const rgb = rgbAt(px, py);
      bottomStrip.push(rgb);
      if (y1 < height) outerPixels.push(rgb);
    }
    rawBottom[dx] = medianRgb(bottomStrip);
  }

  for (let dy = 0; dy < bh; dy += 1) {
    const py = y0 + dy;
    const leftStrip = [];
    for (let k = 1; k <= ringDepth; k += 1) {
      const px = x0 > 0 ? clamp(x0 - k, 0, width - 1) : clamp(x0 + k - 1, x0, x1 - 1);
      const rgb = rgbAt(px, py);
      leftStrip.push(rgb);
      if (x0 > 0) outerPixels.push(rgb);
    }
    rawLeft[dy] = medianRgb(leftStrip);

    const rightStrip = [];
    for (let k = 0; k < ringDepth; k += 1) {
      const px = x1 < width ? clamp(x1 + k, 0, width - 1) : clamp(x1 - 1 - k, x0, x1 - 1);
      const rgb = rgbAt(px, py);
      rightStrip.push(rgb);
      if (x1 < width) outerPixels.push(rgb);
    }
    rawRight[dy] = medianRgb(rightStrip);
  }

  const topEdge = smoothProfile1D(rawTop, smoothRadius);
  const bottomEdge = smoothProfile1D(rawBottom, smoothRadius);
  const leftEdge = smoothProfile1D(rawLeft, smoothRadius);
  const rightEdge = smoothProfile1D(rawRight, smoothRadius);

  // Inner 2px perimeter ring (used when outer ring hits a solid bubble's dark border)
  const innerDepth = Math.min(2, Math.max(1, Math.floor(Math.min(bw, bh) / 4)));
  const innerTop = [];
  const innerBottom = [];
  const innerLeft = [];
  const innerRight = [];

  for (let dx = 0; dx < bw; dx += 1) {
    const px = x0 + dx;
    for (let k = 0; k < innerDepth; k += 1) {
      innerTop.push(rgbAt(px, clamp(y0 + k, y0, y1 - 1)));
      innerBottom.push(rgbAt(px, clamp(y1 - 1 - k, y0, y1 - 1)));
    }
  }
  for (let dy = 0; dy < bh; dy += 1) {
    const py = y0 + dy;
    for (let k = 0; k < innerDepth; k += 1) {
      innerLeft.push(rgbAt(clamp(x0 + k, x0, x1 - 1), py));
      innerRight.push(rgbAt(clamp(x1 - 1 - k, x0, x1 - 1), py));
    }
  }
  const innerPixels = [...innerTop, ...innerBottom, ...innerLeft, ...innerRight];

  const effectiveOuter = outerPixels.length > 0 ? outerPixels : innerPixels;
  const outerStdDev = trimmedStdDev(effectiveOuter);
  const innerStdDev = trimmedStdDev(innerPixels);

  const outerTopMed = medianRgb(topEdge);
  const outerBottomMed = medianRgb(bottomEdge);
  const outerLeftMed = medianRgb(leftEdge);
  const outerRightMed = medianRgb(rightEdge);
  const outerEdgeDelta = Math.max(
    rgbDist(outerTopMed, outerBottomMed),
    rgbDist(outerLeftMed, outerRightMed),
  );

  const innerEdgeDelta = Math.max(
    rgbDist(medianRgb(innerTop), medianRgb(innerBottom)),
    rgbDist(medianRgb(innerLeft), medianRgb(innerRight)),
  );

  const outerMed = robustFillRgb(effectiveOuter);
  const innerMed = robustFillRgb(innerPixels);

  const avg2 = (a, b) => [
    (a[0] + b[0]) * 0.5,
    (a[1] + b[1]) * 0.5,
    (a[2] + b[2]) * 0.5,
  ];

  const corners = {
    c00: avg2(topEdge[0], leftEdge[0]),
    c10: avg2(topEdge[bw - 1], rightEdge[0]),
    c01: avg2(bottomEdge[0], leftEdge[bh - 1]),
    c11: avg2(bottomEdge[bw - 1], rightEdge[bh - 1]),
  };

  return {
    bounds: { x0, y0, x1, y1, bw, bh },
    outerPixels: effectiveOuter,
    innerPixels,
    topEdge,
    bottomEdge,
    leftEdge,
    rightEdge,
    outerTopMed,
    outerBottomMed,
    outerLeftMed,
    outerRightMed,
    outerStdDev,
    innerStdDev,
    outerEdgeDelta,
    innerEdgeDelta,
    outerMed,
    innerMed,
    corners,
  };
}

/**
 * Classifies a region background as `'solid'` or `'complex'`.
 *
 * @param {ReturnType<typeof samplePerimeter>} stats
 * @param {'solid' | 'complex' | undefined} [backgroundTypeHint]
 * @param {{ stdDevThreshold?: number, edgeDeltaThreshold?: number }} [options]
 */
export function classifyBackground(stats, backgroundTypeHint, options = {}) {
  const stdDevThreshold = options.stdDevThreshold ?? 16;
  const edgeDeltaThreshold = options.edgeDeltaThreshold ?? 20;

  if (backgroundTypeHint === 'complex') {
    return {
      mode: 'complex',
      fillRgb: stats.outerMed,
      useInnerSolid: false,
    };
  }

  const outerIsUniform =
    stats.outerStdDev <= stdDevThreshold && stats.outerEdgeDelta <= edgeDeltaThreshold;
  const innerIsUniform =
    stats.innerStdDev <= stdDevThreshold && stats.innerEdgeDelta <= edgeDeltaThreshold;

  if (outerIsUniform) {
    // Prefer inner perimeter fill if bubble outline is tight and interior perimeter matches solid bubble
    const useInner =
      backgroundTypeHint === 'solid' &&
      innerIsUniform &&
      rgbDist(stats.outerMed, stats.innerMed) <= 12;
    return {
      mode: 'solid',
      fillRgb: useInner ? stats.innerMed : stats.outerMed,
      useInnerSolid: useInner,
    };
  }

  // Tight solid speech bubble whose outer ring touched a dark bubble border
  if (backgroundTypeHint === 'solid' && innerIsUniform) {
    return {
      mode: 'solid',
      fillRgb: stats.innerMed,
      useInnerSolid: true,
    };
  }

  // Solid speech bubble whose shifted box clips text strokes on one edge
  if (backgroundTypeHint === 'solid' && Array.isArray(stats.outerPixels) && stats.outerPixels.length > 0) {
    let inliers = 0;
    for (let i = 0; i < stats.outerPixels.length; i += 1) {
      if (rgbDist(stats.outerPixels[i], stats.outerMed) <= 18) {
        inliers += 1;
      }
    }
    if (inliers / stats.outerPixels.length >= 0.65) {
      return {
        mode: 'solid',
        fillRgb: stats.outerMed,
        useInnerSolid: false,
      };
    }
  }

  return {
    mode: 'complex',
    fillRgb: stats.outerMed,
    useInnerSolid: false,
  };
}

function evaluateCoonsAt(stats, u, v) {
  const { bw, bh } = stats.bounds;
  const ix = clamp(Math.round(u * Math.max(0, bw - 1)), 0, Math.max(0, bw - 1));
  const iy = clamp(Math.round(v * Math.max(0, bh - 1)), 0, Math.max(0, bh - 1));

  // Linearly interpolate 1D edge profiles for sub-pixel smoothness
  const fx = u * Math.max(0, bw - 1);
  const fy = v * Math.max(0, bh - 1);
  const ix0 = Math.floor(fx);
  const ix1 = Math.min(bw - 1, ix0 + 1);
  const tx = fx - ix0;

  const iy0 = Math.floor(fy);
  const iy1 = Math.min(bh - 1, iy0 + 1);
  const ty = fy - iy0;

  const T0 = stats.topEdge[ix0] ?? stats.topEdge[ix];
  const T1 = stats.topEdge[ix1] ?? T0;
  const B0 = stats.bottomEdge[ix0] ?? stats.bottomEdge[ix];
  const B1 = stats.bottomEdge[ix1] ?? B0;
  const L0 = stats.leftEdge[iy0] ?? stats.leftEdge[iy];
  const L1 = stats.leftEdge[iy1] ?? L0;
  const R0 = stats.rightEdge[iy0] ?? stats.rightEdge[iy];
  const R1 = stats.rightEdge[iy1] ?? R0;

  const { c00, c10, c01, c11 } = stats.corners;
  const out = [0, 0, 0];

  for (let c = 0; c < 3; c += 1) {
    const Tc = T0[c] * (1 - tx) + T1[c] * tx;
    const Bc = B0[c] * (1 - tx) + B1[c] * tx;
    const Lc = L0[c] * (1 - ty) + L1[c] * ty;
    const Rc = R0[c] * (1 - ty) + R1[c] * ty;

    const bilinear =
      (1 - u) * (1 - v) * c00[c] +
      u * (1 - v) * c10[c] +
      (1 - u) * v * c01[c] +
      u * v * c11[c];

    const raw = (1 - u) * Lc + u * Rc + (1 - v) * Tc + v * Bc - bilinear;
    const minBound = Math.min(Tc, Bc, Lc, Rc);
    const maxBound = Math.max(Tc, Bc, Lc, Rc);
    out[c] = clamp255(clamp(raw, minBound, maxBound));
  }

  return out;
}

function expandSolidBoundsForClippedInk(sourceData, width, height, bounds, fillRgb) {
  const { x0: initX0, y0: initY0, x1: initX1, y1: initY1, bw, bh } = bounds;
  if (bw <= 0 || bh <= 0) {
    return bounds;
  }

  const fillSat = Math.max(fillRgb[0], fillRgb[1], fillRgb[2]) - Math.min(fillRgb[0], fillRgb[1], fillRgb[2]);
  const fillIsAchromatic = fillSat <= 25;

  const analyzeStrip = (isVertical, coord, start, end) => {
    if (start >= end) {
      return { fillMatchRatio: 0, inkRatio: 0, saturatedRatio: 0, endsMatchFill: false };
    }
    let fillCount = 0;
    let inkCount = 0;
    let saturatedCount = 0;
    let firstEndMatches = false;
    let lastEndMatches = false;
    const total = end - start;
    for (let p = start; p < end; p += 1) {
      const px = isVertical ? coord : p;
      const py = isVertical ? p : coord;
      const idx = (py * width + px) * 4;
      const r = sourceData[idx];
      const g = sourceData[idx + 1];
      const b = sourceData[idx + 2];
      const dist = rgbDist([r, g, b], fillRgb);
      if (dist <= 28) {
        fillCount += 1;
        if (p - start < 2) firstEndMatches = true;
        if (end - 1 - p < 2) lastEndMatches = true;
      }
      if (dist > 45) inkCount += 1;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 40) saturatedCount += 1;
    }
    return {
      fillMatchRatio: fillCount / total,
      inkRatio: inkCount / total,
      saturatedRatio: saturatedCount / total,
      endsMatchFill: firstEndMatches || lastEndMatches,
    };
  };

  const expandEdge = ({ start, step, limit, maxExpand, isVertical, spanStart, spanEnd }) => {
    let cur = start;
    const canStep = (c) => (step < 0 ? c > limit : c < limit);
    const probeCoord = (c) => (step < 0 ? c - 1 : c);
    const isExpandableInkStrip = (st) => {
      if (!(st.inkRatio > 0 && st.inkRatio <= 0.65 && st.fillMatchRatio >= 0.35)) {
        return false;
      }
      if (fillIsAchromatic && st.saturatedRatio >= 0.08) {
        return false;
      }
      if (!st.endsMatchFill) {
        return false;
      }
      return true;
    };

    if (!canStep(cur)) return cur;
    const first = analyzeStrip(isVertical, probeCoord(cur), spanStart, spanEnd);
    if (!isExpandableInkStrip(first)) {
      return cur;
    }

    for (let s = 0; s < maxExpand && canStep(cur); s += 1) {
      const st = analyzeStrip(isVertical, probeCoord(cur), spanStart, spanEnd);
      if (!isExpandableInkStrip(st)) {
        break;
      }
      cur += step;
    }

    for (let m = 0; m < 2 && canStep(cur); m += 1) {
      const st = analyzeStrip(isVertical, probeCoord(cur), spanStart, spanEnd);
      if (st.inkRatio === 0 && st.fillMatchRatio >= 0.9) {
        cur += step;
      } else {
        break;
      }
    }

    return cur;
  };

  const maxExpandX = Math.min(Math.round(bw * 0.28), 72);
  const maxExpandY = Math.min(Math.round(bh * 0.22), 48);

  const x0 = expandEdge({
    start: initX0,
    step: -1,
    limit: 0,
    maxExpand: maxExpandX,
    isVertical: true,
    spanStart: initY0,
    spanEnd: initY1,
  });
  const x1 = expandEdge({
    start: initX1,
    step: 1,
    limit: width,
    maxExpand: maxExpandX,
    isVertical: true,
    spanStart: initY0,
    spanEnd: initY1,
  });
  const y0 = expandEdge({
    start: initY0,
    step: -1,
    limit: 0,
    maxExpand: maxExpandY,
    isVertical: false,
    spanStart: x0,
    spanEnd: x1,
  });
  const y1 = expandEdge({
    start: initY1,
    step: 1,
    limit: height,
    maxExpand: maxExpandY,
    isVertical: false,
    spanStart: x0,
    spanEnd: x1,
  });

  return { x0, y0, x1, y1, bw: x1 - x0, bh: y1 - y0 };
}

function cleanSolidRegionPreservingOutline(sourceData, targetData, width, height, cleanBounds, fillRgb) {
  const { x0, y0, x1, y1, bw, bh } = cleanBounds;
  if (bw <= 0 || bh <= 0) {
    return cleanBounds;
  }

  const total = bw * bh;
  const [fr, fg, fb] = fillRgb;
  const fillSat = Math.max(fr, fg, fb) - Math.min(fr, fg, fb);
  const fillIsAchromatic = fillSat <= 25;

  const fillFullRectangle = () => {
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const idx = (py * width + px) * 4;
        targetData[idx] = fr;
        targetData[idx + 1] = fg;
        targetData[idx + 2] = fb;
        targetData[idx + 3] = 255;
      }
    }
    return cleanBounds;
  };

  const isFill = new Uint8Array(total);
  for (let ly = 0; ly < bh; ly += 1) {
    const py = y0 + ly;
    const rowOff = ly * bw;
    for (let lx = 0; lx < bw; lx += 1) {
      const px = x0 + lx;
      const idx = (py * width + px) * 4;
      if (rgbDist([sourceData[idx], sourceData[idx + 1], sourceData[idx + 2]], fillRgb) <= 34) {
        isFill[rowOff + lx] = 1;
      }
    }
  }

  const fillLabel = new Int32Array(total);
  const queue = new Int32Array(total);
  let curLabel = 0;
  let bestLabel = 0;
  let bestCount = 0;

  for (let start = 0; start < total; start += 1) {
    if (!isFill[start] || fillLabel[start] !== 0) continue;
    curLabel += 1;
    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = start;
    fillLabel[start] = curLabel;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const lx = cur % bw;
      const ly = (cur - lx) / bw;

      if (lx > 0) {
        const left = cur - 1;
        if (isFill[left] && fillLabel[left] === 0) {
          fillLabel[left] = curLabel;
          queue[qTail++] = left;
        }
      }
      if (lx + 1 < bw) {
        const right = cur + 1;
        if (isFill[right] && fillLabel[right] === 0) {
          fillLabel[right] = curLabel;
          queue[qTail++] = right;
        }
      }
      if (ly > 0) {
        const up = cur - bw;
        if (isFill[up] && fillLabel[up] === 0) {
          fillLabel[up] = curLabel;
          queue[qTail++] = up;
        }
      }
      if (ly + 1 < bh) {
        const down = cur + bw;
        if (isFill[down] && fillLabel[down] === 0) {
          fillLabel[down] = curLabel;
          queue[qTail++] = down;
        }
      }
    }

    if (qTail > bestCount) {
      bestCount = qTail;
      bestLabel = curLabel;
    }
  }

  if (bestCount < total * 0.25) {
    return fillFullRectangle();
  }

  const visitedOther = new Uint8Array(total);
  const protectedMask = new Uint8Array(total);
  let protectedCount = 0;

  for (let start = 0; start < total; start += 1) {
    const slx = start % bw;
    const sly = (start - slx) / bw;
    if (slx !== 0 && slx !== bw - 1 && sly !== 0 && sly !== bh - 1) continue;
    if (fillLabel[start] === bestLabel || visitedOther[start]) continue;

    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = start;
    visitedOther[start] = 1;

    let cMinX = bw;
    let cMaxX = -1;
    let cMinY = bh;
    let cMaxY = -1;
    let cSaturatedCount = 0;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const lx = cur % bw;
      const ly = (cur - lx) / bw;

      if (lx < cMinX) cMinX = lx;
      if (lx > cMaxX) cMaxX = lx;
      if (ly < cMinY) cMinY = ly;
      if (ly > cMaxY) cMaxY = ly;

      if (fillIsAchromatic) {
        const pIdx = ((y0 + ly) * width + (x0 + lx)) * 4;
        const r = sourceData[pIdx];
        const g = sourceData[pIdx + 1];
        const b = sourceData[pIdx + 2];
        if (Math.max(r, g, b) - Math.min(r, g, b) > 35) {
          cSaturatedCount += 1;
        }
      }

      if (lx > 0) {
        const left = cur - 1;
        if (fillLabel[left] !== bestLabel && !visitedOther[left]) {
          visitedOther[left] = 1;
          queue[qTail++] = left;
        }
      }
      if (lx + 1 < bw) {
        const right = cur + 1;
        if (fillLabel[right] !== bestLabel && !visitedOther[right]) {
          visitedOther[right] = 1;
          queue[qTail++] = right;
        }
      }
      if (ly > 0) {
        const up = cur - bw;
        if (fillLabel[up] !== bestLabel && !visitedOther[up]) {
          visitedOther[up] = 1;
          queue[qTail++] = up;
        }
      }
      if (ly + 1 < bh) {
        const down = cur + bw;
        if (fillLabel[down] !== bestLabel && !visitedOther[down]) {
          visitedOther[down] = 1;
          queue[qTail++] = down;
        }
      }
    }

    const cArea = qTail;
    const cW = cMaxX - cMinX + 1;
    const cH = cMaxY - cMinY + 1;
    if (
      cArea >= total * 0.025 ||
      (fillIsAchromatic && cSaturatedCount >= 6) ||
      cW >= bw * 0.35 ||
      cH >= bh * 0.35
    ) {
      for (let i = 0; i < qTail; i += 1) {
        protectedMask[queue[i]] = 1;
      }
      protectedCount += qTail;
    }
  }

  for (let ly = 0; ly < bh; ly += 1) {
    const py = y0 + ly;
    const rowOff = ly * bw;
    for (let lx = 0; lx < bw; lx += 1) {
      if (protectedMask[rowOff + lx]) continue;
      const px = x0 + lx;
      const idx = (py * width + px) * 4;
      targetData[idx] = fr;
      targetData[idx + 1] = fg;
      targetData[idx + 2] = fb;
      targetData[idx + 3] = 255;
    }
  }

  if (protectedCount === 0) {
    return cleanBounds;
  }

  let ty0 = y0;
  let ty1 = y1;
  let tx0 = x0;
  let tx1 = x1;
  const minW = Math.max(4, Math.ceil(bw * 0.5));
  const minH = Math.max(4, Math.ceil(bh * 0.5));

  let changed = true;
  while (changed) {
    changed = false;
    const curW = tx1 - tx0;
    const curH = ty1 - ty0;

    if (curH - 1 >= minH && curW > 0) {
      let topErased = 0;
      const rOff = (ty0 - y0) * bw;
      for (let lx = tx0 - x0; lx < tx1 - x0; lx += 1) {
        if (!protectedMask[rOff + lx]) topErased += 1;
      }
      if (topErased / curW < 0.7) {
        ty0 += 1;
        changed = true;
      }
    }

    if (ty1 - ty0 - 1 >= minH && tx1 - tx0 > 0) {
      let botErased = 0;
      const rOff = (ty1 - 1 - y0) * bw;
      const curSpanW = tx1 - tx0;
      for (let lx = tx0 - x0; lx < tx1 - x0; lx += 1) {
        if (!protectedMask[rOff + lx]) botErased += 1;
      }
      if (botErased / curSpanW < 0.7) {
        ty1 -= 1;
        changed = true;
      }
    }

    if (tx1 - tx0 - 1 >= minW && ty1 - ty0 > 0) {
      let leftErased = 0;
      const curSpanH = ty1 - ty0;
      const lx = tx0 - x0;
      for (let ly = ty0 - y0; ly < ty1 - y0; ly += 1) {
        if (!protectedMask[ly * bw + lx]) leftErased += 1;
      }
      if (leftErased / curSpanH < 0.7) {
        tx0 += 1;
        changed = true;
      }
    }

    if (tx1 - tx0 - 1 >= minW && ty1 - ty0 > 0) {
      let rightErased = 0;
      const curSpanH = ty1 - ty0;
      const lx = tx1 - 1 - x0;
      for (let ly = ty0 - y0; ly < ty1 - y0; ly += 1) {
        if (!protectedMask[ly * bw + lx]) rightErased += 1;
      }
      if (rightErased / curSpanH < 0.7) {
        tx1 -= 1;
        changed = true;
      }
    }
  }

  return { x0: tx0, y0: ty0, x1: tx1, y1: ty1, bw: tx1 - tx0, bh: ty1 - ty0 };
}

/**
 * Cleans one region box directly inside `targetData` using unmodified `sourceData`
 * for perimeter sampling and outward feather blending.
 *
 * @param {Uint8ClampedArray | Uint8Array} sourceData
 * @param {Uint8ClampedArray | Uint8Array} targetData
 * @param {number} width
 * @param {number} height
 * @param {{ x: number, y: number, width: number, height: number }} boxPx
 * @param {{ backgroundType?: 'solid' | 'complex', featherPx?: number }} [options]
 */
export function cleanRegionPixels(sourceData, targetData, width, height, boxPx, options = {}) {
  const stats = samplePerimeter(sourceData, width, height, boxPx, options);
  const { x0, y0, x1, y1, bw, bh } = stats.bounds;

  if (bw <= 0 || bh <= 0) {
    return {
      mode: options.backgroundType === 'complex' ? 'complex' : 'solid',
      fillRgb: [255, 255, 255],
      luminance: 255,
      bounds: stats.bounds,
    };
  }

  const classification = classifyBackground(stats, options.backgroundType, options);

  if (classification.mode === 'solid') {
    const cleanBounds = expandSolidBoundsForClippedInk(
      sourceData,
      width,
      height,
      stats.bounds,
      classification.fillRgb,
    );
    const trimmedBounds = cleanSolidRegionPreservingOutline(
      sourceData,
      targetData,
      width,
      height,
      cleanBounds,
      classification.fillRgb,
    );
    const [fr, fg, fb] = classification.fillRgb;

    return {
      mode: 'solid',
      fillRgb: [fr, fg, fb],
      luminance: computeLuminance(fr, fg, fb),
      bounds: trimmedBounds,
    };
  }

  // Complex / gradient / mist / art: 4-edge Coons patch interior + outward smoothstep feathering
  let lumSum = 0;
  let lumCount = 0;

  for (let py = y0; py < y1; py += 1) {
    const v = bh > 1 ? (py - y0) / (bh - 1) : 0.5;
    for (let px = x0; px < x1; px += 1) {
      const u = bw > 1 ? (px - x0) / (bw - 1) : 0.5;
      const [r, g, b] = evaluateCoonsAt(stats, u, v);
      const idx = (py * width + px) * 4;
      targetData[idx] = r;
      targetData[idx + 1] = g;
      targetData[idx + 2] = b;
      targetData[idx + 3] = 255;
      lumSum += computeLuminance(r, g, b);
      lumCount += 1;
    }
  }

  const featherPx =
    options.featherPx !== undefined
      ? Math.max(0, Math.round(options.featherPx))
      : clamp(Math.round(Math.min(bw, bh) * 0.04), 2, 4);

  if (featherPx > 0) {
    const fx0 = Math.max(0, x0 - featherPx);
    const fy0 = Math.max(0, y0 - featherPx);
    const fx1 = Math.min(width, x1 + featherPx);
    const fy1 = Math.min(height, y1 + featherPx);

    for (let py = fy0; py < fy1; py += 1) {
      const dy = py < y0 ? y0 - py : py >= y1 ? py - (y1 - 1) : 0;
      const clampedPy = clamp(py, y0, y1 - 1);
      const v = bh > 1 ? (clampedPy - y0) / (bh - 1) : 0.5;

      for (let px = fx0; px < fx1; px += 1) {
        const dx = px < x0 ? x0 - px : px >= x1 ? px - (x1 - 1) : 0;
        if (dx === 0 && dy === 0) continue;

        const dist = Math.hypot(dx, dy);
        if (dist > featherPx) continue;

        const t = dist / (featherPx + 1);
        const alpha = 1 - (3 * t * t - 2 * t * t * t);
        const clampedPx = clamp(px, x0, x1 - 1);
        const u = bw > 1 ? (clampedPx - x0) / (bw - 1) : 0.5;
        const [er, eg, eb] = evaluateCoonsAt(stats, u, v);

        const idx = (py * width + px) * 4;
        const sr = sourceData[idx];
        const sg = sourceData[idx + 1];
        const sb = sourceData[idx + 2];

        targetData[idx] = clamp255(alpha * er + (1 - alpha) * sr);
        targetData[idx + 1] = clamp255(alpha * eg + (1 - alpha) * sg);
        targetData[idx + 2] = clamp255(alpha * eb + (1 - alpha) * sb);
        targetData[idx + 3] = 255;
      }
    }
  }

  const centerRgb = evaluateCoonsAt(stats, 0.5, 0.5);
  const avgLum = lumCount > 0 ? lumSum / lumCount : computeLuminance(centerRgb[0], centerRgb[1], centerRgb[2]);

  return {
    mode: 'complex',
    fillRgb: centerRgb,
    luminance: avgLum,
    bounds: stats.bounds,
  };
}

/**
 * Analyzes a region's perimeter without mutating pixel buffers.
 */
export function analyzeRegionBackground(imageData, boxPx, backgroundTypeHint, options = {}) {
  const stats = samplePerimeter(imageData.data, imageData.width, imageData.height, boxPx, options);
  const classification = classifyBackground(stats, backgroundTypeHint, options);
  return {
    ...classification,
    outerStdDev: stats.outerStdDev,
    innerStdDev: stats.innerStdDev,
    outerEdgeDelta: stats.outerEdgeDelta,
    innerEdgeDelta: stats.innerEdgeDelta,
    luminance: computeLuminance(
      classification.fillRgb[0],
      classification.fillRgb[1],
      classification.fillRgb[2],
    ),
  };
}

/**
 * Canvas 2D / ImageData adapter for single-region background cleaning.
 *
 * @param {CanvasRenderingContext2D | ImageData} target
 * @param {{ x: number, y: number, width: number, height: number }} boxPx
 * @param {{ backgroundType?: 'solid' | 'complex', featherPx?: number }} [options]
 */
export function cleanRegionBackground(target, boxPx, options = {}) {
  if (!target) {
    throw new TypeError('cleanRegionBackground requires a CanvasRenderingContext2D or ImageData');
  }

  // ImageData path
  if (target.data && Number.isInteger(target.width) && Number.isInteger(target.height)) {
    const sourceCopy = new Uint8ClampedArray(target.data);
    const result = cleanRegionPixels(
      sourceCopy,
      target.data,
      target.width,
      target.height,
      boxPx,
      options,
    );
    return {
      ...result,
      textColors: selectTextColors(result.luminance, { isComplex: result.mode === 'complex' }),
    };
  }

  // CanvasRenderingContext2D path
  if (typeof target.getImageData === 'function' && typeof target.putImageData === 'function') {
    const width = target.canvas?.width;
    const height = target.canvas?.height;
    if (!width || !height) {
      throw new RangeError('Canvas context must have valid canvas width and height');
    }
    const imageData = target.getImageData(0, 0, width, height);
    const sourceCopy = new Uint8ClampedArray(imageData.data);
    const result = cleanRegionPixels(sourceCopy, imageData.data, width, height, boxPx, options);
    target.putImageData(imageData, 0, 0);
    return {
      ...result,
      textColors: selectTextColors(result.luminance, { isComplex: result.mode === 'complex' }),
    };
  }

  throw new TypeError('Unsupported target passed to cleanRegionBackground');
}
