/**
 * Dual-resolution image resizer and normalized bounding-box coordinate scaler.
 *
 * Outgoing Vision AI payloads are resized/compressed to JPEG (`maxWidth <= 1000`,
 * `quality ~0.82`) without ever mutating the full-resolution original image.
 * Supports `OffscreenCanvas`, `HTMLCanvasElement`, `ImageBitmap`, `Blob`,
 * `HTMLImageElement` in browser/extension contexts, plus pluggable `encoder`
 * and `canvasFactory` adapters for Node.js tests.
 */

import { DEFAULT_SETTINGS, SETTING_BOUNDS } from '../shared/constants.js';
import { annotateBubblesOnCanvas, detectSpeechBubbles } from '../render/bubbleDetector.js';
import { detectTextRegionsAdvanced } from '../render/localTextDetector.js';
import { enhanceCanvasForOcr } from './imageEnhancer.js';

/**
 * Computes proportional target dimensions bounded by `maxWidth`.
 */
export function computeTargetDimensions(
  origW,
  origH,
  maxWidth = DEFAULT_SETTINGS.maxApiWidth,
) {
  if (!Number.isFinite(origW) || origW <= 0 || !Number.isFinite(origH) || origH <= 0) {
    throw new RangeError(
      `computeTargetDimensions requires positive finite origW and origH (got ${origW}x${origH})`,
    );
  }

  const parsedMax = Number(maxWidth);
  const effectiveMax =
    Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : DEFAULT_SETTINGS.maxApiWidth;

  if (origW <= effectiveMax) {
    return {
      width: Math.round(origW),
      height: Math.round(origH),
      scale: 1,
    };
  }

  const scale = effectiveMax / origW;
  return {
    width: Math.max(1, Math.round(effectiveMax)),
    height: Math.max(1, Math.round(origH * scale)),
    scale,
  };
}

/**
 * Converts normalized `[ymin, xmin, ymax, xmax]` (`0..1000`) coordinates into
 * pixel `{ x, y, width, height }` clamped to `[0, origW] x [0, origH]`.
 */
export function scaleNormalizedBoxToPixels(boxNorm, origW, origH) {
  if (!Array.isArray(boxNorm) || boxNorm.length !== 4) {
    throw new TypeError('scaleNormalizedBoxToPixels requires a 4-element [ymin, xmin, ymax, xmax] array');
  }
  if (!Number.isFinite(origW) || origW <= 0 || !Number.isFinite(origH) || origH <= 0) {
    throw new RangeError(
      `scaleNormalizedBoxToPixels requires positive finite dimensions (got ${origW}x${origH})`,
    );
  }

  const clampNorm = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) {
      throw new TypeError(`Invalid normalized coordinate: ${v}`);
    }
    return Math.min(1000, Math.max(0, n));
  };

  const clampPx = (v, max) => Math.min(max, Math.max(0, Math.round(v)));

  const ymin = clampNorm(boxNorm[0]);
  const xmin = clampNorm(boxNorm[1]);
  const ymax = clampNorm(boxNorm[2]);
  const xmax = clampNorm(boxNorm[3]);

  const y1 = clampPx((ymin / 1000) * origH, origH);
  const x1 = clampPx((xmin / 1000) * origW, origW);
  const y2 = clampPx((ymax / 1000) * origH, origH);
  const x2 = clampPx((xmax / 1000) * origW, origW);

  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1),
  };
}

function uint8ArrayToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function normalizeQuality(rawQuality) {
  if (rawQuality === undefined || rawQuality === null || rawQuality === '') {
    return DEFAULT_SETTINGS.jpegQuality;
  }
  const num = Number(rawQuality);
  if (!Number.isFinite(num)) {
    return DEFAULT_SETTINGS.jpegQuality;
  }
  const clamped = Math.min(
    SETTING_BOUNDS.maxJpegQuality,
    Math.max(SETTING_BOUNDS.minJpegQuality, num),
  );
  return Math.round(clamped * 100) / 100;
}

function stripDataUrlPrefix(base64OrDataUrl) {
  return String(base64OrDataUrl ?? '')
    .trim()
    .replace(/^data:[^;]+;base64,/i, '');
}

