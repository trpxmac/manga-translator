/**
 * DOM-ordered lazy-load manga/manhwa panel extractor.
 *
 * Dual-mode compatible:
 * - Imported as an ES2022 module by Node/Playwright tests and M4 background script.
 * - Serialized via `chrome.scripting.executeScript({ target: { tabId }, func: extractPanelsFromDocument })`,
 *   so `extractPanelsFromDocument` is 100% self-contained with zero module-scope references.
 */

/**
 * Parses a `srcset` or `data-srcset` attribute string and returns the highest-resolution
 * non-placeholder candidate URL. Handles commas inside `data:` URIs and CDN parameter paths.
 *
 * @param {string} srcset
 * @param {{ baseUrl?: string }} [options]
 * @returns {string | null}
 */
export function parseSrcsetBestUrl(srcset, options = {}) {
  if (typeof srcset !== 'string') return null;
  const trimmed = srcset.trim();
  if (!trimmed) return null;

  const baseUrl = typeof options?.baseUrl === 'string' && options.baseUrl ? options.baseUrl : null;

  const resolveUrl = (raw) => {
    if (typeof raw !== 'string') return null;
    const value = raw.trim();
    if (!value) return null;
    if (/^data:/i.test(value)) return value;
    if (!baseUrl) return value;
    try {
      return new URL(value, baseUrl).href;
    } catch {
      return value;
    }
  };

  const isPlaceholder = (raw) => {
    if (typeof raw !== 'string') return true;
    const value = raw.trim();
    if (!value) return true;
    const lower = value.toLowerCase();
    if (
      lower === 'about:blank' ||
      lower.startsWith('javascript:') ||
      lower.startsWith('#') ||
      lower === 'data:,'
    ) {
      return true;
    }
    if (/^data:image\/svg\+xml/i.test(value)) return true;
    if (/^data:image\/gif;base64,r0lgod/i.test(value)) return true;
    if (/^data:/i.test(value)) return false;

    let pathPart = value.split(/[?#]/)[0];
    if (baseUrl || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) {
      try {
        pathPart = new URL(value, baseUrl || 'https://placeholder.invalid/').pathname;
      } catch {
        // Keep split pathPart
      }
    }
    if (/favicon\.ico$/i.test(pathPart)) return true;
    return /(?:^|[\/_.-])(blank|placeholder|loading|loader|spinner|lazyload|lazy-load|spacer|pixel|1x1|empty|transparent|no[-_]?image)(?:[\/_.-]|$)/i.test(
      pathPart,
    );
  };

  const candidates = [];
  const len = trimmed.length;
  let i = 0;

  while (i < len) {
    while (i < len && (trimmed[i] === ',' || /\s/.test(trimmed[i]))) {
      i += 1;
    }
    if (i >= len) break;

    const urlStart = i;
    const isDataUri = trimmed.slice(i, i + 5).toLowerCase() === 'data:';
    let seenDataHeaderComma = false;

    while (i < len && !/\s/.test(trimmed[i])) {
      if (trimmed[i] === ',') {
        if (isDataUri && !seenDataHeaderComma) {
          seenDataHeaderComma = true;
          i += 1;
          continue;
        }
        const nextChar = trimmed[i + 1];
        if (
          nextChar === undefined ||
          /\s/.test(nextChar) ||
          /^(data:|https?:|\/\/|\/)/i.test(trimmed.slice(i + 1))
        ) {
          break;
        }
      }
      i += 1;
    }

    let rawUrl = trimmed.slice(urlStart, i);
    let endedAtComma = false;
    if (i < len && trimmed[i] === ',') {
      endedAtComma = true;
      i += 1;
    } else if (rawUrl.endsWith(',')) {
      rawUrl = rawUrl.slice(0, -1);
      endedAtComma = true;
    }

    let widthScore = null;
    let densityScore = null;

    if (!endedAtComma) {
      while (i < len && /\s/.test(trimmed[i])) {
        i += 1;
      }
      if (i < len && trimmed[i] === ',') {
        i += 1;
      } else if (i < len) {
        const descStart = i;
        while (i < len && trimmed[i] !== ',' && !/\s/.test(trimmed[i])) {
          i += 1;
        }
        const desc = trimmed.slice(descStart, i).trim();
        if (i < len && trimmed[i] === ',') {
          i += 1;
        }
        const match = /^([0-9]*\.?[0-9]+)(w|x)$/i.exec(desc);
        if (match) {
          const val = Number(match[1]);
          if (Number.isFinite(val) && val > 0) {
            if (match[2].toLowerCase() === 'w') {
              widthScore = val;
            } else {
              densityScore = val;
            }
          }
        }
      }
    }

    if (!rawUrl || isPlaceholder(rawUrl)) continue;
    const resolved = resolveUrl(rawUrl);
    if (!resolved || isPlaceholder(resolved)) continue;

    candidates.push({
      url: resolved,
      widthScore,
      densityScore: densityScore ?? 1,
      order: candidates.length,
    });
  }

  if (candidates.length === 0) return null;

  const widthCandidates = candidates.filter((c) => c.widthScore !== null);
  const pool = widthCandidates.length > 0 ? widthCandidates : candidates;

  let best = pool[0];
  for (let k = 1; k < pool.length; k += 1) {
    const cur = pool[k];
    const curVal = widthCandidates.length > 0 ? cur.widthScore : cur.densityScore;
    const bestVal = widthCandidates.length > 0 ? best.widthScore : best.densityScore;
    if (curVal > bestVal) {
      best = cur;
    }
  }

  return best.url;
}

/**
 * Extracts ordered manga/manhwa panels (`<img>` and `<canvas>`) from a Document
 * without scrolling. Self-contained for `chrome.scripting.executeScript({ func })`.
 *
 * @param {Document} [doc]
 * @param {{ minDimension?: number, baseUrl?: string }} [options]
 * @returns {Array<{ index: number, kind: 'img' | 'canvas', src: string, dataUrl?: string, width: number, height: number, alt: string }>}
 */
export function extractPanelsFromDocument(
  doc = typeof document !== 'undefined' ? document : null,
  options = {},
) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  if (!targetDoc || typeof targetDoc.querySelectorAll !== 'function') {
    return [];
  }

  const dedupe = options?.dedupe !== false;

  const minDimension =
    Number.isFinite(options?.minDimension) && options.minDimension > 0
      ? options.minDimension
      : 120;

  const baseUrl =
    (typeof options?.baseUrl === 'string' && options.baseUrl) ||
    (typeof targetDoc.baseURI === 'string' && targetDoc.baseURI) ||
    (typeof targetDoc.location?.href === 'string' && targetDoc.location.href) ||
    null;

  function resolveUrl(raw) {
    if (typeof raw !== 'string') return null;
    const value = raw.trim();
    if (!value) return null;
    if (/^data:/i.test(value) || /^blob:/i.test(value)) return value;
    if (!baseUrl) return value;
    try {
      return new URL(value, baseUrl).href;
    } catch {
      return value;
    }
  }

  function isPlaceholderUrl(raw) {
    if (typeof raw !== 'string') return true;
    const value = raw.trim();
    if (!value) return true;
    const lower = value.toLowerCase();
    if (
      lower === 'about:blank' ||
      lower.startsWith('javascript:') ||
      lower.startsWith('#') ||
      lower === 'data:,'
    ) {
      return true;
    }
    if (/^data:image\/svg\+xml/i.test(value)) return true;
    if (/^data:image\/gif;base64,r0lgod/i.test(value)) return true;
    if (/^data:/i.test(value) || /^blob:/i.test(value)) return false;

    let pathPart = value.split(/[?#]/)[0];
    if (baseUrl || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) {
      try {
        pathPart = new URL(value, baseUrl || 'https://placeholder.invalid/').pathname;
      } catch {
        // Keep split pathPart
      }
    }
    if (/favicon\.ico$/i.test(pathPart)) return true;
    return /(?:^|[\/_.-])(blank|placeholder|loading|loader|spinner|lazyload|lazy-load|spacer|pixel|1x1|empty|transparent|no[-_]?image)(?:[\/_.-]|$)/i.test(
      pathPart,
    );
  }

  function pickBestFromSrcset(srcset) {
    if (typeof srcset !== 'string') return null;
    const trimmed = srcset.trim();
    if (!trimmed) return null;

    const candidates = [];
    const len = trimmed.length;
    let i = 0;

    while (i < len) {
      while (i < len && (trimmed[i] === ',' || /\s/.test(trimmed[i]))) {
        i += 1;
      }
      if (i >= len) break;

      const urlStart = i;
      const isDataUri = trimmed.slice(i, i + 5).toLowerCase() === 'data:';
      let seenDataHeaderComma = false;

      while (i < len && !/\s/.test(trimmed[i])) {
        if (trimmed[i] === ',') {
          if (isDataUri && !seenDataHeaderComma) {
            seenDataHeaderComma = true;
            i += 1;
            continue;
          }
          const nextChar = trimmed[i + 1];
          if (
            nextChar === undefined ||
            /\s/.test(nextChar) ||
            /^(data:|https?:|\/\/|\/)/i.test(trimmed.slice(i + 1))
          ) {
            break;
          }
        }
        i += 1;
      }

      let rawUrl = trimmed.slice(urlStart, i);
      let endedAtComma = false;
      if (i < len && trimmed[i] === ',') {
        endedAtComma = true;
        i += 1;
      } else if (rawUrl.endsWith(',')) {
        rawUrl = rawUrl.slice(0, -1);
        endedAtComma = true;
      }

      let widthScore = null;
      let densityScore = null;

      if (!endedAtComma) {
        while (i < len && /\s/.test(trimmed[i])) {
          i += 1;
        }
        if (i < len && trimmed[i] === ',') {
          i += 1;
        } else if (i < len) {
          const descStart = i;
          while (i < len && trimmed[i] !== ',' && !/\s/.test(trimmed[i])) {
            i += 1;
          }
          const desc = trimmed.slice(descStart, i).trim();
          if (i < len && trimmed[i] === ',') {
            i += 1;
          }
          const match = /^([0-9]*\.?[0-9]+)(w|x)$/i.exec(desc);
          if (match) {
            const val = Number(match[1]);
            if (Number.isFinite(val) && val > 0) {
              if (match[2].toLowerCase() === 'w') {
                widthScore = val;
              } else {
                densityScore = val;
              }
            }
          }
        }
      }

      if (!rawUrl || isPlaceholderUrl(rawUrl)) continue;
      const resolved = resolveUrl(rawUrl);
      if (!resolved || isPlaceholderUrl(resolved)) continue;

      candidates.push({
        url: resolved,
        widthScore,
        densityScore: densityScore ?? 1,
      });
    }

    if (candidates.length === 0) return null;
    const widthCandidates = candidates.filter((c) => c.widthScore !== null);
    const pool = widthCandidates.length > 0 ? widthCandidates : candidates;

    let best = pool[0];
    for (let k = 1; k < pool.length; k += 1) {
      const cur = pool[k];
      const curVal = widthCandidates.length > 0 ? cur.widthScore : cur.densityScore;
      const bestVal = widthCandidates.length > 0 ? best.widthScore : best.densityScore;
      if (curVal > bestVal) {
        best = cur;
      }
    }
    return best.url;
  }

  function getAttr(el, name) {
    if (typeof el.getAttribute === 'function') {
      const val = el.getAttribute(name);
      return typeof val === 'string' ? val.trim() : '';
    }
    const prop = el[name];
    return typeof prop === 'string' ? prop.trim() : '';
  }

  function parsePositiveAttrInt(el, name) {
    const raw = getAttr(el, name);
    if (!raw || !/^\d+(?:\.\d+)?(?:px)?$/i.test(raw)) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function pickImgBestSrc(el) {
    const origBest = getAttr(el, 'data-tmt-orig-best-src');
    if (origBest && !isPlaceholderUrl(origBest)) {
      const resolvedOrig = resolveUrl(origBest);
      if (resolvedOrig && !isPlaceholderUrl(resolvedOrig)) return resolvedOrig;
    }

    const lazyUrlAttrs = ['data-src', 'data-lazy-src', 'data-original', 'data-url', 'data-echo'];
    for (let i = 0; i < lazyUrlAttrs.length; i += 1) {
      const raw = getAttr(el, lazyUrlAttrs[i]);
      if (!raw || isPlaceholderUrl(raw)) continue;
      const resolved = resolveUrl(raw);
      if (resolved && !isPlaceholderUrl(resolved)) return resolved;
    }

    const srcsetAttrs = ['data-srcset', 'srcset'];
    for (let i = 0; i < srcsetAttrs.length; i += 1) {
      const rawSet = getAttr(el, srcsetAttrs[i]);
      if (!rawSet) continue;
      const picked = pickBestFromSrcset(rawSet);
      if (picked && !isPlaceholderUrl(picked)) return picked;
    }

    const fallbackCandidates = [el.currentSrc, getAttr(el, 'src'), el.src];
    for (let i = 0; i < fallbackCandidates.length; i += 1) {
      const raw = typeof fallbackCandidates[i] === 'string' ? fallbackCandidates[i].trim() : '';
      if (!raw || isPlaceholderUrl(raw)) continue;
      const resolved = resolveUrl(raw);
      if (resolved && !isPlaceholderUrl(resolved)) return resolved;
    }

    return null;
  }

  const elements = targetDoc.querySelectorAll('img, canvas');
  const seenSrc = new Set();
  const panels = [];

  for (let idx = 0; idx < elements.length; idx += 1) {
    const el = elements[idx];
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';

    if (tag === 'IMG') {
      if (
        el.classList?.contains('tmt-overlay-img') ||
        getAttr(el, 'data-tmt-overlay-for') !== ''
      ) {
        continue;
      }
      const bestSrc = pickImgBestSrc(el);
      if (!bestSrc) continue;

      const rawSrcAttr = getAttr(el, 'src');
      const loadedSrc =
        (typeof el.currentSrc === 'string' && el.currentSrc.trim()
          ? resolveUrl(el.currentSrc.trim())
          : null) ||
        (rawSrcAttr ? resolveUrl(rawSrcAttr) : null) ||
        (typeof el.src === 'string' && el.src.trim() ? resolveUrl(el.src.trim()) : null) ||
        '';

      const natW = Number(el.naturalWidth) || 0;
      const natH = Number(el.naturalHeight) || 0;
      const attrW = parsePositiveAttrInt(el, 'width');
      const attrH = parsePositiveAttrInt(el, 'height');
      const isFinalLoaded = natW > 0 && natH > 0 && bestSrc === loadedSrc;

      if (isFinalLoaded) {
        if (natW < minDimension && natH < minDimension) {
          continue;
        }
      } else {
        if (attrW > 0 && attrH > 0 && attrW < minDimension && attrH < minDimension) {
          continue;
        }
      }

      if (dedupe) {
        if (seenSrc.has(bestSrc)) continue;
        seenSrc.add(bestSrc);
      }

      const width = isFinalLoaded ? natW : attrW;
      const height = isFinalLoaded ? natH : attrH;
      const alt = getAttr(el, 'alt') || (typeof el.alt === 'string' ? el.alt.trim() : '');

      if (typeof el.setAttribute === 'function') {
        el.setAttribute('data-tmt-panel-idx', String(panels.length));
        if (!getAttr(el, 'data-tmt-orig-best-src')) {
          el.setAttribute('data-tmt-orig-best-src', bestSrc);
        }
      }

      panels.push({
        index: panels.length,
        kind: 'img',
        src: bestSrc,
        width,
        height,
        alt,
      });
    } else if (tag === 'CANVAS') {
      const cw = Number(el.width) || 0;
      const ch = Number(el.height) || 0;
      if (cw <= 0 || ch <= 0) continue;
      if (cw < minDimension && ch < minDimension) continue;
      if (typeof el.toDataURL !== 'function') continue;

      let dataUrl = getAttr(el, 'data-tmt-orig-canvas-url');
      if (!dataUrl || !dataUrl.startsWith('data:image/')) {
        dataUrl = '';
        try {
          dataUrl = el.toDataURL('image/png');
        } catch {
          continue;
        }
      }

      if (typeof dataUrl !== 'string' || !dataUrl || dataUrl === 'data:,' || !dataUrl.startsWith('data:image/')) {
        continue;
      }

      if (dedupe) {
        if (seenSrc.has(dataUrl)) continue;
        seenSrc.add(dataUrl);
      }

      const alt = getAttr(el, 'aria-label') || getAttr(el, 'id') || (typeof el.id === 'string' ? el.id : '');

      if (typeof el.setAttribute === 'function') {
        el.setAttribute('data-tmt-panel-idx', String(panels.length));
      }

      panels.push({
        index: panels.length,
        kind: 'canvas',
        src: dataUrl,
        dataUrl,
        width: cw,
        height: ch,
        alt,
      });
    }
  }

  return panels;
}
