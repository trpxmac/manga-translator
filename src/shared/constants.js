/**
 * Shared constants, default settings, and deterministic settings hash
 * for the Thai Manga Translator Chrome Extension (MV3).
 *
 * Environment-agnostic vanilla ES2022 module (works in MV3 Service Worker,
 * Side Panel, and Node.js unit tests).
 */

export const PROVIDERS = Object.freeze({
  GEMINI: 'gemini',
  CLAUDE: 'claude',
  OPENAI: 'openai',
});

export const STYLE_MODES = Object.freeze({
  WUXIA: 'wuxia',
  GENERAL: 'general',
  FANTASY: 'fantasy',
});

export const STYLE_LABELS = Object.freeze({
  wuxia: 'กำลังภายใน',
  general: 'ทั่วไป',
  fantasy: 'แฟนตาซี',
});

export const FONT_SIZE_PRESETS = Object.freeze({
  small: 0.85,
  medium: 1.0,
  large: 1.2,
});

export const THEATER_WIDTH_PRESETS = Object.freeze(['65%', '80%', '100%']);

export const DEFAULT_SETTINGS = Object.freeze({
  provider: PROVIDERS.GEMINI,
  apiKey: '',
  baseUrl: '',
  model: 'gemini-2.5-flash',
  styleMode: STYLE_MODES.WUXIA,
  skipSfx: true,
  overlayInPage: true,
  sliceTallPanels: false,
  viewportFirst: false,
  prefetchAhead: 3,
  theaterMode: false,
  theaterWidth: '80%',
  smartBatching: false,
  maxCacheMb: 200,
  autoTranslateSites: Object.freeze([]),
  autoScrollSpeed: 60,
  nightDimmer: 100,
  warmPaper: false,
  hideClutter: true,
  preApiFilter: false,
  enhanceApiImage: false,
  dailyQuotaLimit: 250,
  advancedLocalDetector: false,
  fallbackModel: '',
  dhashCache: false,
  fontSize: 'medium',
  fontScale: 1.0,
  maxApiWidth: 1000,
  jpegQuality: 0.82,
});

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: 'manga_translator_settings',
  GLOSSARY_MAP: 'manga_translator_glossaries',
  QUOTA_STATS: 'manga_translator_quota_stats',
  LOCAL_DETECTOR_META: 'manga_translator_local_detector',
});

export const SETTING_BOUNDS = Object.freeze({
  minApiWidth: 320,
  maxApiWidth: 4096,
  minJpegQuality: 0.1,
  maxJpegQuality: 1.0,
  minFontScale: 0.5,
  maxFontScale: 2.5,
  minPrefetchAhead: 1,
  maxPrefetchAhead: 8,
  minMaxCacheMb: 20,
  maxMaxCacheMb: 2048,
  minAutoScrollSpeed: 15,
  maxAutoScrollSpeed: 300,
  minNightDimmer: 70,
  maxNightDimmer: 100,
  minDailyQuotaLimit: 10,
  maxDailyQuotaLimit: 10000,
});

const THAI_STYLE_TO_MODE = Object.freeze({
  'กำลังภายใน': STYLE_MODES.WUXIA,
  'ทั่วไป': STYLE_MODES.GENERAL,
  'แฟนตาซี': STYLE_MODES.FANTASY,
});

const VALID_PROVIDERS = new Set(Object.values(PROVIDERS));
const VALID_STYLE_MODES = new Set(Object.values(STYLE_MODES));

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const TEXT_ENCODER = new TextEncoder();

/**
 * Synchronous pure-JS SHA-256 over UTF-8 bytes so cache keys can be derived
 * synchronously in both browser/extension contexts and Node.js without async crypto.
 */
function sha256HexSync(input) {
  const bytes = TEXT_ENCODER.encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

function compareCodePoints(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function normalizeProvider(value, fallback = DEFAULT_SETTINGS.provider) {
  if (typeof value !== 'string') return fallback;
  const candidate = value.trim().toLowerCase();
  return VALID_PROVIDERS.has(candidate) ? candidate : fallback;
}

export function normalizeStyleMode(value, fallback = DEFAULT_SETTINGS.styleMode) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (Object.hasOwn(THAI_STYLE_TO_MODE, trimmed)) {
    return THAI_STYLE_TO_MODE[trimmed];
  }
  const lower = trimmed.toLowerCase();
  return VALID_STYLE_MODES.has(lower) ? lower : fallback;
}

export function normalizeBaseUrl(value, fallback = DEFAULT_SETTINGS.baseUrl) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/\/+$/, '');
  if (trimmed === '') return '';
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin === 'null') {
      return fallback;
    }
    parsed.hash = '';
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    }
    if (parsed.pathname === '/' && !parsed.search) {
      return parsed.origin;
    }
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return fallback;
  }
}

