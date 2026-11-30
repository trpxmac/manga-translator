/**
 * Bundled Thai font loader (`NotoSansThai` Regular 400 and Bold 700).
 *
 * Explicitly binds the `'NotoSansThai'` family name via the `FontFace` API so
 * internal font metadata inside the bundled `.ttf` files never prevents exact
 * `'NotoSansThai'` weight matching in Canvas 2D or Side Panel CSS.
 */

export const THAI_FONT_FAMILY = 'NotoSansThai';

export const BUNDLED_THAI_FONTS = Object.freeze([
  Object.freeze({
    path: 'fonts/NotoSansThai-Regular.ttf',
    weight: '400',
    style: 'normal',
  }),
  Object.freeze({
    path: 'fonts/NotoSansThai-Bold.ttf',
    weight: '700',
    style: 'normal',
  }),
]);

const loadedTargets = new WeakMap();

function normalizeFamilyName(family) {
  return String(family ?? '')
    .replace(/['"]/g, '')
    .trim();
}

function normalizeWeight(weight) {
  const raw = String(weight ?? '400').trim().toLowerCase();
  if (raw === 'normal') return '400';
  if (raw === 'bold') return '700';
  return raw || '400';
}

function defaultGetUrl(relativePath) {
  if (typeof chrome !== 'undefined' && typeof chrome?.runtime?.getURL === 'function') {
    return chrome.runtime.getURL(relativePath);
  }
  return new URL(`../../${relativePath}`, import.meta.url).href;
}

function normalizeOptions(getUrlFnOrOptions) {
  if (typeof getUrlFnOrOptions === 'function') {
    return { getUrlFn: getUrlFnOrOptions };
  }
  if (getUrlFnOrOptions && typeof getUrlFnOrOptions === 'object') {
    return getUrlFnOrOptions;
  }
  return {};
}

function findMatchingFace(fontTarget, weight) {
  if (!fontTarget || typeof fontTarget[Symbol.iterator] !== 'function') {
    return null;
  }
  for (const face of fontTarget) {
    if (!face) continue;
    if (
      normalizeFamilyName(face.family) === THAI_FONT_FAMILY &&
      normalizeWeight(face.weight) === weight &&
      face.status !== 'error'
    ) {
      return face;
    }
  }
  return null;
}

function formatFontSource(urlOrSource) {
  if (typeof urlOrSource !== 'string') {
    return urlOrSource;
  }
  const trimmed = urlOrSource.trim();
  if (/^url\(/i.test(trimmed)) {
    return trimmed;
  }
  return `url("${trimmed.replace(/"/g, '\\"')}")`;
}

/**
 * Loads `NotoSansThai-Regular.ttf` (400) and `NotoSansThai-Bold.ttf` (700)
 * into `fontTarget` (`document.fonts` / `self.fonts`) without duplicating rules.
 *
 * Accepts either `loadBundledThaiFonts(getUrlFn)` or
 * `loadBundledThaiFonts({ getUrlFn, fontTarget, FontFaceClass })`.
 *
 * @param {Function | { getUrlFn?: Function, fontTarget?: FontFaceSet, FontFaceClass?: typeof FontFace }} [getUrlFnOrOptions]
 * @returns {Promise<{ family: string, regular: FontFace, bold: FontFace, loaded: true }>}
 */
export async function loadBundledThaiFonts(getUrlFnOrOptions) {
  const opts = normalizeOptions(getUrlFnOrOptions);
  const getUrlFn = typeof opts.getUrlFn === 'function' ? opts.getUrlFn : defaultGetUrl;
  const fontTarget =
    opts.fontTarget ??
    globalThis.document?.fonts ??
    globalThis.self?.fonts ??
    globalThis.fonts ??
    null;
  const FontFaceClass = opts.FontFaceClass ?? globalThis.FontFace ?? null;

  if (!fontTarget || typeof fontTarget.add !== 'function') {
    throw new Error('FontFaceSet target (document.fonts / self.fonts) is unavailable');
  }

  const cached = loadedTargets.get(fontTarget);
  if (cached) {
    return cached;
  }

  const loadPromise = (async () => {
    const facesByWeight = {};

    for (const spec of BUNDLED_THAI_FONTS) {
      let face = findMatchingFace(fontTarget, spec.weight);

      if (face) {
        if (face.status !== 'loaded' && typeof face.load === 'function') {
          await face.load();
        }
      } else {
        if (typeof FontFaceClass !== 'function') {
          throw new Error('FontFace constructor is unavailable');
        }
        const resolvedUrl = getUrlFn(spec.path);
        const source = formatFontSource(resolvedUrl);
        face = new FontFaceClass(THAI_FONT_FAMILY, source, {
          weight: spec.weight,
          style: spec.style,
        });
        if (typeof face.load === 'function') {
          await face.load();
        }
        fontTarget.add(face);
      }

      facesByWeight[spec.weight] = face;
    }

    if (fontTarget.ready && typeof fontTarget.ready.then === 'function') {
      await fontTarget.ready;
    }

    return {
      family: THAI_FONT_FAMILY,
      regular: facesByWeight['400'],
      bold: facesByWeight['700'],
      loaded: true,
    };
  })();

  loadedTargets.set(fontTarget, loadPromise);

  try {
    return await loadPromise;
  } catch (err) {
    loadedTargets.delete(fontTarget);
    throw err;
  }
}
