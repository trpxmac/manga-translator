/**
 * Deterministic post-processing filters for Vision AI responses:
 * - String-aware balanced JSON extraction (with markdown fence recovery)
 * - Normalized [0..1000] box clamping & validation
 * - Stray single-letter / OCR noise filtering (e.g., lone "A" -> "เอ")
 * - Pure SFX filtering when `skipSfx` is enabled
 * - `Intl.Segmenter`-safe Wuxia Thai register sanitizer
 */

import {
  DEFAULT_SETTINGS,
  STYLE_MODES,
  normalizeStyleMode,
} from '../shared/constants.js';

const VALID_REGION_TYPES = new Set(['dialogue', 'narration', 'sfx']);
const VALID_BG_TYPES = new Set(['solid', 'complex']);

// Conservative dictionary of unambiguous pure onomatopoeia / sound effects.
// Deliberately excludes real dialogue words like STOP, RUN, NO, HELP, WAIT, DIE.
const PURE_SFX_WORDS = new Set([
  'SFX',
  'BOOM',
  'KABOOM',
  'STEP',
  'STEPS',
  'SWISH',
  'WHOOSH',
  'FWOOSH',
  'VWOOSH',
  'SWOOSH',
  'CRASH',
  'THUD',
  'THUMP',
  'CLANG',
  'CLANK',
  'CLACK',
  'SLASH',
  'SHING',
  'POW',
  'BAM',
  'WHAM',
  'SMASH',
  'BANG',
  'RUMBLE',
  'CREAK',
  'DRIP',
  'SNAP',
  'CRACK',
  'KRAK',
  'SPLASH',
  'RUSTLE',
  'ZAP',
  'ROAR',
  'GROWL',
  'HISS',
  'SIZZLE',
  'BEEP',
  'RING',
  'DING',
  'BOING',
  'SLAP',
  'PUNCH',
  'KICK',
  'THWACK',
  'WHOOM',
  'ZOOM',
  'BADUMP',
  'BA-DUMP',
  'DOKI',
  'GASP',
  'SIGH',
  'STOMP',
  'SHATTER',
  'TREMOR',
]);

const WUXIA_DROP_PARTICLES = new Set([
  'ครับ',
  'ค่ะ',
  'คะ',
  'ครับผม',
  'ขอรับ', // keep? wait: ขอรับ is traditional wuxia/period; do NOT drop ขอรับ!
].filter((w) => w !== 'ขอรับ'));

const WUXIA_NA_COMPOUNDS = new Set(['นะครับ', 'นะคะ', 'นะค่ะ']);

const WUXIA_KHUN_COMPOUNDS_NEXT = new Set([
  'ชาย',
  'หนู',
  'พ่อ',
  'แม่',
  'ปู่',
  'ย่า',
  'ตา',
  'ยาย',
  'ลุง',
  'ป้า',
  'น้า',
  'อา',
  'หญิง',
  'ท่าน',
  'นาย',
  'นาง',
]);

const HAIR_PREV_WORDS = new Set([
  'เส้น',
  'ทรง',
  'สระ',
  'ตัด',
  'ทำ',
  'หวี',
  'ดึง',
  'กระชาก',
  'มัด',
  'เกล้า',
  'ย้อม',
  'เปีย',
  'รวบ',
  'ปอย',
  'ไร',
  'เรือน',
]);

const HAIR_NEXT_WORDS = new Set([
  'ยาว',
  'สั้น',
  'สี',
  'ดำ',
  'ขาว',
  'แดง',
  'ทอง',
  'เงิน',
  'ร่วง',
  'เปียก',
  'ยุ่ง',
  'สลวย',
  'หงอก',
  'ฟู',
  'บาง',
  'หนา',
  'หางม้า',
  'เปีย',
  'ปลิว',
]);

const thaiWordSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('th', { granularity: 'word' })
    : null;

function tryParseJson(candidate) {
  if (typeof candidate !== 'string') return { ok: false };
  const trimmed = candidate.trim();
  if (!trimmed) return { ok: false };

  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    // Retry after stripping trailing commas before } or ]
    const withoutTrailingCommas = trimmed.replace(/,\s*([}\]])/g, '$1');
    if (withoutTrailingCommas !== trimmed) {
      try {
        return { ok: true, value: JSON.parse(withoutTrailingCommas) };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }
}

function findBalancedSlice(text, startIdx, openChar, closeChar) {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(startIdx, i + 1);
      }
    }
  }

  return null;
}

function scanBalancedJson(text) {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') continue;
    const closeChar = ch === '{' ? '}' : ']';
    const slice = findBalancedSlice(text, i, ch, closeChar);
    if (!slice) continue;
    const parsed = tryParseJson(slice);
    if (parsed.ok) {
      return parsed.value;
    }
  }
  return undefined;
}

