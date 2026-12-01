/**
 * Pure helper utilities for Reading & Controls features (P7, P21):
 * per-site Auto-Translate toggles, Next-Chapter link scoring,
 * and Night Dimmer + Warm Paper CSS filter generation.
 */

export function extractSiteHostname(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = trimmed.includes('://') ? new URL(trimmed) : new URL(`https://${trimmed}`);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !parsed.hostname
    ) {
      return '';
    }
    return parsed.hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isAutoTranslateEnabledForUrl(url, autoTranslateSites = []) {
  const host = extractSiteHostname(url);
  if (!host || !Array.isArray(autoTranslateSites)) return false;
  return autoTranslateSites.some(
    (entry) => typeof entry === 'string' && entry.trim().toLowerCase() === host,
  );
}

export function toggleAutoTranslateSite(url, autoTranslateSites = [], enabled = true) {
  const host = extractSiteHostname(url);
  const set = new Set(
    (Array.isArray(autoTranslateSites) ? autoTranslateSites : [])
      .map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
      .filter(Boolean),
  );
  if (host) {
    if (enabled) {
      set.add(host);
    } else {
      set.delete(host);
    }
  }
  return Array.from(set).sort();
}

export function buildReaderImageFilter({ nightDimmer = 100, warmPaper = false } = {}) {
  const num = Number(nightDimmer);
  const clamped = Number.isFinite(num)
    ? Math.round(Math.min(100, Math.max(70, num)))
    : 100;
  const parts = [];
  if (clamped < 100) {
    parts.push(`brightness(${(clamped / 100).toFixed(2)})`);
  }
  if (warmPaper) {
    parts.push('sepia(0.18)', 'saturate(0.92)');
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

const NEXT_TEXT_RE =
  /^(?:next(?:\s+chapter|\s+ep(?:isode)?|\s+page)?|ตอนถัดไป|ตอนต่อไป|บทถัดไป|หน้าถัดไป|ถัดไป|ต่อไป|next\s*[→»›>]|[→»›>]+)$/i;
const NEXT_CONTAINS_RE = /(?:next\s*chapter|ตอนถัดไป|ตอนต่อไป|บทถัดไป|อ่านตอนต่อไป)/i;
const PREV_EXCLUDE_RE = /(?:prev(?:ious)?|ก่อนหน้า|ตอนก่อน|ตอนที่แล้ว|ย้อนกลับ|home|หน้าแรก|index|toc|สารบัญ)/i;
const NEXT_ATTR_RE = /(?:next[-_]?chap|chap[-_]?next|next[-_]?ep|next[-_]?page|btn[-_]?next|nav[-_]?next|\bnext\b)/i;

/**
 * Picks the highest-confidence Next Chapter link from candidate anchor descriptors
 * `{ href, text, rel, className, id, ariaLabel }`.
 */
export function findNextChapterLink(links = [], currentUrl = '') {
  if (!Array.isArray(links) || links.length === 0) return null;

  let curParsed = null;
  try {
    if (currentUrl) curParsed = new URL(currentUrl);
  } catch {
    curParsed = null;
  }

  let best = null;
  let bestScore = 0;

  for (const item of links) {
    if (!item || typeof item.href !== 'string') continue;
    const rawHref = item.href.trim();
    if (!rawHref || rawHref.startsWith('#') || /^javascript:/i.test(rawHref)) continue;

    let resolvedHref = rawHref;
    let parsed = null;
    try {
      parsed = curParsed ? new URL(rawHref, curParsed.href) : new URL(rawHref);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      resolvedHref = parsed.href;
    } catch {
      if (!/^https?:\/\//i.test(rawHref)) continue;
    }

    if (curParsed && parsed) {
      const sameNoHash =
        `${parsed.origin}${parsed.pathname}${parsed.search}` ===
        `${curParsed.origin}${curParsed.pathname}${curParsed.search}`;
      if (sameNoHash) continue;
    }

    const text = String(item.text || '').replace(/\s+/g, ' ').trim();
    const rel = String(item.rel || '').trim().toLowerCase();
    const cls = String(item.className || '').trim();
    const id = String(item.id || '').trim();
    const aria = String(item.ariaLabel || '').trim();
    const combinedMeta = `${rel} ${cls} ${id} ${aria}`;

    if (PREV_EXCLUDE_RE.test(text) || PREV_EXCLUDE_RE.test(combinedMeta)) {
      continue;
    }

    let score = 0;
    if (rel.split(/\s+/).includes('next')) score += 100;
    if (NEXT_TEXT_RE.test(text)) score += 80;
    else if (NEXT_CONTAINS_RE.test(text)) score += 65;
    if (NEXT_TEXT_RE.test(aria) || NEXT_CONTAINS_RE.test(aria)) score += 60;
    if (NEXT_ATTR_RE.test(cls) || NEXT_ATTR_RE.test(id)) score += 45;

    if (score > bestScore) {
      bestScore = score;
      best = {
        href: resolvedHref,
        text: text || aria || 'ตอนถัดไป',
        score,
      };
    }
  }

  return bestScore >= 45 ? best : null;
}
