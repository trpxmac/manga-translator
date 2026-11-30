/**
 * Full-resolution HTML5 Canvas compositor for translated manga/manhwa panels.
 *
 * Renders at the exact original `(sourceImage.naturalWidth || sourceImage.width) x
 * (sourceImage.naturalHeight || sourceImage.height)` dimensions, performs a single-snapshot
 * Pass 1 background clean across all active regions, and draws Pass 2 wrapped Thai text
 * with high-contrast outline/shadow and zero border clipping.
 */

import { loadBundledThaiFonts, THAI_FONT_FAMILY } from './fontLoader.js';
import { fitThaiTextInBox } from './thaiTextLayout.js';
import { cleanRegionPixels, selectTextColors } from './backgroundCleaner.js';

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

/**
 * Scales normalized `[ymin, xmin, ymax, xmax]` coordinates in `0..1000`
 * to clamped integer pixel coordinates `{ x, y, width, height }`.
 *
 * @param {[number, number, number, number]} boxNorm
 * @param {number} origW
 * @param {number} origH
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
export function scaleNormalizedBoxToPixels(boxNorm, origW, origH) {
  if (!Array.isArray(boxNorm) || boxNorm.length !== 4) {
    throw new TypeError('boxNorm must be an array [ymin, xmin, ymax, xmax]');
  }
  if (!Number.isFinite(origW) || origW <= 0 || !Number.isFinite(origH) || origH <= 0) {
    throw new RangeError(`Invalid image dimensions: ${origW}x${origH}`);
  }

  const [rawYmin, rawXmin, rawYmax, rawXmax] = boxNorm;
  const ymin = clamp(Number(rawYmin) || 0, 0, 1000);
  const xmin = clamp(Number(rawXmin) || 0, 0, 1000);
  const ymax = clamp(Number(rawYmax) || 0, 0, 1000);
  const xmax = clamp(Number(rawXmax) || 0, 0, 1000);

  const x0 = clamp(Math.round((xmin / 1000) * origW), 0, origW);
  const y0 = clamp(Math.round((ymin / 1000) * origH), 0, origH);
  const x1 = clamp(Math.round((xmax / 1000) * origW), x0, origW);
  const y1 = clamp(Math.round((ymax / 1000) * origH), y0, origH);

  return {
    x: x0,
    y: y0,
    width: x1 - x0,
    height: y1 - y0,
  };
}

export const resolveRegionBoxPixels = scaleNormalizedBoxToPixels;

function createCanvas(width, height, canvasFactory) {
  if (typeof canvasFactory === 'function') {
    return canvasFactory(width, height);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  throw new Error('No HTMLCanvasElement or OffscreenCanvas factory available');
}

function writeBufferToContext(ctx, buffer, width, height) {
  if (typeof ImageData !== 'undefined') {
    ctx.putImageData(new ImageData(buffer, width, height), 0, 0);
    return;
  }
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(buffer);
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Renders translated Thai dialogue/narration onto a full-resolution copy of `sourceImage`.
 * Inputs (`sourceImage` and `regions`) are never mutated so callers can re-render cleanly
 * at any `fontScale` (`0.85` / `1.0` / `1.2`) without API calls or ghosting.
 *
 * @param {Object} options
 * @returns {Promise<{ canvas: HTMLCanvasElement | OffscreenCanvas, dataUrl: string | null, width: number, height: number, renderedRegions: Array<Object> }>}
 */