function createTargetCanvas(width, height, canvasFactory) {
  if (typeof canvasFactory === 'function') {
    const custom = canvasFactory(width, height);
    if (custom) {
      if (custom.width !== width) custom.width = width;
      if (custom.height !== height) custom.height = height;
      return custom;
    }
  }
  if (typeof globalThis.OffscreenCanvas === 'function') {
    return new globalThis.OffscreenCanvas(width, height);
  }
  if (typeof globalThis.document?.createElement === 'function') {
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error('No Canvas implementation available in this environment; provide encoder or canvasFactory');
}

async function encodeCanvasToJpegBase64(canvas, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return uint8ArrayToBase64(bytes);
  }
  if (typeof canvas.toDataURL === 'function') {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    return stripDataUrlPrefix(dataUrl);
  }
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('canvas.toBlob produced null'))),
        'image/jpeg',
        quality,
      );
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return uint8ArrayToBase64(bytes);
  }
  throw new Error('Target canvas does not support JPEG encoding');
}

function readIntrinsicDimensions(imageLike) {
  const w = Number(imageLike?.naturalWidth || imageLike?.width || 0);
  const h = Number(imageLike?.naturalHeight || imageLike?.height || 0);
  return { origWidth: w, origHeight: h };
}

function isBlobLike(value) {
  return (
    value &&
    typeof value === 'object' &&
    typeof value.arrayBuffer === 'function' &&
    typeof value.type === 'string' &&
    typeof value.width !== 'number'
  );
}

/**
 * Computes non-empty overlapping vertical slices for tall webtoon strips so
 * lightweight Vision AI models keep accurate bounding-box coordinates.
 */
export function computeVerticalSlices(
  origW,
  origH,
  {
    maxSliceAspect = 1.6,
    minSliceHeight = 1200,
    overlap = 140,
    triggerAspect = 2.0,
    triggerHeight = 1800,
  } = {},
) {
  if (!Number.isFinite(origW) || origW <= 0 || !Number.isFinite(origH) || origH <= 0) {
    throw new RangeError(
      `computeVerticalSlices requires positive finite origW and origH (got ${origW}x${origH})`,
    );
  }

  const safeW = Math.round(origW);
  const safeH = Math.round(origH);
  if (safeH <= Math.max(safeW * triggerAspect, triggerHeight)) {
    return [{ yStart: 0, yEnd: safeH }];
  }

  const sliceH = Math.max(minSliceHeight, Math.round(safeW * maxSliceAspect));
  const step = Math.max(300, sliceH - overlap);
  const slices = [];
  let yStart = 0;

  while (yStart < safeH) {
    let yEnd = Math.min(safeH, yStart + sliceH);
    if (safeH - yEnd > 0 && safeH - yEnd < 350) {
      yEnd = safeH;
    }
    slices.push({ yStart, yEnd });
    if (yEnd >= safeH) {
      break;
    }
    yStart += step;
  }

  return slices;
}

/**
 * Resizes and JPEG-compresses `inputImage` into one or more overlapping vertical
 * slices for Vision AI transport while leaving the original untouched.
 */
export async function resizeImageSlicesForApi(
  inputImage,
  {
    maxWidth = DEFAULT_SETTINGS.maxApiWidth,
    quality = DEFAULT_SETTINGS.jpegQuality,
    canvasFactory,
    detectBubbles = false,
    enhanceForOcr = false,
    advancedLocalDetector = false,
  } = {},
) {
  if (!inputImage) {
    throw new TypeError('resizeImageSlicesForApi requires a non-null inputImage');
  }

  const effectiveQuality = normalizeQuality(quality);
  let drawable = inputImage;
  let tempBitmap = null;

  try {
    if (isBlobLike(inputImage)) {
      if (typeof globalThis.createImageBitmap !== 'function') {
        throw new Error('createImageBitmap is required to decode Blob inputs');
      }
      tempBitmap = await globalThis.createImageBitmap(inputImage);
      drawable = tempBitmap;
    }

    const { origWidth, origHeight } = readIntrinsicDimensions(drawable);
    const target = computeTargetDimensions(origWidth, origHeight, maxWidth);
    const sliceBounds = computeVerticalSlices(origWidth, origHeight);
    const slices = [];

    for (let i = 0; i < sliceBounds.length; i += 1) {
      const { yStart, yEnd } = sliceBounds[i];
      const srcSliceH = Math.max(1, yEnd - yStart);
      const dstSliceH = Math.max(1, Math.round((srcSliceH / origHeight) * target.height));

      const canvas = createTargetCanvas(target.width, dstSliceH, canvasFactory);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Failed to acquire 2D canvas context for API slice resize');
      }

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, target.width, dstSliceH);
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) {
        ctx.imageSmoothingQuality = 'high';
      }
      ctx.drawImage(
        drawable,
        0,
        yStart,
        origWidth,
        srcSliceH,
        0,
        0,
        target.width,
        dstSliceH,
      );

      if (enhanceForOcr) {
        enhanceCanvasForOcr(canvas);
      }

      let detectedBubbles = [];
      if ((detectBubbles || advancedLocalDetector) && typeof ctx.getImageData === 'function') {
        try {
          const imgData = ctx.getImageData(0, 0, target.width, dstSliceH);
          detectedBubbles = advancedLocalDetector
            ? detectTextRegionsAdvanced(imgData.data, target.width, dstSliceH)
            : detectSpeechBubbles(imgData.data, target.width, dstSliceH);
          if (detectedBubbles.length > 0) {
            annotateBubblesOnCanvas(canvas, detectedBubbles);
          }
        } catch {
          detectedBubbles = [];
        }
      }

      const base64 = await encodeCanvasToJpegBase64(canvas, effectiveQuality);
      slices.push({
        yStart,
        yEnd,
        width: target.width,
        height: dstSliceH,
        base64,
        mimeType: 'image/jpeg',
        detectedBubbles,
      });
    }

    return {
      origWidth,
      origHeight,
      slices,
    };
  } finally {
    if (tempBitmap && typeof tempBitmap.close === 'function') {
      tempBitmap.close();
    }
  }
}

