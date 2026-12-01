/**
 * OCR Pre-Enhancement (P16):
 * Applies contrast stretching + unsharp/sharpen convolution ONLY to temporary
 * API-bound JPEG buffers so Lite Vision models read blurry/low-res panels better
 * without altering the displayed full-resolution artwork.
 */

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Applies linear contrast stretch around midpoint 128 followed by a 3x3
 * sharpening convolution on an RGBA buffer.
 *
 * @param {Uint8ClampedArray | Uint8Array} rgbaData
 * @param {number} width
 * @param {number} height
 * @param {{ contrast?: number, sharpenAmount?: number, inPlace?: boolean }} [options]
 * @returns {Uint8ClampedArray}
 */
export function applyOcrPreEnhancement(
  rgbaData,
  width,
  height,
  { contrast = 1.18, sharpenAmount = 0.55, inPlace = false } = {},
) {
  if (!rgbaData || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return rgbaData;
  }

  const totalPixels = Math.round(width) * Math.round(height);
  const w = Math.round(width);
  const h = Math.round(height);
  const c = Number.isFinite(contrast) ? Math.min(2.5, Math.max(0.5, contrast)) : 1.18;
  const a = Number.isFinite(sharpenAmount) ? Math.min(1.5, Math.max(0, sharpenAmount)) : 0.55;

  const contrasted = new Uint8ClampedArray(totalPixels * 4);
  for (let i = 0; i < totalPixels * 4; i += 4) {
    contrasted[i] = clampByte((rgbaData[i] - 128) * c + 128);
    contrasted[i + 1] = clampByte((rgbaData[i + 1] - 128) * c + 128);
    contrasted[i + 2] = clampByte((rgbaData[i + 2] - 128) * c + 128);
    contrasted[i + 3] = rgbaData[i + 3];
  }

  const target = inPlace && rgbaData instanceof Uint8ClampedArray
    ? rgbaData
    : new Uint8ClampedArray(contrasted);

  if (inPlace && target !== rgbaData) {
    target.set(contrasted);
  }

  if (w < 3 || h < 3 || a <= 0) {
    if (!inPlace) return contrasted;
    for (let i = 0; i < contrasted.length; i += 1) {
      rgbaData[i] = contrasted[i];
    }
    return rgbaData;
  }

  const centerWeight = 1 + 4 * a;
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      const idx = (row + x) * 4;
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1) {
        target[idx] = contrasted[idx];
        target[idx + 1] = contrasted[idx + 1];
        target[idx + 2] = contrasted[idx + 2];
        target[idx + 3] = contrasted[idx + 3];
        continue;
      }

      const up = ((y - 1) * w + x) * 4;
      const down = ((y + 1) * w + x) * 4;
      const left = idx - 4;
      const right = idx + 4;

      for (let ch = 0; ch < 3; ch += 1) {
        const sharpened =
          contrasted[idx + ch] * centerWeight -
          (contrasted[up + ch] + contrasted[down + ch] + contrasted[left + ch] + contrasted[right + ch]) * a;
        target[idx + ch] = clampByte(sharpened);
      }
      target[idx + 3] = contrasted[idx + 3];
    }
  }

  return target;
}

/**
 * Enhances a temporary API-bound canvas in place when `getImageData`/`putImageData`
 * are supported; leaves the canvas untouched on unsupported stubs.
 */
export function enhanceCanvasForOcr(canvas, options = {}) {
  if (!canvas) return false;
  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx || typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') {
    return false;
  }
  const w = Number(canvas.width) || 0;
  const h = Number(canvas.height) || 0;
  if (w <= 0 || h <= 0) return false;

  const imgData = ctx.getImageData(0, 0, w, h);
  if (!imgData?.data) return false;

  const enhanced = applyOcrPreEnhancement(imgData.data, w, h, {
    ...options,
    inPlace: true,
  });
  if (enhanced !== imgData.data) {
    imgData.data.set(enhanced);
  }
  ctx.putImageData(imgData, 0, 0);
  return true;
}