export async function renderTranslatedPanel({
  sourceImage,
  regions = [],
  fontScale = 1.0,
  canvasFactory,
  getUrlFn,
  fontTarget,
  FontFaceClass,
  skipSfx = true,
  loadFonts = true,
  skipFontLoad = false,
  includeDataUrl = true,
} = {}) {
  const origW = Number(sourceImage?.naturalWidth || sourceImage?.width || 0);
  const origH = Number(sourceImage?.naturalHeight || sourceImage?.height || 0);

  if (!Number.isFinite(origW) || origW <= 0 || !Number.isFinite(origH) || origH <= 0) {
    throw new RangeError(`Invalid sourceImage dimensions: ${origW}x${origH}`);
  }

  const safeFontScale = Number.isFinite(fontScale) ? clamp(fontScale, 0.5, 2.5) : 1.0;

  const shouldLoadFonts = loadFonts !== false && !skipFontLoad;
  if (shouldLoadFonts) {
    const hasFontApi =
      Boolean(fontTarget || globalThis.document?.fonts || globalThis.self?.fonts || globalThis.fonts) &&
      Boolean(FontFaceClass || globalThis.FontFace);
    if (hasFontApi || fontTarget || FontFaceClass) {
      await loadBundledThaiFonts({ getUrlFn, fontTarget, FontFaceClass });
    }
  }

  const canvas = createCanvas(origW, origH, canvasFactory);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D rendering context');
  }

  ctx.drawImage(sourceImage, 0, 0, origW, origH);

  const activeItems = [];
  if (Array.isArray(regions)) {
    for (let i = 0; i < regions.length; i += 1) {
      const region = regions[i];
      if (!region || typeof region !== 'object') continue;
      if (skipSfx && region.type === 'sfx') continue;

      const text = typeof region.thaiText === 'string' ? region.thaiText.trim() : '';
      if (!text) continue;
      if (!Array.isArray(region.box) || region.box.length !== 4) continue;

      const pixelBox = scaleNormalizedBoxToPixels(region.box, origW, origH);
      if (pixelBox.width < 4 || pixelBox.height < 4) continue;

      activeItems.push({
        regionIndex: i,
        region,
        text,
        pixelBox,
        cleanResult: null,
      });
    }
  }

  // Pass 1: Clean all active regions from a single unmodified pixel snapshot
  if (activeItems.length > 0) {
    const sourceImageData = ctx.getImageData(0, 0, origW, origH);
    const targetBuffer = new Uint8ClampedArray(sourceImageData.data);

    for (let i = 0; i < activeItems.length; i += 1) {
      const item = activeItems[i];
      item.cleanResult = cleanRegionPixels(
        sourceImageData.data,
        targetBuffer,
        origW,
        origH,
        item.pixelBox,
        { backgroundType: item.region.backgroundType },
      );
    }

    writeBufferToContext(ctx, targetBuffer, origW, origH);
  }

  // Pass 2: Layout and draw Thai text cleanly within each cleaned region box
  const renderedRegions = [];

  for (let i = 0; i < activeItems.length; i += 1) {
    const item = activeItems[i];
    const { region, text, pixelBox, cleanResult } = item;
    const layoutBox =
      cleanResult.mode === 'solid' &&
      cleanResult.bounds &&
      cleanResult.bounds.bw > 0 &&
      cleanResult.bounds.bh > 0
        ? {
            x: cleanResult.bounds.x0,
            y: cleanResult.bounds.y0,
            width: cleanResult.bounds.bw,
            height: cleanResult.bounds.bh,
          }
        : pixelBox;
    const isComplex = cleanResult.mode === 'complex';
    const fontWeight =
      region.type === 'narration' || region.type === 'sfx' || region.bold === true ? '700' : '400';

    const layout = fitThaiTextInBox({
      text,
      boxWidth: layoutBox.width,
      boxHeight: layoutBox.height,
      fontScale: safeFontScale,
      fontWeight,
      fontFamily: THAI_FONT_FAMILY,
      isComplex,
      measureTextFn: (str, fontString) => {
        ctx.save?.();
        ctx.font = fontString;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        const metrics = ctx.measureText(str);
        ctx.restore?.();
        return metrics;
      },
    });

    const strokeWidth = Math.max(2, Math.min(6, Math.round(layout.fontSize * 0.16)));
    const strokePad = Math.ceil(strokeWidth / 2) + (isComplex ? 3 : 1);
    const padY = Math.max(layout.padding.y, strokePad + 2);
    const availH = Math.max(1, layoutBox.height - padY * 2);

    let inkTop = layoutBox.y + padY + Math.max(0, (availH - layout.totalHeight) / 2);
    const minInkTop = layoutBox.y + strokePad + 1;
    const maxInkTop = Math.max(
      minInkTop,
      layoutBox.y + layoutBox.height - strokePad - 1 - layout.totalHeight,
    );
    inkTop = clamp(inkTop, minInkTop, maxInkTop);

    const firstBaseline = inkTop + layout.ascentTop;
    const centerX = layoutBox.x + layoutBox.width / 2;
    const colors = selectTextColors(cleanResult.luminance, { isComplex });

    ctx.save();
    ctx.font = layout.fontString;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = strokeWidth;

    for (let lineIdx = 0; lineIdx < layout.lines.length; lineIdx += 1) {
      const lineText = layout.lines[lineIdx];
      const baseline = firstBaseline + lineIdx * layout.lineHeight;

      if (isComplex) {
        ctx.shadowColor = colors.shadowColor;
        ctx.shadowBlur = colors.shadowBlur;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = colors.shadowOffsetY;
        ctx.strokeStyle = colors.strokeColor;
        ctx.strokeText(lineText, centerX, baseline);

        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
      }

      ctx.fillStyle = colors.fillColor;
      ctx.fillText(lineText, centerX, baseline);
    }

    ctx.restore();

    renderedRegions.push({
      regionIndex: item.regionIndex,
      boxPixels: pixelBox,
      mode: cleanResult.mode,
      fontSize: layout.fontSize,
      fontWeight,
      lines: layout.lines,
      totalHeight: layout.totalHeight,
      fits: layout.fits,
      colors,
    });
  }

  let dataUrl = null;
  if (includeDataUrl !== false && typeof canvas.toDataURL === 'function') {
    dataUrl = canvas.toDataURL('image/png');
  }

  return {
    canvas,
    dataUrl,
    width: origW,
    height: origH,
    renderedRegions,
  };
}