/**
 * Extracts and parses a JSON object or array from a raw Vision AI response,
 * handling markdown code fences, prose wrappers, and trailing commas.
 */
export function extractJsonFromText(raw) {
  if (raw !== null && typeof raw === 'object') {
    return raw;
  }
  if (typeof raw !== 'string') {
    throw new SyntaxError('Empty or non-string AI response');
  }

  const cleaned = raw.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw new SyntaxError('Empty or non-string AI response');
  }

  // 1. Direct parse
  const direct = tryParseJson(cleaned);
  if (direct.ok) {
    return direct.value;
  }

  // 2. Markdown code fences (```json ... ``` or ``` ... ```)
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match;
  while ((match = fenceRe.exec(cleaned)) !== null) {
    const block = match[1];
    const fenced = tryParseJson(block);
    if (fenced.ok) {
      return fenced.value;
    }
    const fromFence = scanBalancedJson(block);
    if (fromFence !== undefined) return fromFence;
  }

  // 3. String-aware balanced object/array scan in document order
  const scanned = scanBalancedJson(cleaned);
  if (scanned !== undefined) {
    return scanned;
  }

  throw new SyntaxError(`Failed to extract JSON from response: ${cleaned.slice(0, 160)}`);
}

/**
 * Clamps `[ymin, xmin, ymax, xmax]` to `[0, 1000]` and rejects degenerate boxes.
 */
export function clampNormalizedBox(box) {
  if (!Array.isArray(box) || box.length !== 4) {
    return null;
  }

  const clamped = [];
  for (const rawCoord of box) {
    if (
      rawCoord === null ||
      rawCoord === undefined ||
      rawCoord === '' ||
      typeof rawCoord === 'boolean'
    ) {
      return null;
    }
    const num = Number(rawCoord);
    if (!Number.isFinite(num)) {
      return null;
    }
    clamped.push(Math.min(1000, Math.max(0, num)));
  }

  const [ymin, xmin, ymax, xmax] = clamped;
  if (ymax <= ymin || xmax <= xmin) {
    return null;
  }

  return [ymin, xmin, ymax, xmax];
}

/**
 * Conservative detector for unambiguous pure SFX text when an AI mislabels
 * `type` as `'dialogue'`.
 */
