/**
 * Advanced In-Browser Manga Text Detector (P24):
 * Zero-CDN local detector extending `detectSpeechBubbles` to locate:
 *   1. Light enclosed speech bubbles (`light_bubble`)
 *   2. Dark / inverted speech bubbles (`dark_bubble`)
 *   3. Borderless floating text over gradients / complex art (`floating_text`)
 * Also supports registering an offline local ONNX / WebGPU detector backend.
 */

import { STORAGE_KEYS } from '../shared/constants.js';
import { resolveStorageArea } from '../shared/storage.js';
import { detectSpeechBubbles } from './bubbleDetector.js';

let customOnnxBackend = null;

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

function computeBoxIoU(boxA, boxB) {
  if (!Array.isArray(boxA) || !Array.isArray(boxB) || boxA.length !== 4 || boxB.length !== 4) {
    return 0;
  }
  const y0 = Math.max(boxA[0], boxB[0]);
  const x0 = Math.max(boxA[1], boxB[1]);
  const y1 = Math.min(boxA[2], boxB[2]);
  const x1 = Math.min(boxA[3], boxB[3]);
  const interW = Math.max(0, x1 - x0);
  const interH = Math.max(0, y1 - y0);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const areaA = Math.max(0, boxA[2] - boxA[0]) * Math.max(0, boxA[3] - boxA[1]);
  const areaB = Math.max(0, boxB[2] - boxB[0]) * Math.max(0, boxB[3] - boxB[1]);
  const unionArea = areaA + areaB - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

function computeBoxContainment(boxA, boxB) {
  if (!Array.isArray(boxA) || !Array.isArray(boxB) || boxA.length !== 4 || boxB.length !== 4) {
    return 0;
  }
  const y0 = Math.max(boxA[0], boxB[0]);
  const x0 = Math.max(boxA[1], boxB[1]);
  const y1 = Math.min(boxA[2], boxB[2]);
  const x1 = Math.min(boxA[3], boxB[3]);
  const interW = Math.max(0, x1 - x0);
  const interH = Math.max(0, y1 - y0);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const areaA = Math.max(0, boxA[2] - boxA[0]) * Math.max(0, boxA[3] - boxA[1]);
  const areaB = Math.max(0, boxB[2] - boxB[0]) * Math.max(0, boxB[3] - boxB[1]);
  const minArea = Math.min(areaA, areaB);
  return minArea > 0 ? interArea / minArea : 0;
}

export function probeWebGpuSupport() {
  return typeof globalThis.navigator !== 'undefined' && Boolean(globalThis.navigator?.gpu);
}

export function registerOnnxDetectorBackend(backendFn) {
  customOnnxBackend = typeof backendFn === 'function' ? backendFn : null;
}

export function clearOnnxDetectorBackend() {
  customOnnxBackend = null;
}

export async function saveLocalOnnxModelMeta(meta = {}, storageArea) {
  const area = resolveStorageArea(storageArea);
  const normalized = {
    name: typeof meta?.name === 'string' ? meta.name.trim() : '',
    sizeBytes: Number.isFinite(meta?.sizeBytes) && meta.sizeBytes > 0 ? Math.round(meta.sizeBytes) : 0,
    updatedAt: Number.isFinite(meta?.updatedAt) ? Math.round(meta.updatedAt) : Date.now(),
  };
  await Promise.resolve(area.set({ [STORAGE_KEYS.LOCAL_DETECTOR_META]: normalized }));
  return normalized;
}

export async function getLocalDetectorStatus(storageArea) {
  const webgpuAvailable = probeWebGpuSupport();
  const onnxRuntimeAvailable = Boolean(globalThis.ort?.InferenceSession);
  const customBackendRegistered = typeof customOnnxBackend === 'function';
  let meta = { name: '', sizeBytes: 0, updatedAt: 0 };

  try {
    const area = resolveStorageArea(storageArea);
    const stored = await Promise.resolve(area.get(STORAGE_KEYS.LOCAL_DETECTOR_META));
    if (stored?.[STORAGE_KEYS.LOCAL_DETECTOR_META]) {
      meta = stored[STORAGE_KEYS.LOCAL_DETECTOR_META];
    }
  } catch {
    // Ignore storage read errors
  }

  let activeBackend = 'local-stroke-js';
  if (customBackendRegistered || (onnxRuntimeAvailable && meta.name)) {
    activeBackend = webgpuAvailable ? 'onnx-webgpu' : 'onnx-wasm';
  }

  return {
    webgpuAvailable,
    onnxRuntimeAvailable,
    customBackendRegistered,
    customModelName: meta.name || '',
    customModelSizeBytes: meta.sizeBytes || 0,
    activeBackend,
  };
}

/**
 * Detects dark enclosed speech bubbles (white/bright text on dark bubble fill)
 * and borderless floating text regions via local contrast enhancement.
 */
export function detectDarkBubblesAndFloatingText(rgbaData, width, height, options = {}) {
  if (!rgbaData || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return [];
  }

  const maxWorkWidth = Math.max(80, Math.round(options.maxWorkWidth ?? 320));
  const scale = width > maxWorkWidth ? maxWorkWidth / width : 1;
  const workW = Math.max(1, Math.round(width * scale));
  const workH = Math.max(1, Math.round(height * scale));
  const totalPixels = workW * workH;

  const lum = new Float32Array(totalPixels);
  const isDarkBg = new Uint8Array(totalPixels);
  const isBrightInk = new Uint8Array(totalPixels);

  for (let wy = 0; wy < workH; wy += 1) {
    const sy = Math.min(height - 1, Math.floor(((wy + 0.5) * height) / workH));
    const srcRow = sy * width;
    const dstRow = wy * workW;
    for (let wx = 0; wx < workW; wx += 1) {
      const sx = Math.min(width - 1, Math.floor(((wx + 0.5) * width) / workW));
      const idx = (srcRow + sx) * 4;
      const r = rgbaData[idx];
      const g = rgbaData[idx + 1];
      const b = rgbaData[idx + 2];
      const yVal = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const wIdx = dstRow + wx;
      lum[wIdx] = yVal;
      if (yVal <= 68 && sat <= 45) {
        isDarkBg[wIdx] = 1;
      } else if (yVal >= 185) {
        isBrightInk[wIdx] = 1;
      }
    }
  }

  const results = [];

  // Pass 1: Dark / inverted speech bubbles (dark fill + interior bright text strokes)
  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  const rowMinX = new Int32Array(workH);
  const rowMaxX = new Int32Array(workH);
  const colMinY = new Int32Array(workW);
  const colMaxY = new Int32Array(workW);

  for (let startIdx = 0; startIdx < totalPixels; startIdx += 1) {
    if (!isDarkBg[startIdx] || visited[startIdx]) continue;

    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = startIdx;
    visited[startIdx] = 1;

    let minX = workW;
    let maxX = -1;
    let minY = workH;
    let maxY = -1;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const cx = cur % workW;
      const cy = (cur - cx) / workW;

      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      if (cx > 0 && isDarkBg[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1;
        queue[qTail++] = cur - 1;
      }
      if (cx + 1 < workW && isDarkBg[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1;
        queue[qTail++] = cur + 1;
      }
      if (cy > 0 && isDarkBg[cur - workW] && !visited[cur - workW]) {
        visited[cur - workW] = 1;
        queue[qTail++] = cur - workW;
      }
      if (cy + 1 < workH && isDarkBg[cur + workW] && !visited[cur + workW]) {
        visited[cur + workW] = 1;
        queue[qTail++] = cur + workW;
      }
    }

    const pixelCount = qTail;
    const compW = maxX - minX + 1;
    const compH = maxY - minY + 1;
    if (pixelCount < 160 || compW < 26 || compH < 16) continue;
    if (compW >= workW * 0.94 && (minX === 0 || maxX === workW - 1)) continue;

    for (let y = minY; y <= maxY; y += 1) {
      rowMinX[y] = workW;
      rowMaxX[y] = -1;
    }
    for (let x = minX; x <= maxX; x += 1) {
      colMinY[x] = workH;
      colMaxY[x] = -1;
    }
    for (let i = 0; i < pixelCount; i += 1) {
      const p = queue[i];
      const px = p % workW;
      const py = (p - px) / workW;
      if (px < rowMinX[py]) rowMinX[py] = px;
      if (px > rowMaxX[py]) rowMaxX[py] = px;
      if (py < colMinY[px]) colMinY[px] = py;
      if (py > colMaxY[px]) colMaxY[px] = py;
    }

    let inkPixels = 0;
    let tMinX = workW;
    let tMaxX = -1;
    let tMinY = workH;
    let tMaxY = -1;
    const inkMask = new Uint8Array(compW * compH);

    for (let py = minY + 3; py <= maxY - 3; py += 1) {
      const leftBound = rowMinX[py] + 2;
      const rightBound = rowMaxX[py] - 2;
      if (rightBound <= leftBound) continue;
      const rowOff = py * workW;
      const localRowOff = (py - minY) * compW;
      for (let px = leftBound + 1; px < rightBound; px += 1) {
        if (!isBrightInk[rowOff + px]) continue;
        if (py <= colMinY[px] + 2 || py >= colMaxY[px] - 2) continue;

        inkMask[localRowOff + (px - minX)] = 1;
        inkPixels += 1;
        if (px < tMinX) tMinX = px;
        if (px > tMaxX) tMaxX = px;
        if (py < tMinY) tMinY = py;
        if (py > tMaxY) tMaxY = py;
      }
    }

    if (inkPixels < 14) continue;
    const textW = tMaxX - tMinX + 1;
    const textH = tMaxY - tMinY + 1;
    const inkRatio = inkPixels / pixelCount;
    if (textW < 8 || textH < 5 || inkRatio < 0.002 || inkRatio > 0.78) continue;

    const padX = 5;
    const padY = 4;
    const bx0 = clamp(tMinX - padX, minX, tMinX);
    const bx1 = clamp(tMaxX + padX + 1, tMaxX + 1, maxX + 1);
    const by0 = clamp(tMinY - padY, minY, tMinY);
    const by1 = clamp(tMaxY + padY + 1, tMaxY + 1, maxY + 1);
    if (bx1 <= bx0 || by1 <= by0) continue;

    const box = [
      clamp(Math.round((by0 / workH) * 1000), 0, 1000),
      clamp(Math.round((bx0 / workW) * 1000), 0, 1000),
      clamp(Math.round((by1 / workH) * 1000), 0, 1000),
      clamp(Math.round((bx1 / workW) * 1000), 0, 1000),
    ];
    if (box[2] > box[0] && box[3] > box[1]) {
      results.push({ box, kind: 'dark_bubble', confidence: 0.85 });
    }
  }

  // Pass 2: Borderless floating text via crisp 1px/2px stroke-edge detection
  const strokeMask = new Uint8Array(totalPixels);
  for (let y = 0; y < workH; y += 1) {
    const rOff = y * workW;
    const hasD1 = y + 1 < workH;
    const hasD2 = y + 2 < workH;
    for (let x = 0; x < workW; x += 1) {
      const i = rOff + x;
      const cur = lum[i];
      if (
        (x + 1 < workW && Math.abs(cur - lum[i + 1]) >= 45) ||
        (hasD1 && Math.abs(cur - lum[i + workW]) >= 45) ||
        (x + 2 < workW && Math.abs(cur - lum[i + 2]) >= 52) ||
        (hasD2 && Math.abs(cur - lum[i + workW * 2]) >= 52)
      ) {
        strokeMask[i] = 1;
      }
    }
  }

  const rx = 8;
  const ry = 4;
  const hDil = new Uint8Array(totalPixels);
  const dilated = new Uint8Array(totalPixels);

  for (let y = 0; y < workH; y += 1) {
    const rOff = y * workW;
    let count = 0;
    const initEnd = Math.min(workW, rx);
    for (let k = 0; k < initEnd; k += 1) count += strokeMask[rOff + k];
    for (let x = 0; x < workW; x += 1) {
      if (x + rx < workW) count += strokeMask[rOff + x + rx];
      if (count > 0) hDil[rOff + x] = 1;
      if (x - rx >= 0) count -= strokeMask[rOff + x - rx];
    }
  }

  for (let x = 0; x < workW; x += 1) {
    let count = 0;
    const initEnd = Math.min(workH, ry);
    for (let k = 0; k < initEnd; k += 1) count += hDil[k * workW + x];
    for (let y = 0; y < workH; y += 1) {
      if (y + ry < workH) count += hDil[(y + ry) * workW + x];
      if (count > 0) dilated[y * workW + x] = 1;
      if (y - ry >= 0) count -= hDil[(y - ry) * workW + x];
    }
  }

  const fVisited = new Uint8Array(totalPixels);
  for (let start = 0; start < totalPixels; start += 1) {
    if (!dilated[start] || fVisited[start]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    fVisited[start] = 1;

    let cMinX = workW;
    let cMaxX = -1;
    let cMinY = workH;
    let cMaxY = -1;
    let cInk = 0;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % workW;
      const cy = (cur - cx) / workW;

      if (strokeMask[cur]) {
        cInk += 1;
        if (cx < cMinX) cMinX = cx;
        if (cx > cMaxX) cMaxX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cy > cMaxY) cMaxY = cy;
      }

      if (cx > 0 && dilated[cur - 1] && !fVisited[cur - 1]) {
        fVisited[cur - 1] = 1;
        queue[tail++] = cur - 1;
      }
      if (cx + 1 < workW && dilated[cur + 1] && !fVisited[cur + 1]) {
        fVisited[cur + 1] = 1;
        queue[tail++] = cur + 1;
      }
      if (cy > 0 && dilated[cur - workW] && !fVisited[cur - workW]) {
        fVisited[cur - workW] = 1;
        queue[tail++] = cur - workW;
      }
      if (cy + 1 < workH && dilated[cur + workW] && !fVisited[cur + workW]) {
        fVisited[cur + workW] = 1;
        queue[tail++] = cur + workW;
      }
    }

    if (cInk < 16 || cMaxX < cMinX || cMaxY < cMinY) continue;
    const bw = cMaxX - cMinX + 1;
    const bh = cMaxY - cMinY + 1;
    if (bw < 14 || bh < 6 || bw > workW * 0.92 || bh > workH * 0.45) continue;
    const strokeFill = cInk / (bw * bh);
    if (strokeFill < 0.06 || strokeFill > 0.72) continue;

    const padX = 5;
    const padY = 4;
    const bx0 = clamp(cMinX - padX, 0, workW - 1);
    const bx1 = clamp(cMaxX + padX + 1, 1, workW);
    const by0 = clamp(cMinY - padY, 0, workH - 1);
    const by1 = clamp(cMaxY + padY + 1, 1, workH);

    const box = [
      clamp(Math.round((by0 / workH) * 1000), 0, 1000),
      clamp(Math.round((bx0 / workW) * 1000), 0, 1000),
      clamp(Math.round((by1 / workH) * 1000), 0, 1000),
      clamp(Math.round((bx1 / workW) * 1000), 0, 1000),
    ];
    if (box[2] > box[0] && box[3] > box[1]) {
      results.push({ box, kind: 'floating_text', confidence: 0.75 });
    }
  }

  return results;
}

const KIND_PRIORITY = Object.freeze({
  onnx: 4,
  light_bubble: 3,
  dark_bubble: 2,
  floating_text: 1,
});

/**
 * Combined advanced text detector: optional local ONNX backend -> enclosed
 * light bubbles -> dark bubbles + borderless floating text -> deduplicated
 * and numbered in comic reading order.
 */
export function detectTextRegionsAdvanced(rgbaData, width, height, options = {}) {
  if (!rgbaData || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return [];
  }

  const maxBubbles = Math.max(1, Math.round(options.maxBubbles ?? 24));
  const candidates = [];

  const backend = typeof options.onnxBackend === 'function' ? options.onnxBackend : customOnnxBackend;
  if (typeof backend === 'function') {
    try {
      const customBoxes = backend(rgbaData, width, height, options);
      if (Array.isArray(customBoxes)) {
        for (const item of customBoxes) {
          if (!item || !Array.isArray(item.box) || item.box.length !== 4) continue;
          candidates.push({
            box: [...item.box],
            kind: item.kind || 'floating_text',
            confidence: Number.isFinite(item.confidence) ? item.confidence : 0.9,
            backend: item.backend || (probeWebGpuSupport() ? 'onnx-webgpu' : 'onnx-wasm'),
            priority: KIND_PRIORITY.onnx,
          });
        }
      }
    } catch {
      // Fall back silently to built-in JS detectors
    }
  }

  const lightBubbles = detectSpeechBubbles(rgbaData, width, height, {
    maxWorkWidth: options.maxWorkWidth ?? 320,
    maxBubbles,
  });
  for (const b of lightBubbles) {
    candidates.push({
      box: [...b.box],
      kind: 'light_bubble',
      confidence: 0.92,
      backend: 'local-stroke-js',
      priority: KIND_PRIORITY.light_bubble,
    });
  }

  const extraRegions = detectDarkBubblesAndFloatingText(rgbaData, width, height, options);
  for (const item of extraRegions) {
    candidates.push({
      box: [...item.box],
      kind: item.kind,
      confidence: item.confidence,
      backend: 'local-stroke-js',
      priority: KIND_PRIORITY[item.kind] || 1,
    });
  }

  // Prefer higher-priority / higher-confidence candidates and deduplicate overlaps
  candidates.sort((a, b) => b.priority - a.priority || b.confidence - a.confidence);
  const kept = [];
  for (const cand of candidates) {
    let overlaps = false;
    for (const existing of kept) {
      if (
        computeBoxIoU(existing.box, cand.box) >= 0.35 ||
        computeBoxContainment(existing.box, cand.box) >= 0.72
      ) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) {
      kept.push(cand);
    }
  }

  kept.sort((a, b) => {
    const cyA = (a.box[0] + a.box[2]) * 0.5;
    const cyB = (b.box[0] + b.box[2]) * 0.5;
    if (Math.abs(cyA - cyB) <= 40) {
      return a.box[1] - b.box[1] || a.box[0] - b.box[0];
    }
    return a.box[0] - b.box[0] || a.box[1] - b.box[1];
  });

  return kept.slice(0, maxBubbles).map((item, idx) => ({
    id: idx + 1,
    box: item.box,
    kind: item.kind,
    confidence: item.confidence,
    backend: item.backend,
  }));
}
