/**
 * Perceptual Difference Hash (256-bit dHash, P32):
 * Computes a compact 17x16 -> 256-bit (64-hex-char) structural fingerprint of
 * an image so identical or re-compressed flashback/cross-domain panels reuse cached
 * Thai translations without duplicate Vision AI calls.
 */

export const DEFAULT_DHASH_MAX_DISTANCE = 8;

const GRID_W = 17;
const GRID_H = 16;
const SAMPLE_W = GRID_W * 8;
const SAMPLE_H = GRID_H * 8;

const NIBBLE_POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

function isBlobLike(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof value.arrayBuffer === 'function' &&
      typeof value.type === 'string' &&
      typeof value.width !== 'number',
  );
}

/**
 * Computes a 256-bit (64 lowercase hex chars) horizontal-gradient dHash from RGBA pixels
 * using cell-area averaging onto a 17x16 luminance grid.
 */
export function computeDHashFromRgba(rgbaData, width, height) {
  if (!rgbaData || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return '';
  }

  const w = Math.round(width);
  const h = Math.round(height);
  const grid = new Float64Array(GRID_W * GRID_H);

  for (let gy = 0; gy < GRID_H; gy += 1) {
    const sy0 = Math.floor((gy * h) / GRID_H);
    const sy1 = Math.max(sy0 + 1, Math.floor(((gy + 1) * h) / GRID_H));
    for (let gx = 0; gx < GRID_W; gx += 1) {
      const sx0 = Math.floor((gx * w) / GRID_W);
      const sx1 = Math.max(sx0 + 1, Math.floor(((gx + 1) * w) / GRID_W));
      const stepY = Math.max(1, Math.floor((sy1 - sy0) / 8));
      const stepX = Math.max(1, Math.floor((sx1 - sx0) / 8));

      let sum = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy += stepY) {
        const rowOff = sy * w;
        for (let sx = sx0; sx < sx1; sx += stepX) {
          const idx = (rowOff + sx) * 4;
          const lum =
            0.2126 * rgbaData[idx] +
            0.7152 * rgbaData[idx + 1] +
            0.0722 * rgbaData[idx + 2];
          sum += lum;
          count += 1;
        }
      }
      grid[gy * GRID_W + gx] = count > 0 ? sum / count : 0;
    }
  }

  let hex = '';
  let nibble = 0;
  let bitPos = 0;

  for (let gy = 0; gy < GRID_H; gy += 1) {
    const row = gy * GRID_W;
    for (let gx = 0; gx < GRID_W - 1; gx += 1) {
      const bit = grid[row + gx] < grid[row + gx + 1] ? 1 : 0;
      nibble = (nibble << 1) | bit;
      bitPos += 1;
      if (bitPos === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bitPos = 0;
      }
    }
  }

  return hex;
}

/**
 * Draws an image/ImageBitmap/Canvas/Blob onto a 136x128 sampling canvas and computes
 * its area-averaged 256-bit dHash so fine comic borders & lettering strokes aren't dropped.
 */
export async function computeDHashFromImage(drawableOrBlob, { canvasFactory } = {}) {
  if (!drawableOrBlob) return '';

  let drawable = drawableOrBlob;
  let tempBitmap = null;

  try {
    if (isBlobLike(drawableOrBlob)) {
      if (typeof globalThis.createImageBitmap !== 'function') {
        return '';
      }
      tempBitmap = await globalThis.createImageBitmap(drawableOrBlob);
      drawable = tempBitmap;
    }

    let canvas = null;
    if (typeof canvasFactory === 'function') {
      canvas = canvasFactory(SAMPLE_W, SAMPLE_H);
    } else if (typeof globalThis.document?.createElement === 'function') {
      canvas = globalThis.document.createElement('canvas');
      canvas.width = SAMPLE_W;
      canvas.height = SAMPLE_H;
    } else if (typeof globalThis.OffscreenCanvas === 'function') {
      canvas = new globalThis.OffscreenCanvas(SAMPLE_W, SAMPLE_H);
    }
    if (!canvas) return '';

    if (canvas.width !== SAMPLE_W) canvas.width = SAMPLE_W;
    if (canvas.height !== SAMPLE_H) canvas.height = SAMPLE_H;
    const ctx =
      typeof canvas.getContext === 'function'
        ? canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d')
        : null;
    if (!ctx || typeof ctx.getImageData !== 'function') return '';

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, SAMPLE_W, SAMPLE_H);
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'low';
    }
    ctx.drawImage(drawable, 0, 0, SAMPLE_W, SAMPLE_H);
    const imgData = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H);
    return imgData?.data ? computeDHashFromRgba(imgData.data, SAMPLE_W, SAMPLE_H) : '';
  } catch {
    return '';
  } finally {
    if (tempBitmap && typeof tempBitmap.close === 'function') {
      tempBitmap.close();
    }
  }
}

export function hammingDistanceHex(hashA, hashB) {
  if (typeof hashA !== 'string' || typeof hashB !== 'string') {
    return Number.POSITIVE_INFINITY;
  }
  const a = hashA.trim().toLowerCase();
  const b = hashB.trim().toLowerCase();
  if (!a || a.length !== b.length) {
    return Number.POSITIVE_INFINITY;
  }

  let dist = 0;
  for (let i = 0; i < a.length; i += 1) {
    const na = Number.parseInt(a[i], 16);
    const nb = Number.parseInt(b[i], 16);
    if (!Number.isInteger(na) || !Number.isInteger(nb)) {
      return Number.POSITIVE_INFINITY;
    }
    dist += NIBBLE_POPCOUNT[na ^ nb];
  }
  return dist;
}

export function isDegenerateDHash(hash) {
  if (typeof hash !== 'string') return true;
  const clean = hash.trim().toLowerCase();
  if (!/^[0-9a-f]{16,}$/.test(clean)) return true;

  let ones = 0;
  for (let i = 0; i < clean.length; i += 1) {
    ones += NIBBLE_POPCOUNT[Number.parseInt(clean[i], 16)];
  }
  const totalBits = clean.length * 4;
  if (totalBits >= 256) {
    return ones < 12 || ones > totalBits - 12;
  }
  return ones < 4 || ones > totalBits - 4;
}
