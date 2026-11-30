import assert from 'node:assert/strict';

const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;
const WUXIA_MARKER_RE = /(ข้า|เจ้า|ท่าน|ศิษย์พี่|ศิษย์น้อง|ผู้อาวุโส|จอมยุทธ์)/;
const MODERN_POLITE_RE = /(ครับ|ค่ะ|ดิฉัน|คะ(?![\u0E01-\u0E4E]))/;
const MODERN_POLITE_WORDS = new Set(['ครับ', 'ค่ะ', 'คะ', 'ผม', 'ดิฉัน']);
const ALLOWED_HAIR_COMPOUNDS_RE =
  /(ผมขาว|ผมดำ|ผมแดง|ผมทอง|ผมเงิน|ผมเทา|ผมยาว|ผมสั้น|ผมเผ้า|เส้นผม|เรือนผม|มวยผม|สยายผม|ตัดผม|โกนผม)/g;
const ALLOWED_KHUN_COMPOUNDS_RE = /(คุณชาย|คุณหนู|บุญคุณ|พระคุณ|คุณธรรม)/g;
const STRAY_AO_ANG_E_RE = /(?:^|\s)เอ(?:\s|[!?.]*$)/;
const THAI_WORD_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('th', { granularity: 'word' })
    : null;

export function assertHasThaiText(text, label = 'text') {
  assert.equal(typeof text, 'string', `${label}: expected string, got ${typeof text}`);
  assert.ok(text.trim().length > 0, `${label}: expected non-empty Thai text`);
  assert.ok(THAI_CHAR_RE.test(text), `${label}: expected Thai characters in "${text}"`);
  assert.ok(!text.includes('\uFFFD'), `${label}: found replacement character U+FFFD in "${text}"`);
}

export function assertWuxiaRegister(
  text,
  { label = 'wuxia text', requireMarker = true, allowHonorificCompounds = true } = {},
) {
  assertHasThaiText(text, label);

  if (requireMarker) {
    assert.match(
      text,
      WUXIA_MARKER_RE,
      `${label}: expected wuxia register marker (ข้า/เจ้า/ท่าน/ศิษย์พี่/ฯลฯ) in "${text}"`,
    );
  }

  const politeCheckTarget = text.replace(ALLOWED_HAIR_COMPOUNDS_RE, '');
  if (THAI_WORD_SEGMENTER) {
    for (const seg of THAI_WORD_SEGMENTER.segment(politeCheckTarget)) {
      if (MODERN_POLITE_WORDS.has(seg.segment)) {
        assert.fail(
          `${label}: unexpected modern polite particle/pronoun "${seg.segment}" in "${text}"`,
        );
      }
    }
  } else {
    assert.doesNotMatch(
      politeCheckTarget,
      /(ผม)/,
      `${label}: unexpected modern polite particle (ครับ/ค่ะ/คะ/ผม/ดิฉัน) in "${text}"`,
    );
  }

  assert.doesNotMatch(
    politeCheckTarget,
    MODERN_POLITE_RE,
    `${label}: unexpected modern polite particle (ครับ/ค่ะ/คะ/ผม/ดิฉัน) in "${text}"`,
  );

  const checkTarget = allowHonorificCompounds
    ? text.replace(ALLOWED_KHUN_COMPOUNDS_RE, '')
    : text;

  assert.ok(
    !checkTarget.includes('คุณ'),
    `${label}: unexpected modern pronoun "คุณ" in "${text}"`,
  );
}

export function assertNoStrayLetterTranslation(
  textsOrRegions,
  { label = 'stray letter filter' } = {},
) {
  const items = Array.isArray(textsOrRegions) ? textsOrRegions : [textsOrRegions];

  for (const item of items) {
    if (item === null || item === undefined) continue;

    if (typeof item === 'string') {
      const trimmed = item.trim();
      assert.notEqual(trimmed, 'เอ', `${label}: stray "A" translated to "เอ"`);
      assert.doesNotMatch(
        trimmed,
        STRAY_AO_ANG_E_RE,
        `${label}: standalone "เอ" detected in "${trimmed}"`,
      );
      continue;
    }

    if (typeof item === 'object') {
      const src = typeof item.sourceText === 'string' ? item.sourceText.trim() : '';
      const thai = typeof item.thaiText === 'string' ? item.thaiText.trim() : '';

      if (/^[A-Za-z]$/.test(src)) {
        assert.fail(
          `${label}: stray single ASCII letter region "${src}" -> "${thai}" was not filtered out`,
        );
      }
      if (thai) {
        assert.notEqual(thai, 'เอ', `${label}: stray "A" translated to "เอ"`);
        assert.doesNotMatch(
          thai,
          STRAY_AO_ANG_E_RE,
          `${label}: standalone "เอ" detected in "${thai}"`,
        );
      }
    }
  }
}

