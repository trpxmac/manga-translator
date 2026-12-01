/**
 * System and user prompt builders for Multi-Provider Vision AI manga/manhwa
 * translation into Thai.
 *
 * Enforces style modes (wuxia/general/fantasy), optional SFX skipping,
 * stray single-letter / OCR noise exclusion, per-series glossary injection,
 * and strict JSON schema output with 0..1000 normalized coordinates.
 */

import {
  DEFAULT_SETTINGS,
  STYLE_LABELS,
  STYLE_MODES,
  normalizeStyleMode,
} from '../shared/constants.js';

export const RESPONSE_JSON_SCHEMA = Object.freeze({
  type: 'object',
  required: ['regions', 'glossaryUpdates'],
  additionalProperties: false,
  properties: {
    regions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['box', 'type', 'sourceText', 'thaiText', 'backgroundType'],
        additionalProperties: false,
        properties: {
          box: {
            type: 'array',
            minItems: 4,
            maxItems: 4,
            items: { type: 'number', minimum: 0, maximum: 1000 },
          },
          type: { type: 'string', enum: ['dialogue', 'narration', 'sfx'] },
          sourceText: { type: 'string' },
          thaiText: { type: 'string' },
          backgroundType: { type: 'string', enum: ['solid', 'complex'] },
          speaker: { type: 'string' },
        },
      },
    },
    glossaryUpdates: {
      type: 'array',
      items: {
        type: 'object',
        required: ['source', 'target'],
        additionalProperties: false,
        properties: {
          source: { type: 'string' },
          target: { type: 'string' },
          category: { type: 'string' },
          notes: { type: 'string' },
        },
      },
    },
  },
});

/**
 * Resolves a style mode from English keys or Thai labels.
 * Empty/omitted values default to `DEFAULT_SETTINGS.styleMode` ('wuxia');
 * unrecognized explicit values fall back to 'general'.
 */
export function resolveStyleMode(styleMode) {
  if (styleMode === undefined || styleMode === null || String(styleMode).trim() === '') {
    return DEFAULT_SETTINGS.styleMode;
  }
  return normalizeStyleMode(styleMode, STYLE_MODES.GENERAL);
}

function extractGlossaryArray(glossaryEntries) {
  if (Array.isArray(glossaryEntries)) {
    return glossaryEntries;
  }
  if (glossaryEntries && Array.isArray(glossaryEntries.entries)) {
    return glossaryEntries.entries;
  }
  return [];
}

/**
 * Formats per-series glossary entries for prompt injection.
 */
export function formatGlossaryForPrompt(glossaryEntries) {
  const list = extractGlossaryArray(glossaryEntries);
  const lines = [];

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const source = String(entry.source ?? '').trim();
    const target = String(entry.target ?? '').trim();
    if (!source || !target) continue;
    const category = String(entry.category ?? 'term').trim() || 'term';
    const notes = String(entry.notes ?? '').trim();
    lines.push(`- "${source}" => "${target}" [${category}]${notes ? ` (${notes})` : ''}`);
  }

  return lines.join('\n');
}

/**
 * Formats recent previous-panel dialogue/narration context compactly.
 */