export function isPureSfxText(sourceText) {
  const raw = String(sourceText ?? '').trim();
  if (!raw) return false;

  // Strip surrounding decorative punctuation (*, !, ?, ~, .)
  const normalized = raw
    .replace(/^[*!?.~\s]+|[*!?.~\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .toUpperCase();

  if (!normalized) return false;
  if (PURE_SFX_WORDS.has(normalized)) {
    return true;
  }

  // Repeated identical SFX word separated by spaces or hyphens (e.g. "STEP STEP", "THUD-THUD")
  const tokens = normalized.split(/[\s-]+/).filter(Boolean);
  if (tokens.length >= 2 && tokens.length <= 4 && tokens.every((t) => PURE_SFX_WORDS.has(t))) {
    return true;
  }

  return false;
}

/**
 * Determines whether a region is a stray single-letter or OCR noise artifact
 * that should never be rendered.
 */
export function isStrayNoiseRegion(region) {
  const sourceText = String(region?.sourceText ?? '').trim();
  const thaiText = String(region?.thaiText ?? '').trim();

  if (!thaiText) {
    return true;
  }

  // Lone ASCII character (e.g., "A", "a", "I", "O", "1", ".", "-", "/")
  if (sourceText.length === 1 && /^[\x21-\x7E]$/.test(sourceText)) {
    return true;
  }

  // Pure repeated non-dialogue OCR glyphs (preserve "...", "?!", "!?", "!!")
  if (
    sourceText &&
    /^(?:[-_|/\\*~=_]{2,}|[.,:;'"`]{1,2})$/.test(sourceText)
  ) {
    return true;
  }

  // Explicitly block lone "A" (with optional punctuation/brackets) translated as "เอ"
  if (
    thaiText === 'เอ' &&
    (!sourceText || /^[\W_]*[Aa][\W_]*$/.test(sourceText))
  ) {
    return true;
  }

  // Lone ASCII letter emitted as Thai text
  if (/^[A-Za-z]$/.test(thaiText)) {
    return true;
  }

  return false;
}

function nextNonSpaceSegment(segments, idx) {
  for (let i = idx + 1; i < segments.length; i++) {
    if (segments[i].segment.trim() !== '') {
      return segments[i].segment;
    }
  }
  return '';
}

function prevNonSpaceSegment(segments, idx) {
  for (let i = idx - 1; i >= 0; i--) {
    if (segments[i].segment.trim() !== '') {
      return segments[i].segment;
    }
  }
  return '';
}

/**
 * Sanitizes Thai dialogue for Wuxia (`กำลังภายใน`) mode using Thai word
 * segmentation so compounds like `ขอบคุณ`, `คุณชาย`, `คะเน`, and hair
 * phrases like `ผมยาว` are preserved untouched.
 */
export function sanitizeWuxiaText(text) {
  const input = String(text ?? '').trim();
  if (!input) return '';

  if (!thaiWordSegmenter) {
    return input
      .replace(/(^|\s)(ครับผม|นะครับ|นะคะ|นะค่ะ|ครับ|ค่ะ|คะ)(?=\s|[!?.,…)"”’]|$)/g, '$1')
      .replace(/(^|\s)ดิฉัน(?=\s|[!?.,…)"”’]|$)/g, '$1ข้า')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+([!?,.)\]"”’…])/g, '$1')
      .trim();
  }

  const segments = Array.from(thaiWordSegmenter.segment(input));
  const out = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i].segment;

    if (WUXIA_DROP_PARTICLES.has(seg)) {
      continue;
    }

    if (WUXIA_NA_COMPOUNDS.has(seg)) {
      if (out.length > 0 && out.some((s) => s.trim() !== '')) {
        out.push('นะ');
      }
      continue;
    }

    if (seg === 'ดิฉัน') {
      out.push('ข้า');
      continue;
    }

    if (seg === 'คุณ') {
      const next = nextNonSpaceSegment(segments, i);
      if (WUXIA_KHUN_COMPOUNDS_NEXT.has(next)) {
        out.push(seg);
      } else {
        out.push('ท่าน');
      }
      continue;
    }

    if (seg === 'ผม') {
      const prev = prevNonSpaceSegment(segments, i);
      const next = nextNonSpaceSegment(segments, i);
      if (HAIR_PREV_WORDS.has(prev) || HAIR_NEXT_WORDS.has(next)) {
        out.push(seg);
      } else {
        out.push('ข้า');
      }
      continue;
    }

    out.push(seg);
  }

  return out
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([!?,.)\]"”’…])/g, '$1')
    .replace(/^[\s,]+/, '')
    .trim();
}

/**
 * Filters, validates, clamps, and sanitizes Vision AI region objects.
 */
export function filterRegions(
  regions,
  { skipSfx = true, styleMode = DEFAULT_SETTINGS.styleMode } = {},
) {
  if (!Array.isArray(regions)) {
    return [];
  }

  const mode =
    styleMode === undefined || styleMode === null || String(styleMode).trim() === ''
      ? DEFAULT_SETTINGS.styleMode
      : normalizeStyleMode(styleMode, STYLE_MODES.GENERAL);
  const shouldSkipSfx = Boolean(skipSfx);
  const cleaned = [];

  for (const raw of regions) {
    if (!raw || typeof raw !== 'object') continue;

    const box = clampNormalizedBox(raw.box ?? raw.box_2d);
    if (!box) continue;

    const rawType = String(raw.type ?? '').trim().toLowerCase();
    const type = VALID_REGION_TYPES.has(rawType) ? rawType : 'dialogue';

    const sourceText = String(raw.sourceText ?? '').trim();
    let thaiText = String(raw.thaiText ?? '').trim();

    if (shouldSkipSfx && (type === 'sfx' || isPureSfxText(sourceText))) {
      continue;
    }

    if (isStrayNoiseRegion({ sourceText, thaiText })) {
      continue;
    }

    if (mode === STYLE_MODES.WUXIA) {
      thaiText = sanitizeWuxiaText(thaiText);
      if (!thaiText) continue;
    }

    const rawBg = String(raw.backgroundType ?? '').trim().toLowerCase();
    const backgroundType = VALID_BG_TYPES.has(rawBg) ? rawBg : 'solid';

    const speaker = typeof raw.speaker === 'string' ? raw.speaker.trim() : '';

    const normalizedRegion = {
      box,
      type,
      sourceText,
      thaiText,
      backgroundType,
    };
    if (speaker) {
      normalizedRegion.speaker = speaker;
    }

    cleaned.push(normalizedRegion);
  }

  return cleaned;
}

/**
 * Validates and cleans AI-suggested `glossaryUpdates`.
 */
export function normalizeGlossaryUpdates(rawUpdates) {
  if (!Array.isArray(rawUpdates)) {
    return [];
  }

  const result = [];
  for (const item of rawUpdates) {
    if (!item || typeof item !== 'object') continue;
    const source = String(item.source ?? '').trim();
    const target = String(item.target ?? '').trim();
    if (!source || !target) continue;
    if (source.length === 1 && /^[\x21-\x7E]$/.test(source)) continue;
    if (target === 'เอ' && /^[\W_]*[Aa][\W_]*$/.test(source)) continue;

    const category = String(item.category ?? 'term').trim().toLowerCase() || 'term';
    const notes = String(item.notes ?? '').trim();
    result.push({ source, target, category, notes });
  }

  return result;
}