export function normalizeMaxApiWidth(value, fallback = DEFAULT_SETTINGS.maxApiWidth) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.round(
    Math.min(SETTING_BOUNDS.maxApiWidth, Math.max(SETTING_BOUNDS.minApiWidth, num)),
  );
}

export function normalizeJpegQuality(value, fallback = DEFAULT_SETTINGS.jpegQuality) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(
    SETTING_BOUNDS.maxJpegQuality,
    Math.max(SETTING_BOUNDS.minJpegQuality, num),
  );
  return Math.round(clamped * 100) / 100;
}

function normalizeGlossaryForHash(glossaryEntries) {
  const rawList = Array.isArray(glossaryEntries)
    ? glossaryEntries
    : Array.isArray(glossaryEntries?.entries)
      ? glossaryEntries.entries
      : [];

  const tuples = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const source = String(entry.source ?? '').trim();
    const target = String(entry.target ?? '').trim();
    if (!source || !target) continue;
    const category = String(entry.category ?? 'term').trim().toLowerCase() || 'term';
    const notes = String(entry.notes ?? '').trim();
    // Ignore entry.id and timestamps so cosmetic metadata does not bust cache
    tuples.push([source, target, category, notes]);
  }

  tuples.sort((a, b) => {
    return (
      compareCodePoints(a[0].toLowerCase(), b[0].toLowerCase()) ||
      compareCodePoints(a[0], b[0]) ||
      compareCodePoints(a[1], b[1]) ||
      compareCodePoints(a[2], b[2]) ||
      compareCodePoints(a[3], b[3])
    );
  });

  const deduped = [];
  let prevSerialized = null;
  for (const tuple of tuples) {
    const serialized = JSON.stringify(tuple);
    if (serialized !== prevSerialized) {
      deduped.push(tuple);
      prevSerialized = serialized;
    }
  }
  return deduped;
}

/**
 * Computes a deterministic hash representing all settings + glossary entries
 * that affect Vision AI translation output.
 *
 * Explicitly EXCLUDED from the hash:
 * - `fontSize` & `fontScale`: changing Side Panel font size re-renders cached
 *   regions on Canvas locally with zero Vision AI API calls.
 * - `apiKey`: rotating or masking an API key must never leak key material into
 *   cache keys or invalidate already-translated chapters.
 */
export function computeSettingsHash(settings = {}, glossaryEntries = []) {
  const s = isPlainObject(settings) ? settings : {};
  const provider = normalizeProvider(s.provider, DEFAULT_SETTINGS.provider);
  const model =
    typeof s.model === 'string' && s.model.trim()
      ? s.model.trim()
      : DEFAULT_SETTINGS.model;
  const baseUrl = normalizeBaseUrl(s.baseUrl, DEFAULT_SETTINGS.baseUrl);
  const styleMode = normalizeStyleMode(s.styleMode, DEFAULT_SETTINGS.styleMode);
  const skipSfx =
    s.skipSfx === undefined ? DEFAULT_SETTINGS.skipSfx : Boolean(s.skipSfx);
  const maxApiWidth = normalizeMaxApiWidth(s.maxApiWidth, DEFAULT_SETTINGS.maxApiWidth);
  const jpegQuality = normalizeJpegQuality(s.jpegQuality, DEFAULT_SETTINGS.jpegQuality);
  const glossary = normalizeGlossaryForHash(glossaryEntries);

  // Fixed-position array guarantees canonical serialization regardless of object key order.
  const canonicalPayload = JSON.stringify([
    provider,
    model,
    baseUrl,
    styleMode,
    skipSfx,
    maxApiWidth,
    jpegQuality,
    glossary,
  ]);

  return sha256HexSync(canonicalPayload);
}
