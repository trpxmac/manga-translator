/**
 * Smart Panel Batching (Phase 1: P19):
 * Groups 2-3 contiguous short panels into a single vertical stitched JPEG
 * separated by dark divider strips to cut Vision AI request count, then
 * maps returned bounding boxes back to each panel's 0..1000 coordinates.
 */

import { DEFAULT_SETTINGS, SETTING_BOUNDS } from '../shared/constants.js';
import { annotateBubblesOnCanvas, detectSpeechBubbles } from '../render/bubbleDetector.js';
import { detectTextRegionsAdvanced } from '../render/localTextDetector.js';
import { enhanceCanvasForOcr } from './imageEnhancer.js';

export const DEFAULT_BATCH_OPTIONS = Object.freeze({
  maxPanelsPerBatch: 3,
  maxPanelHeight: 900,
  maxPanelAspect: 1.15,
  maxBatchHeight: 2000,
  separatorHeight: 16,
  maxWidth: DEFAULT_SETTINGS.maxApiWidth,
});

function readDims(item) {
  const w = Number(item?.width || item?.originalWidth || item?.naturalWidth || 0);
  const h = Number(item?.height || item?.originalHeight || item?.naturalHeight || 0);
  return { width: w, height: h };
}

function isShortBatchablePanel(panel, opts) {
  const { width, height } = readDims(panel);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false;
  }
  return height <= opts.maxPanelHeight && height / width <= opts.maxPanelAspect;
}

function estimateScaledHeight(panel, maxWidth) {
  const { width, height } = readDims(panel);
  if (width <= 0 || height <= 0) return 0;
  if (width <= maxWidth) return Math.round(height);
  return Math.max(1, Math.round((height / width) * maxWidth));
}

/**
 * Plans panel batches from an ordered array of panel metadata objects.
 * Contiguous short panels (2-3 panels) whose stitched height fits within
 * `maxBatchHeight` are grouped together; tall or isolated panels stay single.
 */
export function planPanelBatches(panels = [], options = {}) {
  if (!Array.isArray(panels) || panels.length === 0) return [];
  const opts = { ...DEFAULT_BATCH_OPTIONS, ...options };
  const batches = [];

  let i = 0;
  while (i < panels.length) {
    const first = panels[i];
    if (!isShortBatchablePanel(first, opts)) {
      batches.push({ panels: [first], isBatched: false });
      i += 1;
      continue;
    }

    const group = [first];
    let accHeight = estimateScaledHeight(first, opts.maxWidth);
    let prevIndex = Number.isInteger(first?.index) ? first.index : i;

    while (group.length < opts.maxPanelsPerBatch && i + group.length < panels.length) {
      const next = panels[i + group.length];
      const nextIndex = Number.isInteger(next?.index) ? next.index : i + group.length;
      if (nextIndex !== prevIndex + 1) {
        break;
      }
      if (!isShortBatchablePanel(next, opts)) {
        break;
      }
      const nextH = estimateScaledHeight(next, opts.maxWidth);
      const projectedHeight = accHeight + opts.separatorHeight + nextH;
      if (projectedHeight > opts.maxBatchHeight) {
        break;
      }
      group.push(next);
      accHeight = projectedHeight;
      prevIndex = nextIndex;
    }

    batches.push({
      panels: group,
      isBatched: group.length >= 2,
    });
    i += group.length;
  }

  return batches;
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

function stripDataUrlPrefix(base64OrDataUrl) {
  return String(base64OrDataUrl ?? '')
    .trim()
    .replace(/^data:[^;]+;base64,/i, '');
}

function isBlobLike(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof value.arrayBuffer === 'function' &&
      typeof value.type === 'string' &&
      typeof value.width !== 'number',
  );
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
  throw new Error('No Canvas implementation available for batch stitching');
}

async function encodeCanvasToJpegBase64(canvas, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return uint8ArrayToBase64(bytes);
  }
  if (typeof canvas.toDataURL === 'function') {
    return stripDataUrlPrefix(canvas.toDataURL('image/jpeg', quality));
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
  throw new Error('Batch target canvas does not support JPEG encoding');
}

function normalizeQuality(rawQuality) {
  const num = Number(rawQuality);
  if (!Number.isFinite(num)) return DEFAULT_SETTINGS.jpegQuality;
  const clamped = Math.min(
    SETTING_BOUNDS.maxJpegQuality,
    Math.max(SETTING_BOUNDS.minJpegQuality, num),
  );
  return Math.round(clamped * 100) / 100;
}

/**
 * Stitches 2-3 panels vertically with dark separator bars into a single JPEG
 * payload and records each panel's bounding segment for reverse coordinate mapping.
 */
