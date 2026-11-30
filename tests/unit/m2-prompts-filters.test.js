import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  RESPONSE_JSON_SCHEMA,
  buildSystemPrompt,
  buildUserPrompt,
  formatGlossaryForPrompt,
  formatPreviousContext,
  resolveStyleMode,
} from '../../src/ai/prompts.js';
import {
  clampNormalizedBox,
  extractJsonFromText,
  filterRegions,
  isPureSfxText,
  isStrayNoiseRegion,
  normalizeGlossaryUpdates,
  sanitizeWuxiaText,
} from '../../src/ai/filters.js';

describe('M2 Prompts (prompts.js)', () => {
  it('resolves English keys, Thai labels, default omitted mode, and unknown fallback', () => {
    assert.equal(resolveStyleMode(), 'wuxia');
    assert.equal(resolveStyleMode(''), 'wuxia');
    assert.equal(resolveStyleMode('กำลังภายใน'), 'wuxia');
    assert.equal(resolveStyleMode('WUXIA'), 'wuxia');
    assert.equal(resolveStyleMode('ทั่วไป'), 'general');
    assert.equal(resolveStyleMode('general'), 'general');
    assert.equal(resolveStyleMode('แฟนตาซี'), 'fantasy');
    assert.equal(resolveStyleMode('FANTASY'), 'fantasy');
    assert.equal(resolveStyleMode('sci-fi-unknown'), 'general');
  });

  it('builds Wuxia system prompt mandating ข้า/เจ้า/ท่าน/ศิษย์พี่ and forbidding ครับ/ค่ะ/คุณ/ผม', () => {
    const sys = buildSystemPrompt({ styleMode: 'กำลังภายใน', skipSfx: true });
    for (const required of ['ข้า', 'เจ้า', 'ท่าน', 'ศิษย์พี่', 'ศิษย์น้อง', 'ผู้น้อย', 'จอมยุทธ์']) {
      assert.ok(sys.includes(required), `Wuxia prompt should mention ${required}`);
    }
    for (const forbidden of ['ครับ', 'ค่ะ', 'คะ', 'คุณ', 'ผม', 'ดิฉัน']) {
      assert.ok(sys.includes(forbidden), `Wuxia prompt should explicitly forbid ${forbidden}`);
    }
    assert.match(sys, /NEVER/i);
    assert.ok(sys.includes('JSON'), 'System prompt must contain literal "JSON"');
    assert.ok(sys.includes('0 to 1000') || sys.includes('0..1000'));
    assert.ok(sys.includes('glossaryUpdates'));
    assert.ok(sys.includes('backgroundType'));
    assert.ok(sys.includes('never translate a lone letter "A" into "เอ"') || sys.includes('"A"'));
    assert.ok(sys.includes('เอ'));
  });

  it('builds General and Fantasy prompts cleanly and switches skipSfx instructions', () => {
    const genSys = buildSystemPrompt({ styleMode: 'ทั่วไป', skipSfx: true });
    assert.match(genSys, /ทั่วไป/);
    assert.match(genSys, /SKIP/i);

    const fanSys = buildSystemPrompt({ styleMode: 'แฟนตาซี', skipSfx: false });
    assert.match(fanSys, /แฟนตาซี/);
    assert.match(fanSys, /type="sfx"/);
    assert.ok(fanSys.includes('ผู้กล้า'));
  });

  it('injects glossary entries (Array or { entries }) and compacts previousContext in user prompt', () => {
    const glossaryObj = {
      entries: [
        { source: 'Lin Feng', target: 'หลินเฟิง', category: 'character', notes: 'protagonist' },
        { source: 'Azure Cloud Sect', target: 'สำนักเมฆาคราม', category: 'sect' },
      ],
    };
    const formattedGlossary = formatGlossaryForPrompt(glossaryObj);
    assert.ok(formattedGlossary.includes('"Lin Feng" => "หลินเฟิง" [character] (protagonist)'));
    assert.ok(formattedGlossary.includes('"Azure Cloud Sect" => "สำนักเมฆาคราม" [sect]'));

    const longCtx = Array.from({ length: 12 }, (_, idx) => ({
      speaker: `Char${idx}`,
      thaiText: `บทสนทนายาวมากเพื่อทดสอบการตัดข้อความ ${idx} ` + 'ก'.repeat(60),
    }));
    const compactCtx = formatPreviousContext(longCtx, { maxItems: 5, maxChars: 240 });
    assert.ok(compactCtx.length <= 240);
    assert.ok(compactCtx.includes('Char11'));
    assert.equal(compactCtx.includes('Char0'), false);

    const userPrompt = buildUserPrompt({
      glossaryEntries: glossaryObj,
      previousContext: [{ speaker: 'Lin Feng', thaiText: 'เจ้ากล้าดียังไง!' }],
      styleMode: 'wuxia',
      skipSfx: true,
    });
    assert.ok(userPrompt.includes('JSON'), 'User prompt must include literal "JSON"');
    assert.ok(userPrompt.includes('Active Series Glossary'));
    assert.ok(userPrompt.includes('หลินเฟิง'));
    assert.ok(userPrompt.includes('Previous Panel Context'));
    assert.ok(userPrompt.includes('เจ้ากล้าดียังไง!'));
    assert.equal(RESPONSE_JSON_SCHEMA.properties.regions.type, 'array');
  });
});

