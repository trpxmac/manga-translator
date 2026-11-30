export function sampleBoxPerimeterAndInterior(pixelData, width, height, boxNorm, options = {}) {
  if (!pixelData || typeof pixelData.length !== 'number') {
    throw new TypeError('pixelData must be a Uint8ClampedArray, Uint8Array, or Buffer');
  }
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`Invalid image dimensions: ${width}x${height}`);
  }
  if (pixelData.length < width * height * 4) {
    throw new RangeError(
      `pixelData length (${pixelData.length}) is smaller than ${width * height * 4}`,
    );
  }
  if (!Array.isArray(boxNorm) || boxNorm.length !== 4) {
    throw new TypeError('boxNorm must be an array [ymin, xmin, ymax, xmax]');
  }
  const [ymin, xmin, ymax, xmax] = boxNorm;
  if (
    ![ymin, xmin, ymax, xmax].every((v) => typeof v === 'number' && Number.isFinite(v)) ||
    ymin < 0 ||
    xmin < 0 ||
    ymax > 1000 ||
    xmax > 1000 ||
    ymin >= ymax ||
    xmin >= xmax
  ) {
    throw new RangeError(
      `Invalid normalized box [${boxNorm.join(', ')}]: expected 0 <= ymin < ymax <= 1000 and 0 <= xmin < xmax <= 1000`,
    );
  }

  const ringMargin = options.ringMargin ?? 4;
  const innerStrip = options.innerStrip ?? 3;
  const inkContrastThreshold = options.inkContrastThreshold ?? 45;
  const gradientThreshold = options.gradientThreshold ?? 15;
  const solidVarianceThreshold = options.solidVarianceThreshold ?? 25;

  const x0 = Math.max(0, Math.min(width - 1, Math.round((xmin / 1000) * width)));
  const y0 = Math.max(0, Math.min(height - 1, Math.round((ymin / 1000) * height)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.round((xmax / 1000) * width)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.round((ymax / 1000) * height)));
  const boxW = x1 - x0;
  const boxH = y1 - y0;

  function rgbAt(px, py) {
    const idx = (py * width + px) * 4;
    return [pixelData[idx], pixelData[idx + 1], pixelData[idx + 2]];
  }

  function rgbDist(a, b) {
    const dr = a[0] - b[0];
    const dg = a[1] - b[1];
    const db = a[2] - b[2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function collectRectPixels(rx0, ry0, rx1, ry1) {
    const cx0 = Math.max(0, rx0);
    const cy0 = Math.max(0, ry0);
    const cx1 = Math.min(width, rx1);
    const cy1 = Math.min(height, ry1);
    const pixels = [];
    for (let py = cy0; py < cy1; py++) {
      for (let px = cx0; px < cx1; px++) {
        pixels.push(rgbAt(px, py));
      }
    }
    return pixels;
  }

  function medianRgb(pixels) {
    if (!pixels.length) return null;
    const rs = new Array(pixels.length);
    const gs = new Array(pixels.length);
    const bs = new Array(pixels.length);
    for (let i = 0; i < pixels.length; i++) {
      rs[i] = pixels[i][0];
      gs[i] = pixels[i][1];
      bs[i] = pixels[i][2];
    }
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mid = Math.floor(pixels.length / 2);
    return [rs[mid], gs[mid], bs[mid]];
  }

  function channelVariance(pixels) {
    if (pixels.length <= 1) return 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let i = 0; i < pixels.length; i++) {
      sumR += pixels[i][0];
      sumG += pixels[i][1];
      sumB += pixels[i][2];
    }
    const n = pixels.length;
    const meanR = sumR / n;
    const meanG = sumG / n;
    const meanB = sumB / n;
    let varSum = 0;
    for (let i = 0; i < n; i++) {
      const dr = pixels[i][0] - meanR;
      const dg = pixels[i][1] - meanG;
      const db = pixels[i][2] - meanB;
      varSum += (dr * dr + dg * dg + db * db) / 3;
    }
    return varSum / n;
  }

  // Outer surround ring strips (clamped to image bounds; omitted if box touches edge)
  const outerTopPixels = y0 > 0 ? collectRectPixels(x0, y0 - ringMargin, x1, y0) : [];
  const outerBottomPixels = y1 < height ? collectRectPixels(x0, y1, x1, y1 + ringMargin) : [];
  const outerLeftPixels = x0 > 0 ? collectRectPixels(x0 - ringMargin, y0, x0, y1) : [];
  const outerRightPixels = x1 < width ? collectRectPixels(x1, y0, x1 + ringMargin, y1) : [];

  const outerTopMed = medianRgb(outerTopPixels);
  const outerBottomMed = medianRgb(outerBottomPixels);
  const outerLeftMed = medianRgb(outerLeftPixels);
  const outerRightMed = medianRgb(outerRightPixels);

  // Inner perimeter edge strips
  const stripDepthY = Math.min(innerStrip, Math.max(1, Math.floor(boxH / 3)));
  const stripDepthX = Math.min(innerStrip, Math.max(1, Math.floor(boxW / 3)));
  const innerTopPixels = collectRectPixels(x0, y0, x1, y0 + stripDepthY);
  const innerBottomPixels = collectRectPixels(x0, y1 - stripDepthY, x1, y1);
  const innerLeftPixels = collectRectPixels(x0, y0, x0 + stripDepthX, y1);
  const innerRightPixels = collectRectPixels(x1 - stripDepthX, y0, x1, y1);

  const innerTopMed = medianRgb(innerTopPixels);
  const innerBottomMed = medianRgb(innerBottomPixels);
  const innerLeftMed = medianRgb(innerLeftPixels);
  const innerRightMed = medianRgb(innerRightPixels);

  const allOuterPixels = [
    ...outerTopPixels,
    ...outerBottomPixels,
    ...outerLeftPixels,
    ...outerRightPixels,
  ];
  const allInnerPerimeterPixels = [
    ...innerTopPixels,
    ...innerBottomPixels,
    ...innerLeftPixels,
    ...innerRightPixels,
  ];
  const perimeterPixels = allOuterPixels.length > 0 ? allOuterPixels : allInnerPerimeterPixels;
  const perimeterVariance = channelVariance(perimeterPixels);

  const outerVGrad =
    outerTopMed && outerBottomMed ? rgbDist(outerTopMed, outerBottomMed) : 0;
  const outerHGrad =
    outerLeftMed && outerRightMed ? rgbDist(outerLeftMed, outerRightMed) : 0;
  const outerGradient = Math.max(outerVGrad, outerHGrad);

  // Edge continuity jumps
  const topJump = outerTopMed && innerTopMed ? rgbDist(outerTopMed, innerTopMed) : null;
  const bottomJump =
    outerBottomMed && innerBottomMed ? rgbDist(outerBottomMed, innerBottomMed) : null;
  const leftJump = outerLeftMed && innerLeftMed ? rgbDist(outerLeftMed, innerLeftMed) : null;
  const rightJump = outerRightMed && innerRightMed ? rgbDist(outerRightMed, innerRightMed) : null;

  const availableJumps = [topJump, bottomJump, leftJump, rightJump].filter(
    (v) => v !== null,
  );
  const meanJump = availableJumps.length
    ? availableJumps.reduce((a, b) => a + b, 0) / availableJumps.length
    : 0;
  const maxJump = availableJumps.length ? Math.max(...availableJumps) : 0;

  // Interior bands (top 20%, middle 20%, bottom 20%; plus left/right 20% for horizontal gradients)
  const bandH = Math.max(1, Math.round(boxH * 0.2));
  const bandW = Math.max(1, Math.round(boxW * 0.2));
  const midY0 = y0 + Math.max(0, Math.floor((boxH - bandH) / 2));

  const topBandMed = medianRgb(collectRectPixels(x0, y0, x1, y0 + bandH));
  const midBandMed = medianRgb(collectRectPixels(x0, midY0, x1, midY0 + bandH));
  const bottomBandMed = medianRgb(collectRectPixels(x0, y1 - bandH, x1, y1));
  const leftBandMed = medianRgb(collectRectPixels(x0, y0, x0 + bandW, y1));
  const rightBandMed = medianRgb(collectRectPixels(x1 - bandW, y0, x1, y1));

  // Scale band distance from centers (0.1..0.9 -> 0.8 span) to full edge-to-edge span
  const rawInnerVGrad = topBandMed && bottomBandMed ? rgbDist(topBandMed, bottomBandMed) : 0;
  const rawInnerHGrad = leftBandMed && rightBandMed ? rgbDist(leftBandMed, rightBandMed) : 0;
  const rawEdgeVGrad = innerTopMed && innerBottomMed ? rgbDist(innerTopMed, innerBottomMed) : 0;
  const rawEdgeHGrad = innerLeftMed && innerRightMed ? rgbDist(innerLeftMed, innerRightMed) : 0;
  const interiorBgGradient = Math.max(
    rawInnerVGrad / 0.8,
    rawInnerHGrad / 0.8,
    rawEdgeVGrad,
    rawEdgeHGrad,
  );

  // Corner medians (20% x 20% patches) for accurate 2D bilinear background estimation
  const tlMed = medianRgb(collectRectPixels(x0, y0, x0 + bandW, y0 + bandH)) ?? innerTopMed;
  const trMed = medianRgb(collectRectPixels(x1 - bandW, y0, x1, y0 + bandH)) ?? innerTopMed;
  const blMed = medianRgb(collectRectPixels(x0, y1 - bandH, x0 + bandW, y1)) ?? innerBottomMed;
  const brMed = medianRgb(collectRectPixels(x1 - bandW, y1 - bandH, x1, y1)) ?? innerBottomMed;

  function estimateBgAt(u, v) {
    const w00 = (1 - u) * (1 - v);
    const w10 = u * (1 - v);
    const w01 = (1 - u) * v;
    const w11 = u * v;
    return [
      tlMed[0] * w00 + trMed[0] * w10 + blMed[0] * w01 + brMed[0] * w11,
      tlMed[1] * w00 + trMed[1] * w10 + blMed[1] * w01 + brMed[1] * w11,
      tlMed[2] * w00 + trMed[2] * w10 + blMed[2] * w01 + brMed[2] * w11,
    ];
  }

  // Foreground ink separation using 4-corner bilinear background estimate
  const allInteriorPixels = [];
  const bgPixels = [];
  let inkPixelCount = 0;

  for (let py = y0; py < y1; py++) {
    const v = boxH > 1 ? (py - y0) / (boxH - 1) : 0.5;
    for (let px = x0; px < x1; px++) {
      const u = boxW > 1 ? (px - x0) / (boxW - 1) : 0.5;
      const rgb = rgbAt(px, py);
      allInteriorPixels.push(rgb);

      const estBg = estimateBgAt(u, v);

      if (rgbDist(rgb, estBg) > inkContrastThreshold) {
        inkPixelCount += 1;
      } else {
        bgPixels.push(rgb);
      }
    }
  }

  const totalInteriorPixels = boxW * boxH;
  const interiorTotalVariance = channelVariance(allInteriorPixels);
  const interiorBgVariance = channelVariance(bgPixels.length > 0 ? bgPixels : allInteriorPixels);
  const inkRatio = totalInteriorPixels > 0 ? inkPixelCount / totalInteriorPixels : 0;

  // 1px outer boundary clipping detection: compare against both aligned exterior background
  // pixel (when available) and bilinear corner estimate so curved gradient/halo/mist
  // backgrounds do not false-positive while genuine border ink clipping is still caught.
  let topEdgeInkCount = 0;
  let bottomEdgeInkCount = 0;
  let leftEdgeInkCount = 0;
  let rightEdgeInkCount = 0;

  function isBorderPixelClipped(rgb, estBg, extRgb) {
    const distEst = rgbDist(rgb, estBg);
    if (!extRgb) return distEst > inkContrastThreshold;
    return Math.min(distEst, rgbDist(rgb, extRgb)) > inkContrastThreshold;
  }

  const topExtY = y0 >= 2 ? y0 - 2 : y0 >= 1 ? y0 - 1 : -1;
  const bottomExtY = y1 + 1 < height ? y1 + 1 : y1 < height ? y1 : -1;
  const leftExtX = x0 >= 2 ? x0 - 2 : x0 >= 1 ? x0 - 1 : -1;
  const rightExtX = x1 + 1 < width ? x1 + 1 : x1 < width ? x1 : -1;

  for (let px = x0; px < x1; px++) {
    const u = boxW > 1 ? (px - x0) / (boxW - 1) : 0.5;
    const topExt = topExtY >= 0 ? rgbAt(px, topExtY) : null;
    if (isBorderPixelClipped(rgbAt(px, y0), estimateBgAt(u, 0), topExt)) {
      topEdgeInkCount += 1;
    }
    const bottomExt = bottomExtY >= 0 ? rgbAt(px, bottomExtY) : null;
    if (isBorderPixelClipped(rgbAt(px, y1 - 1), estimateBgAt(u, 1), bottomExt)) {
      bottomEdgeInkCount += 1;
    }
  }
  for (let py = y0; py < y1; py++) {
    const v = boxH > 1 ? (py - y0) / (boxH - 1) : 0.5;
    const leftExt = leftExtX >= 0 ? rgbAt(leftExtX, py) : null;
    if (isBorderPixelClipped(rgbAt(x0, py), estimateBgAt(0, v), leftExt)) {
      leftEdgeInkCount += 1;
    }
    const rightExt = rightExtX >= 0 ? rgbAt(rightExtX, py) : null;
    if (isBorderPixelClipped(rgbAt(x1 - 1, py), estimateBgAt(1, v), rightExt)) {
      rightEdgeInkCount += 1;
    }
  }

  const hasBorderClipping =
    topEdgeInkCount > 0 ||
    bottomEdgeInkCount > 0 ||
    leftEdgeInkCount > 0 ||
    rightEdgeInkCount > 0;

  const isUniformSolidFill =
    perimeterVariance <= solidVarianceThreshold &&
    interiorBgVariance <= solidVarianceThreshold &&
    maxJump <= solidVarianceThreshold;

  const hasHardFlatRectangleArtifact =
    outerGradient >= gradientThreshold &&
    (maxJump > Math.max(25, outerGradient * 0.5) ||
      (interiorBgGradient < outerGradient * 0.25 && meanJump > 18));

  const hasSmoothGradientClean =
    outerGradient >= gradientThreshold &&
    !hasHardFlatRectangleArtifact &&
    interiorBgGradient >= outerGradient * 0.35;

  return {
    boxPixels: { x0, y0, x1, y1, width: boxW, height: boxH },
    perimeterVariance,
    outerGradient,
    interiorBgVariance,
    interiorTotalVariance,
    interiorBgGradient,
    edgeContinuity: {
      topJump,
      bottomJump,
      leftJump,
      rightJump,
      meanJump,
      maxJump,
    },
    isUniformSolidFill,
    hasHardFlatRectangleArtifact,
    hasSmoothGradientClean,
    textInk: {
      inkPixelCount,
      inkRatio,
      hasTextInk: inkPixelCount > 0,
    },
    clipping: {
      topEdgeInkCount,
      bottomEdgeInkCount,
      leftEdgeInkCount,
      rightEdgeInkCount,
      hasBorderClipping,
    },
    bandMedians: {
      top: topBandMed,
      middle: midBandMed,
      bottom: bottomBandMed,
    },
  };
}