export function formatPreviousContext(
  previousContext,
  { maxItems = 8, maxChars = 600 } = {},
) {
  if (!previousContext) return '';

  let formatted = '';
  if (typeof previousContext === 'string') {
    formatted = previousContext.trim();
  } else if (Array.isArray(previousContext)) {
    const slice = previousContext.slice(-Math.max(1, maxItems));
    const lines = [];
    for (const item of slice) {
      if (typeof item === 'string') {
        const t = item.trim();
        if (t) lines.push(`- ${t}`);
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const thai = String(item.thaiText ?? '').trim();
      const source = String(item.sourceText ?? '').trim();
      const speaker = String(item.speaker ?? '').trim();
      const body = thai || source;
      if (!body) continue;
      lines.push(speaker ? `- [${speaker}]: ${body}` : `- ${body}`);
    }
    const kept = [];
    let totalLen = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      const extra = kept.length > 0 ? line.length + 1 : line.length;
      if (totalLen + extra > maxChars && kept.length > 0) {
        break;
      }
      kept.unshift(line);
      totalLen += extra;
    }
    formatted = kept.join('\n');
  }

  if (!formatted) return '';
  if (formatted.length > maxChars) {
    return `${formatted.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
  }
  return formatted;
}

function buildStyleInstructions(mode) {
  const label = STYLE_LABELS[mode] || STYLE_LABELS[STYLE_MODES.GENERAL];

  if (mode === STYLE_MODES.WUXIA) {
    return [
      `Translation Style: Wuxia / Murim (${label} / mode="${mode}")`,
      '- Use classical martial-arts / historical Chinese-Thai wuxia register.',
      '- REQUIRED pronouns & titles where appropriate: ข้า, เจ้า, ท่าน, ศิษย์พี่, ศิษย์น้อง, ผู้น้อย, จอมยุทธ์, ผู้อาวุโส, เจ้าสำนัก.',
      '- STRICTLY FORBIDDEN modern polite particles and modern pronouns: NEVER use ครับ, ค่ะ, คะ, คุณ, ผม, or ดิฉัน in dialogue.',
      '- Keep speech concise, punchy, and fitting the speaker hierarchy shown in the artwork.',
    ].join('\n');
  }

  if (mode === STYLE_MODES.FANTASY) {
    return [
      `Translation Style: Fantasy (${label} / mode="${mode}")`,
      '- Use dramatic heroic / medieval / isekai fantasy Thai register.',
      '- Match character rank and tone using fitting fantasy terms and pronouns such as ข้า, เจ้า, ท่าน, ผู้กล้า, จอมเวท, อัศวิน, or casual modern Thai where appropriate for modern characters.',
      '- Keep dialogue natural, vivid, and concise enough to fit inside speech bubbles.',
    ].join('\n');
  }

  return [
    `Translation Style: General (${label} / mode="${mode}")`,
    '- Use natural colloquial Thai (ภาษาพูด) tailored to each speaker\'s age, gender, emotion, and relationship shown in the panel.',
    '- Keep phrasing concise and natural for speech bubbles; avoid stiff textbook translations.',
  ].join('\n');
}

function buildSfxInstructions(skipSfx) {
  if (skipSfx) {
    return [
      'Sound Effects (SFX) Rule — skipSfx=true:',
      '- SKIP and OMIT all pure sound effects / onomatopoeia (such as STEP, BOOM, SWISH, CRASH, WHOOSH, THUD, CLANG, SLASH, BAM, POW).',
      '- Do NOT output pure SFX in "regions", and NEVER misclassify pure SFX as dialogue or narration.',
    ].join('\n');
  }

  return [
    'Sound Effects (SFX) Rule — skipSfx=false:',
    '- Include visible sound effects with type="sfx" and translate/adapt them naturally into punchy Thai comic SFX (e.g., BOOM -> ตูม!, STEP -> ตึก, SWISH -> ฟึ่บ!).',
  ].join('\n');
}

/**
 * Builds the Vision AI system prompt enforcing style, SFX, stray-letter,
 * visual context, glossary, and JSON schema rules.
 */
export function buildSystemPrompt({
  styleMode,
  skipSfx = true,
  glossaryEntries = [],
} = {}) {
  const mode = resolveStyleMode(styleMode);
  const effectiveSkipSfx = Boolean(skipSfx);
  const formattedGlossary = formatGlossaryForPrompt(glossaryEntries);

  const sections = [
    'You are an expert manga/manhwa/webtoon visual translator specializing in natural Thai localization.',
    'Analyze the full comic panel image (art, character expressions, bubble tails, posture, and narration boxes) to understand who is speaking to whom before translating.',
    '',
    buildStyleInstructions(mode),
    '',
    buildSfxInstructions(effectiveSkipSfx),
    '',
    'Stray Single-Letter & OCR Noise Exclusion Rule:',
    '- Completely IGNORE isolated stray single ASCII letters, stray digits, scan dust, or punctuation artifacts (such as lone "A", "a", "I", "O", ".", "-", "/").',
    '- NEVER translate a lone letter "A" into "เอ", and NEVER create regions for isolated single-letter noise.',
    '',
    'Character Names, Context & Glossary Updates:',
    '- Translate or transliterate character names, sects, martial arts skills, and titles naturally into Thai.',
    '- Follow any provided series glossary entries strictly for consistency across chapters.',
    '- Whenever you introduce or encounter a recurring character name, sect, title, or special term not already in the glossary, add it to "glossaryUpdates".',
    '',
    'Background Classification & Tight Bounding Boxes:',
    '- Use normalized coordinates [ymin, xmin, ymax, xmax] as integers from 0 to 1000 (ymin=top, xmin=left, ymax=bottom, xmax=right, with ymax > ymin and xmax > xmin).',
    '- Enclose ALL characters of each text block completely with a slight comfortable margin inside the speech bubble so no left or right edge letters are left uncovered.',
    '- Carefully verify vertical (ymin, ymax) and horizontal (xmin, xmax) alignment on tall vertical webtoon strips so every box sits directly over its own speech bubble or text block, NEVER shifted onto artwork or faces above/below.',
    '- Set backgroundType to "solid" for clean uniform-color speech bubbles/boxes, or "complex" for floating text over gradients, mist, screentones, or artwork.',
    '',
    'Strict JSON Output Format:',
    '- Respond with ONLY valid JSON (no markdown fences or commentary outside the JSON object).',
    '- Exact JSON schema:',
    '  {',
    '    "regions": [',
    '      {',
    '        "box": [ymin, xmin, ymax, xmax],',
    '        "type": "dialogue" | "narration" | "sfx",',
    '        "sourceText": "original text",',
    '        "thaiText": "natural Thai translation",',
    '        "backgroundType": "solid" | "complex",',
    '        "speaker": "optional speaker name or role"',
    '      }',
    '    ],',
    '    "glossaryUpdates": [',
    '      { "source": "original term", "target": "Thai term", "category": "character|sect|title|skill|term", "notes": "optional note" }',
    '    ]',
    '  }',
  ];

  if (formattedGlossary) {
    sections.push(
      '',
      'Active Series Glossary (MUST follow these exact Thai renderings):',
      formattedGlossary,
    );
  }

  return sections.join('\n');
}

/**
 * Builds the Vision AI user prompt injecting active series glossary,
 * previous panel context, active mode/SFX reminders, and JSON requirement.
 */
export function buildUserPrompt({
  glossaryEntries = [],
  previousContext = '',
  styleMode,
  skipSfx = true,
  detectedBubbles = [],
  customInstruction = '',
} = {}) {
  const mode = resolveStyleMode(styleMode);
  const label = STYLE_LABELS[mode] || STYLE_LABELS[STYLE_MODES.GENERAL];
  const effectiveSkipSfx = Boolean(skipSfx);
  const formattedGlossary = formatGlossaryForPrompt(glossaryEntries);
  const formattedContext = formatPreviousContext(previousContext);

  const parts = [
    `Translate all valid comic text in this panel image into Thai using style "${label}" (${mode}).`,
    effectiveSkipSfx
      ? 'SFX mode: Skip and omit pure sound effects (e.g., STEP, BOOM, SWISH).'
      : 'SFX mode: Include sound effects as type="sfx" with natural Thai SFX.',
    'Ignore stray single-letter noise (never translate lone "A" to "เอ").',
  ];

  if (formattedGlossary) {
    parts.push(
      '',
      'Active Series Glossary (MUST follow):',
      formattedGlossary,
    );
  }

  if (formattedContext) {
    parts.push(
      '',
      'Previous Panel Context (continuity reference only — translate ONLY text visible in the current image, never copy previous lines):',
      formattedContext,
    );
  }

  if (Array.isArray(detectedBubbles) && detectedBubbles.length > 0) {
    const bubbleLines = detectedBubbles
      .filter((b) => b && Number.isInteger(b.id) && Array.isArray(b.box) && b.box.length === 4)
      .map((b) => `- Bubble #${b.id}: box [${b.box.join(', ')}]`);
    if (bubbleLines.length > 0) {
      parts.push(
        '',
        'Detected Speech Bubbles (numbered red boxes in the image):',
        ...bubbleLines,
        'For any comic text inside a numbered red box, include "bubbleId": <number> and use that exact bubble box (omit "bubbleId" for floating text outside red boxes).',
      );
    }
  }

  if (typeof customInstruction === 'string' && customInstruction.trim()) {
    parts.push(
      '',
      'Targeted Re-translate Instruction (HIGH PRIORITY for this panel):',
      customInstruction.trim(),
    );
  }

  parts.push(
    '',
    'Return ONLY a valid JSON object matching { "regions": [{ "bubbleId": 1, "box": [ymin, xmin, ymax, xmax], "type": "dialogue"|"narration"|"sfx", "sourceText": "...", "thaiText": "...", "backgroundType": "solid"|"complex", "speaker": "..." }], "glossaryUpdates": [{ "source": "...", "target": "...", "category": "...", "notes": "..." }] } with 0..1000 normalized coordinates.',
  );

  return parts.join('\n');
}