/**
 * Resizes and JPEG-compresses `inputImage` for Vision AI API transport while
 * leaving the caller's full-resolution original untouched.
 */
export async function resizeImageForApi(
  inputImage,
  {
    maxWidth = DEFAULT_SETTINGS.maxApiWidth,
    quality = DEFAULT_SETTINGS.jpegQuality,
    encoder,
    canvasFactory,
    enhanceForOcr = false,
  } = {},
) {
  if (!inputImage) {
    throw new TypeError('resizeImageForApi requires a non-null inputImage');
  }

  const effectiveQuality = normalizeQuality(quality);

  // 1. Pluggable encoder path (used in Node tests or custom environments)
  if (typeof encoder === 'function') {
    const dims = readIntrinsicDimensions(inputImage);
    const { origWidth, origHeight } = dims;
    const target =
      origWidth > 0 && origHeight > 0
        ? computeTargetDimensions(origWidth, origHeight, maxWidth)
        : { width: maxWidth, height: maxWidth, scale: 1 };

    const encoded = await encoder(inputImage, {
      width: target.width,
      height: target.height,
      origWidth,
      origHeight,
      quality: effectiveQuality,
      mimeType: 'image/jpeg',
    });

    if (typeof encoded === 'string') {
      return {
        base64: stripDataUrlPrefix(encoded),
        mimeType: 'image/jpeg',
        width: target.width,
        height: target.height,
        origWidth,
        origHeight,
      };
    }

    if (encoded instanceof Uint8Array) {
      return {
        base64: uint8ArrayToBase64(encoded),
        mimeType: 'image/jpeg',
        width: target.width,
        height: target.height,
        origWidth,
        origHeight,
      };
    }

    if (encoded && typeof encoded === 'object') {
      return {
        base64: stripDataUrlPrefix(encoded.base64 ?? ''),
        mimeType: encoded.mimeType || 'image/jpeg',
        width: Number.isFinite(encoded.width) ? encoded.width : target.width,
        height: Number.isFinite(encoded.height) ? encoded.height : target.height,
        origWidth: Number.isFinite(encoded.origWidth) ? encoded.origWidth : origWidth,
        origHeight: Number.isFinite(encoded.origHeight) ? encoded.origHeight : origHeight,
      };
    }

    throw new TypeError('Custom encoder returned an unsupported value');
  }

  // 2. Decode Blob/File via temporary ImageBitmap (never mutates original Blob)
  let drawable = inputImage;
  let tempBitmap = null;

  try {
    if (isBlobLike(inputImage)) {
      if (typeof globalThis.createImageBitmap !== 'function') {
        throw new Error('createImageBitmap is required to decode Blob inputs without a custom encoder');
      }
      tempBitmap = await globalThis.createImageBitmap(inputImage);
      drawable = tempBitmap;
    }

    const { origWidth, origHeight } = readIntrinsicDimensions(drawable);
    const { width, height } = computeTargetDimensions(origWidth, origHeight, maxWidth);

    const canvas = createTargetCanvas(width, height, canvasFactory);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to acquire 2D canvas context for API image resize');
    }

    // Fill white background before JPEG encoding so transparent PNGs do not turn black
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }
    ctx.drawImage(drawable, 0, 0, width, height);

    if (enhanceForOcr) {
      enhanceCanvasForOcr(canvas);
    }

    const base64 = await encodeCanvasToJpegBase64(canvas, effectiveQuality);

    return {
      base64,
      mimeType: 'image/jpeg',
      width,
      height,
      origWidth,
      origHeight,
    };
  } finally {
    if (tempBitmap && typeof tempBitmap.close === 'function') {
      tempBitmap.close();
    }
  }
}