export async function inspectRenderedPanel(page, panelSelector, boxesNorm = [], options = {}) {
  const samplerSource = sampleBoxPerimeterAndInterior.toString();

  return page.evaluate(
    async ({ selector, boxes, opts, samplerFnStr }) => {
      const sampler = new Function(`return (${samplerFnStr});`)();
      const rootEl = document.querySelector(selector);
      if (!rootEl) {
        return {
          found: false,
          tagName: null,
          isCanvasOrImg: false,
          naturalWidth: 0,
          naturalHeight: 0,
          clientWidth: 0,
          clientHeight: 0,
          complete: false,
          src: null,
          untainted: false,
          taintError: 'Element not found',
          pixelStats: null,
          boxInspections: [],
        };
      }

      let targetEl = rootEl;
      const rootTag = rootEl.tagName.toUpperCase();
      if (rootTag !== 'CANVAS' && rootTag !== 'IMG') {
        const inner = rootEl.querySelector('canvas, img');
        if (inner) targetEl = inner;
      }

      const tagName = targetEl.tagName.toUpperCase();
      const isCanvas = tagName === 'CANVAS';
      const isImg = tagName === 'IMG';
      const isCanvasOrImg = isCanvas || isImg;

      if (isImg && !targetEl.complete) {
        await new Promise((resolve) => {
          targetEl.addEventListener('load', resolve, { once: true });
          targetEl.addEventListener('error', resolve, { once: true });
          setTimeout(resolve, 3000);
        });
      }

      const naturalWidth = isCanvas ? targetEl.width : isImg ? targetEl.naturalWidth : 0;
      const naturalHeight = isCanvas ? targetEl.height : isImg ? targetEl.naturalHeight : 0;
      const clientWidth = targetEl.clientWidth || 0;
      const clientHeight = targetEl.clientHeight || 0;
      const complete = isCanvas ? naturalWidth > 0 : isImg ? Boolean(targetEl.complete) : false;
      const src = isImg ? targetEl.currentSrc || targetEl.getAttribute('src') || null : null;

      if (!isCanvasOrImg || naturalWidth <= 0 || naturalHeight <= 0) {
        return {
          found: true,
          tagName,
          isCanvasOrImg,
          naturalWidth,
          naturalHeight,
          clientWidth,
          clientHeight,
          complete,
          src,
          untainted: false,
          taintError: 'Invalid or zero-dimension media element',
          pixelStats: null,
          boxInspections: [],
        };
      }

      let imageData = null;
      let untainted = false;
      let taintError = null;

      try {
        if (isCanvas) {
          const ctx = targetEl.getContext('2d');
          if (ctx) {
            imageData = ctx.getImageData(0, 0, naturalWidth, naturalHeight);
            untainted = true;
          }
        }
        if (!imageData) {
          const offscreen = document.createElement('canvas');
          offscreen.width = naturalWidth;
          offscreen.height = naturalHeight;
          const offCtx = offscreen.getContext('2d');
          offCtx.drawImage(targetEl, 0, 0, naturalWidth, naturalHeight);
          imageData = offCtx.getImageData(0, 0, naturalWidth, naturalHeight);
          untainted = true;
        }
      } catch (err) {
        untainted = false;
        taintError = err?.message || String(err);
      }

      if (!untainted || !imageData) {
        return {
          found: true,
          tagName,
          isCanvasOrImg,
          naturalWidth,
          naturalHeight,
          clientWidth,
          clientHeight,
          complete,
          src,
          untainted: false,
          taintError,
          pixelStats: null,
          boxInspections: [],
        };
      }

      const data = imageData.data;
      const totalPixels = naturalWidth * naturalHeight;
      const step = Math.max(1, Math.floor(totalPixels / 10000));
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let minLum = 255;
      let maxLum = 0;
      let nonTransparent = 0;
      let sampleCount = 0;
      const uniqueColors = new Set();

      for (let p = 0; p < totalPixels; p += step) {
        const idx = p * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        sumR += r;
        sumG += g;
        sumB += b;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum < minLum) minLum = lum;
        if (lum > maxLum) maxLum = lum;
        if (a > 0) nonTransparent += 1;
        uniqueColors.add((r << 16) | (g << 8) | b);
        sampleCount += 1;
      }

      const pixelStats = {
        meanR: sampleCount ? sumR / sampleCount : 0,
        meanG: sampleCount ? sumG / sampleCount : 0,
        meanB: sampleCount ? sumB / sampleCount : 0,
        minLuminance: sampleCount ? minLum : 0,
        maxLuminance: sampleCount ? maxLum : 0,
        nonTransparentRatio: sampleCount ? nonTransparent / sampleCount : 0,
        uniqueSampleCount: uniqueColors.size,
      };

      const boxInspections = Array.isArray(boxes)
        ? boxes.map((box) => sampler(data, naturalWidth, naturalHeight, box, opts))
        : [];

      return {
        found: true,
        tagName,
        isCanvasOrImg,
        naturalWidth,
        naturalHeight,
        clientWidth,
        clientHeight,
        complete,
        src,
        untainted: true,
        taintError: null,
        pixelStats,
        boxInspections,
      };
    },
    { selector: panelSelector, boxes: boxesNorm, opts: options, samplerFnStr: samplerSource },
  );
}

