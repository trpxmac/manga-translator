/**
 * Smart Thai word/grapheme segmentation, line wrapping, and ink-bounds fitting
 * using `Intl.Segmenter('th', ...)` and Canvas `TextMetrics` ascender/descender bounds.
 */

const WORD_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('th', { granularity: 'word' })
    : null;

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('th', { granularity: 'grapheme' })
    : null;

const TRAILING_PUNCT_RE = /^[!?.,:;ๆฯ)\]”’'"…»]+$/;
const COMBINING_CLUSTER_RE = /\P{M}\p{M}*/gu;

/**
 * Segments Thai text into word tokens while keeping trailing punctuation attached
 * to the preceding non-whitespace token so punctuation never orphans at line start.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function segmentThaiWords(text) {
  if (typeof text !== 'string' || text.length === 0) return [];

  const rawTokens = WORD_SEGMENTER
    ? Array.from(WORD_SEGMENTER.segment(text), (s) => s.segment)
    : text.split(/(\s+)/).filter(Boolean);

  const merged = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const token = rawTokens[i];
    if (!token) continue;

    if (TRAILING_PUNCT_RE.test(token) && merged.length > 0 && !/^\s+$/.test(merged[merged.length - 1])) {
      merged[merged.length - 1] += token;
    } else {
      merged.push(token);
    }
  }

  return merged;
}

/**
 * Segments a string into indivisible grapheme clusters so Thai combining
 * vowels and tone marks never detach from their base consonant.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function segmentThaiGraphemes(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  if (GRAPHEME_SEGMENTER) {
    return Array.from(GRAPHEME_SEGMENTER.segment(text), (s) => s.segment);
  }
  const matches = text.match(COMBINING_CLUSTER_RE);
  return matches ? matches : Array.from(text);
}

/**
 * Wraps Thai text into lines that fit within `maxWidth`, respecting explicit
 * newlines, word boundaries, and grapheme-cluster fallback for oversized tokens.
 *
 * @param {{ text: string, maxWidth: number, measureFn: (str: string) => number }} options
 * @returns {string[]}
 */
export function wrapThaiLines({ text, maxWidth, measureFn }) {
  if (typeof text !== 'string') return [];
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const limit = Math.max(1, Number.isFinite(maxWidth) ? maxWidth : 1);
  const measure = typeof measureFn === 'function' ? measureFn : (s) => s.length * 10;

  const paragraphs = normalized.split('\n');
  const lines = [];

  for (let p = 0; p < paragraphs.length; p += 1) {
    const para = paragraphs[p].trim();
    if (!para) {
      if (lines.length > 0) {
        lines.push('');
      }
      continue;
    }

    const tokens = segmentThaiWords(para);
    let currentLine = '';
    let pendingSpace = '';

    for (let t = 0; t < tokens.length; t += 1) {
      const token = tokens[t];
      if (/^\s+$/.test(token)) {
        if (currentLine.length > 0) {
          pendingSpace = ' ';
        }
        continue;
      }

      const candidate = currentLine ? `${currentLine}${pendingSpace}${token}` : token;
      if (measure(candidate) <= limit) {
        currentLine = candidate;
        pendingSpace = '';
        continue;
      }

      if (currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = '';
        pendingSpace = '';
      }

      if (measure(token) <= limit) {
        currentLine = token;
      } else {
        // Token exceeds maxWidth on its own: wrap on grapheme clusters
        const graphemes = segmentThaiGraphemes(token);
        let chunk = '';
        for (let g = 0; g < graphemes.length; g += 1) {
          const cluster = graphemes[g];
          const nextChunk = chunk + cluster;
          if (!chunk || measure(nextChunk) <= limit) {
            chunk = nextChunk;
          } else {
            lines.push(chunk);
            chunk = cluster;
          }
        }
        if (chunk) {
          currentLine = chunk;
        }
      }
    }

    if (currentLine.length > 0) {
      lines.push(currentLine);
    }
  }

  return lines;
}

function normalizePadding(padding, boxWidth, boxHeight, strokePad) {
  if (typeof padding === 'number' && Number.isFinite(padding)) {
    const p = Math.max(0, padding);
    return { x: p, y: p };
  }
  if (padding && typeof padding === 'object') {
    return {
      x: Math.max(0, Number(padding.x) || 0),
      y: Math.max(0, Number(padding.y) || 0),
    };
  }
  const minSide = Math.min(boxWidth, boxHeight);
  const basePad = Math.round(minSide * 0.05);
  const reqPad = Math.max(4, basePad, strokePad + 2);
  return {
    x: Math.min(Math.max(2, Math.floor(boxWidth / 4)), reqPad),
    y: Math.min(Math.max(2, Math.floor(boxHeight / 4)), reqPad),
  };
}

