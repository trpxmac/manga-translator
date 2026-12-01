/**
 * Targeted Re-translate Quick Presets (P30):
 * Lets users re-run a single panel with one click using a targeted strategy
 * (e.g. switch to fallback model, make Thai more natural, keep English names,
 * include SFX, or run stricter box detection).
 */

import { DEFAULT_SETTINGS } from '../shared/constants.js';
import { PROVIDER_DEFAULT_MODELS } from './providers.js';

export const RETRANSLATE_PRESETS = Object.freeze([
  Object.freeze({
    id: 'default',
    label: 'แปลใหม่ปกติ',
    description: 'แปลภาพนี้ใหม่อีกครั้งด้วยโมเดลและการตั้งค่าปัจจุบัน',
  }),
  Object.freeze({
    id: 'fallback_model',
    label: 'ลองโมเดลสำรอง',
    description: 'สลับไปใช้โมเดลสำรองที่ตั้งไว้ (หรือรุ่นที่ฉลาดขึ้น) เฉพาะภาพนี้',
  }),
  Object.freeze({
    id: 'natural_thai',
    label: 'ปรับสำนวนธรรมชาติขึ้น',
    description: 'เน้นสำนวนไทยที่ลื่นไหล เป็นธรรมชาติ และอ่านง่ายกว่าเดิม',
  }),
  Object.freeze({
    id: 'keep_english_terms',
    label: 'คงทับศัพท์อังกฤษ/ชื่อเฉพาะ',
    description: 'คงคำศัพท์/สกิล/ชื่อเฉพาะภาษาอังกฤษทับศัพท์หรือกำกับให้ตรงต้นฉบับ',
  }),
  Object.freeze({
    id: 'include_sfx',
    label: 'แปลเสียงประกอบ (SFX) ด้วย',
    description: 'บังคับแปลข้อความเสียงประกอบ (SFX) ในภาพนี้ด้วยแม้ตั้งข้าม SFX ไว้',
  }),
  Object.freeze({
    id: 'accurate_boxes',
    label: 'เน้นจับกรอบข้อความละเอียด',
    description: 'เปิด Sharpen + ตัวตรวจจับข้อความขั้นสูงเพื่อครอบกรอบข้อความให้แม่นขึ้น',
  }),
]);

const PRESET_MAP = new Map(RETRANSLATE_PRESETS.map((p) => [p.id, p]));

export function resolveFallbackModel(settings = {}) {
  const configured = typeof settings?.fallbackModel === 'string' ? settings.fallbackModel.trim() : '';
  if (configured) {
    return configured;
  }

  const provider = String(settings?.provider || DEFAULT_SETTINGS.provider).toLowerCase();
  const currentModel = String(
    settings?.model || PROVIDER_DEFAULT_MODELS[provider] || DEFAULT_SETTINGS.model,
  ).trim();

  if (provider === 'gemini') {
    if (/lite/i.test(currentModel)) {
      return 'gemini-2.5-flash';
    }
    return 'gemini-2.5-pro';
  }
  if (provider === 'claude') {
    return 'claude-sonnet-4-20250514';
  }
  if (provider === 'openai') {
    return 'gpt-4o';
  }
  return currentModel;
}

export function resolveRetranslatePreset(presetId = 'default', settings = {}) {
  const key = typeof presetId === 'string' && PRESET_MAP.has(presetId.trim())
    ? presetId.trim()
    : 'default';
  const meta = PRESET_MAP.get(key);

  const base = {
    id: meta.id,
    label: meta.label,
    modelOverride: null,
    skipSfxOverride: null,
    enhanceApiImageOverride: null,
    advancedLocalDetectorOverride: null,
    sliceTallPanelsOverride: null,
    instruction: '',
  };

  if (key === 'fallback_model') {
    return {
      ...base,
      modelOverride: resolveFallbackModel(settings),
      instruction:
        'Re-examine every speech bubble and floating caption carefully from scratch using improved visual reasoning.',
    };
  }

  if (key === 'natural_thai') {
    return {
      ...base,
      instruction:
        'Prioritize smooth, conversational, idiomatic Thai phrasing that feels natural for spoken comic dialogue rather than literal word-for-word translation.',
    };
  }

  if (key === 'keep_english_terms') {
    return {
      ...base,
      instruction:
        'Keep character names, skill/system names, ranks, and proper nouns close to English transliteration or keep key English terms clear instead of over-localizing them.',
    };
  }

  if (key === 'include_sfx') {
    return {
      ...base,
      skipSfxOverride: false,
      instruction:
        'Include visible sound effects / onomatopoeia (type="sfx") in this panel with punchy Thai SFX translations alongside dialogue and narration.',
    };
  }

  if (key === 'accurate_boxes') {
    return {
      ...base,
      enhanceApiImageOverride: true,
      advancedLocalDetectorOverride: true,
      sliceTallPanelsOverride: true,
      instruction:
        'Pay strict attention to tight, accurate bounding boxes [ymin, xmin, ymax, xmax] covering all strokes of every bubble, dark bubble, and floating caption without missing small text.',
    };
  }

  return base;
}