export async function extractPanelImageData(page, panelSelector) {
  const result = await page.evaluate(async (selector) => {
    const rootEl = document.querySelector(selector);
    if (!rootEl) {
      throw new Error(`Panel element not found for selector: ${selector}`);
    }
    let targetEl = rootEl;
    const rootTag = rootEl.tagName.toUpperCase();
    if (rootTag !== 'CANVAS' && rootTag !== 'IMG') {
      const inner = rootEl.querySelector('canvas, img');
      if (inner) targetEl = inner;
    }

    const tagName = targetEl.tagName.toUpperCase();
    const width = tagName === 'CANVAS' ? targetEl.width : targetEl.naturalWidth;
    const height = tagName === 'CANVAS' ? targetEl.height : targetEl.naturalHeight;

    if (!width || !height) {
      throw new Error(`Panel has invalid dimensions: ${width}x${height}`);
    }

    let imgData = null;
    if (tagName === 'CANVAS') {
      const ctx = targetEl.getContext('2d');
      if (ctx) {
        imgData = ctx.getImageData(0, 0, width, height);
      }
    }
    if (!imgData) {
      const offscreen = document.createElement('canvas');
      offscreen.width = width;
      offscreen.height = height;
      const offCtx = offscreen.getContext('2d');
      offCtx.drawImage(targetEl, 0, 0, width, height);
      imgData = offCtx.getImageData(0, 0, width, height);
    }

    const bytes = imgData.data;
    const chunkSize = 0x4000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }

    return {
      width,
      height,
      base64: btoa(parts.join('')),
    };
  }, panelSelector);

  const buf = Buffer.from(result.base64, 'base64');
  return {
    width: result.width,
    height: result.height,
    data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength),
  };
}