export async function stitchPanelsForBatch(
  panelItems = [],
  {
    maxWidth = DEFAULT_SETTINGS.maxApiWidth,
    quality = DEFAULT_SETTINGS.jpegQuality,
    separatorHeight = DEFAULT_BATCH_OPTIONS.separatorHeight,
    detectBubbles = false,
    enhanceForOcr = false,
    advancedLocalDetector = false,
    canvasFactory,
    encoder,
  } = {},
) {
  if (!Array.isArray(panelItems) || panelItems.length === 0) {
    throw new TypeError('stitchPanelsForBatch requires a non-empty panelItems array');
  }

  const effectiveQuality = normalizeQuality(quality);
  const parsedMax = Number(maxWidth);
  const effectiveMaxWidth =
    Number.isFinite(parsedMax) && parsedMax > 0 ? Math.round(parsedMax) : DEFAULT_SETTINGS.maxApiWidth;
  const sepH = Math.max(4, Math.round(Number(separatorHeight) || DEFAULT_BATCH_OPTIONS.separatorHeight));

  const decodedItems = [];
  const tempBitmaps = [];

  try {
    for (let idx = 0; idx < panelItems.length; idx += 1) {
      const item = panelItems[idx];
      const panelIndex = Number.isInteger(item?.panelIndex)
        ? item.panelIndex
        : Number.isInteger(item?.index)
          ? item.index
          : idx;
      const rawInput = item?.imageInput ?? item;
      let drawable = rawInput;
      if (isBlobLike(rawInput)) {
        if (typeof globalThis.createImageBitmap !== 'function') {
          throw new Error('createImageBitmap is required to decode Blob inputs for batching');
        }
        const bmp = await globalThis.createImageBitmap(rawInput);
        tempBitmaps.push(bmp);
        drawable = bmp;
      }

      const origWidth = Number(drawable?.naturalWidth || drawable?.width || item?.width || 0);
      const origHeight = Number(drawable?.naturalHeight || drawable?.height || item?.height || 0);
      if (!Number.isFinite(origWidth) || origWidth <= 0 || !Number.isFinite(origHeight) || origHeight <= 0) {
        throw new RangeError(`Invalid panel dimensions for batch panel ${panelIndex}: ${origWidth}x${origHeight}`);
      }
      decodedItems.push({ panelIndex, drawable, origWidth, origHeight });
    }

    const batchWidth = Math.max(
      1,
      Math.min(effectiveMaxWidth, Math.max(...decodedItems.map((d) => Math.round(d.origWidth)))),
    );

    const segments = [];
    let yCursor = 0;
    for (let i = 0; i < decodedItems.length; i += 1) {
      const d = decodedItems[i];
      const scaledWidth = Math.max(1, Math.min(batchWidth, Math.round(d.origWidth)));
      const scaledHeight = Math.max(1, Math.round((d.origHeight / d.origWidth) * scaledWidth));
      const xOffset = Math.floor((batchWidth - scaledWidth) / 2);

      segments.push({
        panelIndex: d.panelIndex,
        drawable: d.drawable,
        xOffset,
        yOffset: yCursor,
        scaledWidth,
        scaledHeight,
        origWidth: Math.round(d.origWidth),
        origHeight: Math.round(d.origHeight),
      });

      yCursor += scaledHeight;
      if (i < decodedItems.length - 1) {
        yCursor += sepH;
      }
    }

    const totalHeight = Math.max(1, yCursor);
    const cleanSegments = segments.map(({ drawable: _ignored, ...meta }) => meta);

    if (typeof encoder === 'function') {
      const encoded = await encoder(segments, {
        width: batchWidth,
        height: totalHeight,
        quality: effectiveQuality,
        mimeType: 'image/jpeg',
      });
      const base64 =
        typeof encoded === 'string'
          ? stripDataUrlPrefix(encoded)
          : encoded instanceof Uint8Array
            ? uint8ArrayToBase64(encoded)
            : stripDataUrlPrefix(encoded?.base64 ?? '');
      return {
        base64,
        mimeType: 'image/jpeg',
        width: batchWidth,
        height: totalHeight,
        segments: cleanSegments,
        detectedBubbles: [],
      };
    }

    const canvas = createTargetCanvas(batchWidth, totalHeight, canvasFactory);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to acquire 2D context for batch stitching');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, batchWidth, totalHeight);
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      ctx.drawImage(
        seg.drawable,
        seg.xOffset,
        seg.yOffset,
        seg.scaledWidth,
        seg.scaledHeight,
      );
      if (i < segments.length - 1) {
        ctx.fillStyle = '#1f2937';
        ctx.fillRect(0, seg.yOffset + seg.scaledHeight, batchWidth, sepH);
      }
    }

    if (enhanceForOcr) {
      enhanceCanvasForOcr(canvas);
    }

    let detectedBubbles = [];
    if ((detectBubbles || advancedLocalDetector) && typeof ctx.getImageData === 'function') {
      try {
        const imgData = ctx.getImageData(0, 0, batchWidth, totalHeight);
        detectedBubbles = advancedLocalDetector
          ? detectTextRegionsAdvanced(imgData.data, batchWidth, totalHeight)
          : detectSpeechBubbles(imgData.data, batchWidth, totalHeight);
        if (detectedBubbles.length > 0) {
          annotateBubblesOnCanvas(canvas, detectedBubbles);
        }
      } catch {
        detectedBubbles = [];
      }
    }

    const base64 = await encodeCanvasToJpegBase64(canvas, effectiveQuality);
    return {
      base64,
      mimeType: 'image/jpeg',
      width: batchWidth,
      height: totalHeight,
      segments: cleanSegments,
      detectedBubbles,
    };
  } finally {
    for (const bmp of tempBitmaps) {
      if (bmp && typeof bmp.close === 'function') {
        bmp.close();
      }
    }
  }
}

