/**
 * Pre-API Filtering (P5):
 * Skips obvious scanlation credit/recruitment banners by URL pattern or
 * images lacking speech bubbles / sharp text strokes before calling Vision AI.
 */

import { detectSpeechBubbles } from '../render/bubbleDetector.js';

const CREDIT_BANNER_PATTERNS = [
  { name: 'credit', regex: /(?:^|[\W_])credits?(?:$|[\W_])/i },
  { name: 'discord', regex: /(?:^|[\W_])discord(?:$|[\W_])/i },
  { name: 'patreon', regex: /(?:^|[\W_])patreon(?:$|[\W_])/i },
  { name: 'kofi', regex: /(?:^|[\W_])ko-?fi(?:$|[\W_])/i },
  { name: 'recruit', regex: /(?:^|[\W_])recruit(?:ment|ing|s)?(?:$|[\W_])/i },
  { name: 'join_us', regex: /(?:^|[\W_])join[-_]?us(?:$|[\W_])/i },
  { name: 'support_us', regex: /(?:^|[\W_])support[-_]?us(?:$|[\W_])/i },
  { name: 'donate', regex: /(?:^|[\W_])donate(?:$|[\W_])/i },
  { name: 'promo', regex: /(?:^|[\W_])promo(?:$|[\W_])/i },
  { name: 'watermark', regex: /(?:^|[\W_])watermark(?:$|[\W_])/i },
  { name: 'banner', regex: /(?:^|[\W_])banner(?:$|[\W_])/i },
  { name: 'endcard', regex: /(?:^|[\W_])end[-_]?cards?(?:$|[\W_])/i },
  { name: 'notice_page', regex: /(?:^|[\W_])notice[-_]?page(?:$|[\W_])/i },
  { name: 'thanks_for_reading', regex: /thanks[-_]?for[-_]?reading/i },
];

/**
 * Checks whether an image URL path/filename looks like a scanlation credit
 * card, recruitment banner, or donation promo rather than a comic story panel.
 *
 * @param {string} url
 * @returns {{ matched: boolean, reason: string }}
 */
export function isCreditOrBannerUrl(url) {
  if (typeof url !== 'string' || !url.trim()) {
    return { matched: false, reason: '' };
  }

  let target = url.trim();
  if (!/^data:/i.test(target)) {
    try {
      const parsed = new URL(target, 'https://example.invalid');
      target = parsed.pathname || target;
    } catch {
      target = target.split(/[?#]/)[0];
    }
  } else {
    return { matched: false, reason: '' };
  }

  const normalized = target.replace(/\.[a-z0-9]{2,5}$/i, '');
  for (const rule of CREDIT_BANNER_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return { matched: true, reason: rule.name };
    }
  }
  return { matched: false, reason: '' };
}

/**
 * Analyzes an RGBA buffer for speech bubbles or crisp high-contrast stroke edges
 * characteristic of lettering/text.
 *
 * @param {Uint8ClampedArray | Uint8Array} rgbaData
 * @param {number} width
 * @param {number} height
 * @param {{ maxWorkWidth?: number, edgeThreshold?: number }} [options]
 */
export function analyzeImageForTextSignal(rgbaData, width, height, options = {}) {
  if (!rgbaData || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {
      hasTextSignal: true,
      reason: 'invalid_input',
      bubbleCount: 0,
      edgeRatio: 0,
      lumStdDev: 0,
    };
  }

  const bubbles = detectSpeechBubbles(rgbaData, width, height, {
    maxWorkWidth: 240,
    maxBubbles: 10,
  });
  if (bubbles.length > 0) {
    return {
      hasTextSignal: true,
      reason: 'speech_bubbles',
      bubbleCount: bubbles.length,
      edgeRatio: 1,
      lumStdDev: 255,
    };
  }

  const maxWorkWidth = Math.max(64, Math.round(options.maxWorkWidth ?? 240));
  const edgeThreshold = Math.max(20, Math.round(options.edgeThreshold ?? 55));
  const scale = width > maxWorkWidth ? maxWorkWidth / width : 1;
  const workW = Math.max(2, Math.round(width * scale));
  const workH = Math.max(2, Math.round(height * scale));
  const totalPixels = workW * workH;
  const lum = new Float32Array(totalPixels);

  let sum = 0;
  let sumSq = 0;

  for (let wy = 0; wy < workH; wy += 1) {
    const sy = Math.min(height - 1, Math.floor(((wy + 0.5) * height) / workH));
    const srcRow = sy * width;
    const dstRow = wy * workW;
    for (let wx = 0; wx < workW; wx += 1) {
      const sx = Math.min(width - 1, Math.floor(((wx + 0.5) * width) / workW));
      const idx = (srcRow + sx) * 4;
      const yVal =
        0.2126 * rgbaData[idx] +
        0.7152 * rgbaData[idx + 1] +
        0.0722 * rgbaData[idx + 2];
      lum[dstRow + wx] = yVal;
      sum += yVal;
      sumSq += yVal * yVal;
    }
  }

  const mean = sum / totalPixels;
  const variance = Math.max(0, sumSq / totalPixels - mean * mean);
  const lumStdDev = Math.sqrt(variance);

  let sharpEdges = 0;
  const edgePairs = (workW - 1) * (workH - 1);
  for (let wy = 0; wy < workH - 1; wy += 1) {
    const row = wy * workW;
    const nextRow = (wy + 1) * workW;
    for (let wx = 0; wx < workW - 1; wx += 1) {
      const cur = lum[row + wx];
      const right = lum[row + wx + 1];
      const down = lum[nextRow + wx];
      if (Math.abs(cur - right) >= edgeThreshold || Math.abs(cur - down) >= edgeThreshold) {
        sharpEdges += 1;
      }
    }
  }

  const edgeRatio = edgePairs > 0 ? sharpEdges / edgePairs : 0;
  if (edgeRatio < 0.0025 || (lumStdDev < 8 && edgeRatio < 0.004)) {
    return {
      hasTextSignal: false,
      reason: 'no_text_signal',
      bubbleCount: 0,
      edgeRatio,
      lumStdDev,
    };
  }

  return {
    hasTextSignal: true,
    reason: 'stroke_edges',
    bubbleCount: 0,
    edgeRatio,
    lumStdDev,
  };
}

/**
 * Runs complete Pre-API filtering combining URL banner check + pixel text signal.
 */
export function evaluatePreApiFilter({ src = '', rgbaData = null, width = 0, height = 0 } = {}) {
  const urlCheck = isCreditOrBannerUrl(src);
  if (urlCheck.matched) {
    return {
      skip: true,
      reason: 'credit_banner_url',
      detail: urlCheck,
    };
  }

  if (rgbaData && Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    const signal = analyzeImageForTextSignal(rgbaData, width, height);
    if (!signal.hasTextSignal) {
      return {
        skip: true,
        reason: 'no_text_signal',
        detail: signal,
      };
    }
  }

  return {
    skip: false,
    reason: '',
    detail: null,
  };
}