function measureLineInk(str, fontString, fontSize, measureTextFn) {
  const m = measureTextFn(str, fontString) || {};
  const width = Number.isFinite(m.width) ? m.width : str.length * fontSize * 0.55;
  const left = Number.isFinite(m.actualBoundingBoxLeft) ? m.actualBoundingBoxLeft : 0;
  const right = Number.isFinite(m.actualBoundingBoxRight) ? m.actualBoundingBoxRight : width;
  // When textAlign='center' is active on ctx, actualBoundingBoxLeft/Right are symmetric offsets from center
  const centerSpan = Math.max(left, right) * 2;
  const boxSpan = left + right;
  const effectiveWidth = Math.max(width, boxSpan, Number.isFinite(m.actualBoundingBoxLeft) && Number.isFinite(m.actualBoundingBoxRight) && left > 0 ? centerSpan : 0);

  const ascent = Math.max(
    Number.isFinite(m.actualBoundingBoxAscent) ? m.actualBoundingBoxAscent : fontSize * 0.92,
    fontSize * 0.85,
  );
  const descent = Math.max(
    Number.isFinite(m.actualBoundingBoxDescent) ? m.actualBoundingBoxDescent : fontSize * 0.3,
    fontSize * 0.25,
  );

  return {
    text: str,
    width,
    effectiveWidth,
    ascent,
    descent,
  };
}

/**
 * Evaluates layout and exact ink bounds for Thai text at a given `fontSize` inside `(boxWidth, boxHeight)`.
 */
function evaluateAtFontSize({
  text,
  fontSize,
  boxWidth,
  boxHeight,
  fontWeight,
  fontFamily,
  measureTextFn,
  padding,
  strokeWidth,
  isComplex,
}) {
  const fontString = `${fontWeight} ${fontSize}px "${fontFamily}", sans-serif`;
  const effStrokeWidth = strokeWidth ?? Math.max(2, Math.min(6, Math.round(fontSize * 0.16)));
  const shadowPad = isComplex ? 3 : 1;
  const strokePad = Math.ceil(effStrokeWidth / 2) + shadowPad;
  const pad = normalizePadding(padding, boxWidth, boxHeight, strokePad);
  const availW = Math.max(1, boxWidth - pad.x * 2);
  const availH = Math.max(1, boxHeight - pad.y * 2);

  const lines = wrapThaiLines({
    text,
    maxWidth: availW,
    measureFn: (str) => measureLineInk(str, fontString, fontSize, measureTextFn).effectiveWidth,
  });

  if (lines.length === 0) {
    return {
      fontSize,
      fontString,
      lineHeight: Math.round(fontSize * 1.4),
      lines: [],
      lineMetrics: [],
      padding: pad,
      availW,
      availH,
      totalHeight: 0,
      maxLineWidth: 0,
      ascentTop: 0,
      descentBottom: 0,
      fits: true,
      overflow: false,
    };
  }

  const lineMetrics = lines.map((line) =>
    measureLineInk(line || ' ', fontString, fontSize, measureTextFn),
  );

  let maxLineWidth = 0;
  let maxAscent = 0;
  let maxDescent = 0;
  for (let i = 0; i < lineMetrics.length; i += 1) {
    const lm = lineMetrics[i];
    if (lm.effectiveWidth > maxLineWidth) maxLineWidth = lm.effectiveWidth;
    if (lm.ascent > maxAscent) maxAscent = lm.ascent;
    if (lm.descent > maxDescent) maxDescent = lm.descent;
  }

  const ascentTop = lineMetrics[0].ascent;
  const descentBottom = lineMetrics[lineMetrics.length - 1].descent;
  const lineGap = Math.max(2, fontSize * 0.14);
  const lineHeight = Math.max(fontSize * 1.4, maxAscent + maxDescent + lineGap);
  const totalHeight = ascentTop + (lines.length - 1) * lineHeight + descentBottom;

  const fits = maxLineWidth <= availW && totalHeight <= availH;

  return {
    fontSize,
    fontString,
    lineHeight,
    lines,
    lineMetrics,
    padding: pad,
    availW,
    availH,
    totalHeight,
    maxLineWidth,
    ascentTop,
    descentBottom,
    fits,
    overflow: !fits,
  };
}

/**
 * Fits Thai text inside `(boxWidth, boxHeight)` scaled by `fontScale` (`0.5..2.5`),
 * reserving padding for stroke outlines and multi-level Thai vowels/tone marks.
 *
 * @param {Object} options
 * @returns {Object}
 */