describe('M2 Filters (filters.js)', () => {
  it('extracts JSON from raw strings, markdown fences, prose wrappers, trailing commas, and bare arrays', () => {
    const fenced = 'Here is the translation:\n```json\n{"regions":[{"box":[10,20,100,200],"type":"dialogue","sourceText":"Hi","thaiText":"สวัสดี","backgroundType":"solid"}],"glossaryUpdates":[]}\n```\nDone!';
    const parsedFenced = extractJsonFromText(fenced);
    assert.equal(parsedFenced.regions[0].thaiText, 'สวัสดี');

    // Braces inside dialogue string and surrounding prose
    const proseWithBraces = 'Output {note}: {"regions":[{"box":[0,0,50,50],"type":"dialogue","sourceText":"{test}","thaiText":"{ทดสอบ}","backgroundType":"solid",}],"glossaryUpdates":[]} end.';
    const parsedProse = extractJsonFromText(proseWithBraces);
    assert.equal(parsedProse.regions[0].thaiText, '{ทดสอบ}');

    // Bare array fallback
    const bareArr = 'Result:\n[{"box":[10,10,90,90],"type":"narration","sourceText":"Later","thaiText":"ต่อมา","backgroundType":"complex"}]';
    const parsedArr = extractJsonFromText(bareArr);
    assert.ok(Array.isArray(parsedArr));
    assert.equal(parsedArr[0].thaiText, 'ต่อมา');

    assert.throws(() => extractJsonFromText(''), SyntaxError);
    assert.throws(() => extractJsonFromText('not valid json at all'), SyntaxError);
  });

  it('clamps normalized [0..1000] boxes and rejects invalid or degenerate boxes', () => {
    assert.deepEqual(clampNormalizedBox([-20, 50, 1200, 999]), [0, 50, 1000, 999]);
    assert.equal(clampNormalizedBox([-50, 0, -5, 100]), null);
    assert.equal(clampNormalizedBox([100, 200, 100, 300]), null);
    assert.equal(clampNormalizedBox([300, 200, 100, 400]), null);
    assert.equal(clampNormalizedBox([10, 20, NaN, 40]), null);
    assert.equal(clampNormalizedBox([10, 20, 30]), null);
  });

  it('filters out stray single letters/OCR noise including lone "A" -> "เอ" while keeping real short dialogue', () => {
    assert.equal(isStrayNoiseRegion({ sourceText: 'A', thaiText: 'เอ' }), true);
    assert.equal(isStrayNoiseRegion({ sourceText: 'a', thaiText: 'เอ' }), true);
    assert.equal(isStrayNoiseRegion({ sourceText: 'I', thaiText: 'ไอ' }), true);
    assert.equal(isStrayNoiseRegion({ sourceText: '.', thaiText: '.' }), true);
    assert.equal(isStrayNoiseRegion({ sourceText: '', thaiText: 'เอ' }), true);
    assert.equal(isStrayNoiseRegion({ sourceText: 'Hello', thaiText: '' }), true);
    assert.equal(isStrayNoiseRegion({ sourceText: '...', thaiText: '...' }), false);
    assert.equal(isStrayNoiseRegion({ sourceText: 'No!', thaiText: 'ไม่!' }), false);
    assert.equal(isStrayNoiseRegion({ sourceText: '死', thaiText: 'ตายซะ' }), false);

    const filtered = filterRegions([
      { box: [10, 10, 50, 50], type: 'dialogue', sourceText: 'A', thaiText: 'เอ', backgroundType: 'solid' },
      { box: [10, 60, 50, 100], type: 'dialogue', sourceText: 'No!', thaiText: 'ไม่นะ!', backgroundType: 'solid' },
    ], { skipSfx: true, styleMode: 'general' });

    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].thaiText, 'ไม่นะ!');
  });

  it('enforces skipSfx toggle accurately without dropping real dialogue exclamations', () => {
    assert.equal(isPureSfxText('BOOM!'), true);
    assert.equal(isPureSfxText('STEP'), true);
    assert.equal(isPureSfxText('*SWISH*'), true);
    assert.equal(isPureSfxText('STOP!'), false);
    assert.equal(isPureSfxText('RUN!'), false);

    const raw = [
      { box: [10, 10, 100, 100], type: 'sfx', sourceText: 'BOOM', thaiText: 'ตูม!', backgroundType: 'complex' },
      { box: [110, 10, 180, 120], type: 'dialogue', sourceText: 'STEP', thaiText: 'ตึก', backgroundType: 'complex' },
      { box: [200, 10, 300, 200], type: 'dialogue', sourceText: 'STOP!', thaiText: 'หยุดเดี๋ยวนี้!', backgroundType: 'solid' },
    ];

    const skipped = filterRegions(raw, { skipSfx: true, styleMode: 'general' });
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0].sourceText, 'STOP!');

    const kept = filterRegions(raw, { skipSfx: false, styleMode: 'general' });
    assert.equal(kept.length, 3);
  });

  it('sanitizes Wuxia text with Intl.Segmenter while preserving ขอบคุณ, คุณชาย, คะเน, ผมยาว', () => {
    assert.equal(sanitizeWuxiaText('คุณเป็นใครครับ'), 'ท่านเป็นใคร');
    assert.equal(sanitizeWuxiaText('ผมไม่ยอมหรอกครับ'), 'ข้าไม่ยอมหรอก');
    assert.equal(sanitizeWuxiaText('ดิฉันขอโทษค่ะ'), 'ข้าขอโทษ');
    assert.equal(sanitizeWuxiaText('ใช่ไหมคะ?'), 'ใช่ไหม?');
    assert.equal(sanitizeWuxiaText('ขอบคุณครับ'), 'ขอบคุณ');
    assert.equal(sanitizeWuxiaText('คุณชายระวังตัวด้วย'), 'คุณชายระวังตัวด้วย');
    assert.equal(sanitizeWuxiaText('ผมยาวมาก'), 'ผมยาวมาก');
    assert.equal(sanitizeWuxiaText('คะเนดูแล้ว'), 'คะเนดูแล้ว');

    const wuxiaRegions = filterRegions([
      { box: [10, 10, 100, 200], type: 'dialogue', sourceText: 'Who are you?', thaiText: 'คุณเป็นใครครับ', backgroundType: 'solid' },
      { box: [120, 10, 220, 200], type: 'dialogue', sourceText: 'Thank you!', thaiText: 'ขอบคุณครับ', backgroundType: 'solid' },
    ], { styleMode: 'กำลังภายใน', skipSfx: true });

    assert.equal(wuxiaRegions[0].thaiText, 'ท่านเป็นใคร');
    assert.equal(wuxiaRegions[1].thaiText, 'ขอบคุณ');

    // Non-wuxia modes must leave polite particles untouched
    const generalRegions = filterRegions([
      { box: [10, 10, 100, 200], type: 'dialogue', sourceText: 'Who are you?', thaiText: 'คุณเป็นใครครับ', backgroundType: 'solid' },
    ], { styleMode: 'general', skipSfx: true });
    assert.equal(generalRegions[0].thaiText, 'คุณเป็นใครครับ');
  });

  it('normalizes glossaryUpdates and strips stray single-letter entries', () => {
    const cleaned = normalizeGlossaryUpdates([
      { source: 'A', target: 'เอ', category: 'term' },
      { source: '  Elder Han  ', target: '  ผู้อาวุโสหาน  ', category: 'TITLE', notes: ' sect elder ' },
      { source: '', target: 'ว่าง' },
    ]);
    assert.deepEqual(cleaned, [
      { source: 'Elder Han', target: 'ผู้อาวุโสหาน', category: 'title', notes: 'sect elder' },
    ]);
  });
});