function clamp01k(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(1000, Math.max(0, n));
}

/**
 * Unmaps stitched-image `0..1000` regions back to each panel's local `0..1000`
 * bounding boxes. Regions falling solely inside separator gaps are discarded.
 *
 * @returns {Map<number, Array<object>>}
 */
export function splitBatchRegionsToPanels(regions = [], batchMeta = {}) {
  const segments = Array.isArray(batchMeta?.segments) ? batchMeta.segments : [];
  const totalW = Number(batchMeta?.width || 0);
  const totalH = Number(batchMeta?.height || 0);
  const mapped = new Map();

  for (const seg of segments) {
    mapped.set(seg.panelIndex, []);
  }

  if (!Array.isArray(regions) || segments.length === 0 || totalW <= 0 || totalH <= 0) {
    return mapped;
  }

  for (const region of regions) {
    if (!region || typeof region !== 'object') continue;
    const rawBox = region.box ?? region.box_2d;
    if (!Array.isArray(rawBox) || rawBox.length !== 4) continue;

    const ymin = clamp01k(rawBox[0]);
    const xmin = clamp01k(rawBox[1]);
    const ymax = clamp01k(rawBox[2]);
    const xmax = clamp01k(rawBox[3]);
    if (ymin === null || xmin === null || ymax === null || xmax === null) continue;
    if (ymax <= ymin || xmax <= xmin) continue;

    const py0 = (ymin / 1000) * totalH;
    const px0 = (xmin / 1000) * totalW;
    const py1 = (ymax / 1000) * totalH;
    const px1 = (xmax / 1000) * totalW;

    let bestSeg = null;
    let bestOverlap = 0;
    for (const seg of segments) {
      const segTop = seg.yOffset;
      const segBottom = seg.yOffset + seg.scaledHeight;
      const overlap = Math.max(0, Math.min(py1, segBottom) - Math.max(py0, segTop));
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestSeg = seg;
      }
    }

    if (!bestSeg || bestOverlap <= 0) continue;

    const cy0 = Math.max(bestSeg.yOffset, Math.min(bestSeg.yOffset + bestSeg.scaledHeight, py0));
    const cy1 = Math.max(bestSeg.yOffset, Math.min(bestSeg.yOffset + bestSeg.scaledHeight, py1));
    const cx0 = Math.max(bestSeg.xOffset, Math.min(bestSeg.xOffset + bestSeg.scaledWidth, px0));
    const cx1 = Math.max(bestSeg.xOffset, Math.min(bestSeg.xOffset + bestSeg.scaledWidth, px1));

    const localYmin = Math.max(
      0,
      Math.min(1000, Math.round(((cy0 - bestSeg.yOffset) / bestSeg.scaledHeight) * 1000)),
    );
    const localYmax = Math.max(
      0,
      Math.min(1000, Math.round(((cy1 - bestSeg.yOffset) / bestSeg.scaledHeight) * 1000)),
    );
    const localXmin = Math.max(
      0,
      Math.min(1000, Math.round(((cx0 - bestSeg.xOffset) / bestSeg.scaledWidth) * 1000)),
    );
    const localXmax = Math.max(
      0,
      Math.min(1000, Math.round(((cx1 - bestSeg.xOffset) / bestSeg.scaledWidth) * 1000)),
    );

    if (localYmax <= localYmin || localXmax <= localXmin) continue;

    const cloned = { ...region, box: [localYmin, localXmin, localYmax, localXmax] };
    delete cloned.box_2d;
    mapped.get(bestSeg.panelIndex).push(cloned);
  }

  return mapped;
}