export function fitThaiTextInBox(options) {
  const {
    text = '',
    boxWidth,
    boxHeight,
    fontScale = 1.0,
    bold = false,
    fontWeight,
    fontFamily = 'NotoSansThai',
    measureTextFn,
    minFontSize,
    maxFontSize,
    padding,
    strokeWidth,
    isComplex = false,
  } = options || {};

  const bw = Math.max(1, Number(boxWidth) || 1);
  const bh = Math.max(1, Number(boxHeight) || 1);
  const clampedScale = Number.isFinite(fontScale) ? Math.min(2.5, Math.max(0.5, fontScale)) : 1.0;
  const weight = fontWeight ? String(fontWeight) : bold ? '700' : '400';

  if (typeof measureTextFn !== 'function') {
    throw new TypeError('fitThaiTextInBox requires measureTextFn(text, fontString)');
  }

  const minFont = Number.isFinite(minFontSize) && minFontSize > 0 ? minFontSize : bh < 36 ? 6 : 8;
  const hardCeiling =
    Number.isFinite(maxFontSize) && maxFontSize >= minFont
      ? maxFontSize
      : Math.max(minFont, Math.min(96, Math.round(Math.min(bw * 0.75, bh * 0.75))));

  const comfortBaseMax = Math.max(
    minFont,
    Math.min(
      hardCeiling,
      54,
      Math.round(Math.min(bw * 0.18, bh * 0.28)),
    ),
  );

  const evalSize = (size) =>
    evaluateAtFontSize({
      text,
      fontSize: size,
      boxWidth: bw,
      boxHeight: bh,
      fontWeight: weight,
      fontFamily,
      measureTextFn,
      padding,
      strokeWidth,
      isComplex,
    });

  // Step 1: find largest fitting base size in [minFont, comfortBaseMax] (0.5px precision)
  let low = minFont;
  let high = comfortBaseMax;
  let baseFit = minFont;
  let bestBaseEval = evalSize(minFont);

  if (bestBaseEval.fits) {
    while (high - low >= 0.5) {
      const mid = Math.round(((low + high) / 2) * 2) / 2;
      if (mid <= low) {
        const hiEval = evalSize(high);
        if (hiEval.fits) {
          baseFit = high;
          bestBaseEval = hiEval;
        }
        break;
      }
      const res = evalSize(mid);
      if (res.fits) {
        baseFit = mid;
        bestBaseEval = res;
        low = mid;
      } else {
        high = mid - 0.5;
      }
    }
    if (high >= low) {
      const hiEval = evalSize(high);
      if (hiEval.fits && high >= baseFit) {
        baseFit = high;
        bestBaseEval = hiEval;
      }
    }
  } else {
    return bestBaseEval;
  }

  if (Math.abs(clampedScale - 1.0) < 0.001) {
    return bestBaseEval;
  }

  // Step 2: apply fontScale and verify/clamp so scaled text still fits without clipping
  const scaledTarget = Math.max(
    minFont,
    Math.min(hardCeiling, Math.round(baseFit * clampedScale * 2) / 2),
  );

  const scaledEval = evalSize(scaledTarget);
  if (scaledEval.fits) {
    return scaledEval;
  }

  // Step 3: binary-search downward within [minFont, scaledTarget]
  let sLow = minFont;
  let sHigh = scaledTarget;
  let bestScaledEval = bestBaseEval.fontSize <= scaledTarget ? bestBaseEval : evalSize(minFont);

  while (sHigh - sLow >= 0.5) {
    const mid = Math.round(((sLow + sHigh) / 2) * 2) / 2;
    if (mid <= sLow) break;
    const res = evalSize(mid);
    if (res.fits) {
      bestScaledEval = res;
      sLow = mid;
    } else {
      sHigh = mid - 0.5;
    }
  }

  return bestScaledEval;
}

/**
 * Convenience wrapper accepting a CanvasRenderingContext2D (`ctx`) directly.
 *
 * @param {Object} options
 * @returns {Object}
 */
export function layoutThaiText(options) {
  const { ctx, measureTextFn, ...rest } = options || {};
  const measure =
    typeof measureTextFn === 'function'
      ? measureTextFn
      : ctx && typeof ctx.measureText === 'function'
        ? (str, fontString) => {
            ctx.save?.();
            ctx.font = fontString;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'alphabetic';
            const m = ctx.measureText(str);
            ctx.restore?.();
            return m;
          }
        : null;

  return fitThaiTextInBox({ ...rest, measureTextFn: measure });
}