export function assertApiResizedJpeg({
  width,
  height,
  mimeType,
  origWidth,
  origHeight,
  maxWidth = 1000,
  aspectTolerance = 0.02,
}) {
  assert.ok(
    mimeType === 'image/jpeg' || mimeType === 'image/jpg',
    `Expected outgoing Vision AI image mimeType to be image/jpeg, got "${mimeType}"`,
  );
  assert.ok(
    Number.isFinite(width) && width > 0 && width <= maxWidth,
    `Expected resized JPEG width in (0, ${maxWidth}], got ${width}`,
  );
  assert.ok(
    Number.isFinite(height) && height > 0,
    `Expected resized JPEG height > 0, got ${height}`,
  );

  if (Number.isFinite(origWidth) && origWidth > maxWidth) {
    assert.ok(
      width < origWidth,
      `Expected resized JPEG width (${width}) < origWidth (${origWidth})`,
    );
  }

  if (Number.isFinite(origWidth) && origWidth > 0 && Number.isFinite(origHeight) && origHeight > 0) {
    const origAspect = origWidth / origHeight;
    const resizedAspect = width / height;
    const relDiff = Math.abs(resizedAspect - origAspect) / origAspect;
    assert.ok(
      relDiff <= aspectTolerance,
      `Aspect ratio drift ${relDiff.toFixed(4)} exceeded tolerance ${aspectTolerance} (${width}x${height} vs ${origWidth}x${origHeight})`,
    );
  }
}

export function assertFullResolutionRender({
  actualWidth,
  actualHeight,
  origWidth,
  origHeight,
  label = 'rendered panel',
}) {
  assert.equal(
    actualWidth,
    origWidth,
    `${label}: expected full-res width ${origWidth}, got ${actualWidth}`,
  );
  assert.equal(
    actualHeight,
    origHeight,
    `${label}: expected full-res height ${origHeight}, got ${actualHeight}`,
  );
}

export function assertThaiProgressFormat(progressOrText, expected = {}) {
  const combined =
    typeof progressOrText === 'string'
      ? progressOrText
      : [progressOrText?.raw, progressOrText?.text, progressOrText?.percentText]
          .filter(Boolean)
          .join(' ')
          .trim();

  const countMatch = combined.match(/(\d+)\s*\/\s*(\d+)\s*รูป/);
  assert.ok(
    countMatch,
    `Expected Thai progress count "<n> / <total> รูป" in "${combined}"`,
  );

  const pctMatch = combined.match(/(\d+(?:\.\d+)?)\s*%/);
  assert.ok(
    pctMatch,
    `Expected percentage "<percent>%" in "${combined}"`,
  );

  const current = Number(countMatch[1]);
  const total = Number(countMatch[2]);
  const percent = Number(pctMatch[1]);

  assert.ok(
    current >= 0 && current <= total,
    `Progress current (${current}) must be in [0, ${total}]`,
  );

  if (expected.current !== undefined) {
    assert.equal(current, expected.current, `Expected progress current=${expected.current}, got ${current}`);
  }
  if (expected.total !== undefined) {
    assert.equal(total, expected.total, `Expected progress total=${expected.total}, got ${total}`);
  }
  if (expected.percent !== undefined) {
    assert.equal(percent, expected.percent, `Expected progress percent=${expected.percent}, got ${percent}`);
  }

  if (total > 0) {
    const expectedRounded = Math.round((current / total) * 100);
    assert.ok(
      Math.abs(percent - expectedRounded) <= 1,
      `Progress percent (${percent}%) inconsistent with ${current}/${total} (${expectedRounded}%)`,
    );
  }

  return { current, total, percent };
}

export function assertToneMarksIntact(text, expectedWords = []) {
  assertHasThaiText(text, 'tone marks text');
  for (const word of expectedWords) {
    assert.ok(
      text.includes(word),
      `Expected Thai word with tone/vowel marks "${word}" to remain intact in "${text}"`,
    );
  }
}

export function assertZeroRepeatAiCalls(beforeCount, afterCount, label = 'AI call count') {
  assert.equal(
    afterCount,
    beforeCount,
    `${label}: expected zero repeat Vision AI calls (${beforeCount} -> ${afterCount})`,
  );
}
