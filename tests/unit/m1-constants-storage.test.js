import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  PROVIDERS,
  STYLE_MODES,
  STYLE_LABELS,
  FONT_SIZE_PRESETS,
  DEFAULT_SETTINGS,
  STORAGE_KEYS,
  computeSettingsHash,
} from '../../src/shared/constants.js';
import {
  createMemoryStorageArea,
  getSettings,
  normalizeSettings,
  saveSettings,
} from '../../src/shared/storage.js';

describe('M1 Constants & computeSettingsHash', () => {
  it('exports frozen provider, style, preset, and default constants', () => {
    assert.ok(Object.isFrozen(PROVIDERS));
    assert.ok(Object.isFrozen(STYLE_MODES));
    assert.ok(Object.isFrozen(STYLE_LABELS));
    assert.ok(Object.isFrozen(FONT_SIZE_PRESETS));
    assert.ok(Object.isFrozen(DEFAULT_SETTINGS));

    assert.deepEqual(PROVIDERS, { GEMINI: 'gemini', CLAUDE: 'claude', OPENAI: 'openai' });
    assert.deepEqual(STYLE_MODES, { WUXIA: 'wuxia', GENERAL: 'general', FANTASY: 'fantasy' });
    assert.deepEqual(STYLE_LABELS, {
      wuxia: 'กำลังภายใน',
      general: 'ทั่วไป',
      fantasy: 'แฟนตาซี',
    });
    assert.deepEqual(FONT_SIZE_PRESETS, { small: 0.85, medium: 1.0, large: 1.2 });
    assert.equal(DEFAULT_SETTINGS.provider, 'gemini');
    assert.equal(DEFAULT_SETTINGS.styleMode, 'wuxia');
    assert.equal(DEFAULT_SETTINGS.skipSfx, true);
    assert.equal(DEFAULT_SETTINGS.maxApiWidth, 1000);
    assert.equal(DEFAULT_SETTINGS.jpegQuality, 0.82);
  });

  it('produces real SHA-256 hex digest deterministic across key insertion order', () => {
    const hashA = computeSettingsHash(
      {
        provider: 'openai',
        model: 'gpt-4o',
        baseUrl: 'https://api.example.com/v1/',
        styleMode: 'wuxia',
        skipSfx: true,
        maxApiWidth: 1000,
        jpegQuality: 0.82,
      },
      [
        { id: '1', source: 'Elder Lin', target: 'ผู้อาวุโสหลิน', category: 'character', notes: 'sect elder' },
        { id: '2', source: 'Azure Cloud Sect', target: 'สำนักเมฆคราม', category: 'sect', notes: '' },
      ],
    );

    const hashB = computeSettingsHash(
      {
        jpegQuality: 0.82,
        maxApiWidth: 1000,
        skipSfx: true,
        styleMode: 'wuxia',
        baseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o',
        provider: 'OPENAI',
      },
      [
        // Different order & different id
        { id: '999', source: 'Azure Cloud Sect', target: 'สำนักเมฆคราม', category: 'SECT', notes: '' },
        { id: '888', source: 'Elder Lin', target: 'ผู้อาวุโสหลิน', category: 'character', notes: 'sect elder' },
      ],
    );

    assert.match(hashA, /^[0-9a-f]{64}$/);
    assert.equal(hashA, hashB);

    // Cross-check against Node crypto SHA-256 on canonical payload
    const canonical = JSON.stringify([
      'openai',
      'gpt-4o',
      'https://api.example.com/v1',
      'wuxia',
      true,
      1000,
      0.82,
      [
        ['Azure Cloud Sect', 'สำนักเมฆคราม', 'sect', ''],
        ['Elder Lin', 'ผู้อาวุโสหลิน', 'character', 'sect elder'],
      ],
    ]);
    const expected = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    assert.equal(hashA, expected);
  });

  it('excludes fontSize, fontScale, and apiKey from settings hash', () => {
    const base = computeSettingsHash(
      { ...DEFAULT_SETTINGS, apiKey: 'secret-key-1', fontSize: 'small', fontScale: 0.85 },
      [],
    );
    const changedFontAndKey = computeSettingsHash(
      { ...DEFAULT_SETTINGS, apiKey: 'secret-key-2', fontSize: 'large', fontScale: 1.85 },
      [],
    );
    assert.equal(base, changedFontAndKey);
  });

  it('changes hash when translation-affecting settings or glossary entries change', () => {
    const base = computeSettingsHash(DEFAULT_SETTINGS, [
      { source: 'Senior Brother', target: 'ศิษย์พี่', category: 'title' },
    ]);

    assert.notEqual(base, computeSettingsHash({ ...DEFAULT_SETTINGS, provider: 'claude' }, [{ source: 'Senior Brother', target: 'ศิษย์พี่', category: 'title' }]));
    assert.notEqual(base, computeSettingsHash({ ...DEFAULT_SETTINGS, model: 'gemini-2.5-pro' }, [{ source: 'Senior Brother', target: 'ศิษย์พี่', category: 'title' }]));
    assert.notEqual(base, computeSettingsHash({ ...DEFAULT_SETTINGS, baseUrl: 'https://proxy.local/v1' }, [{ source: 'Senior Brother', target: 'ศิษย์พี่', category: 'title' }]));
    assert.notEqual(base, computeSettingsHash({ ...DEFAULT_SETTINGS, styleMode: 'fantasy' }, [{ source: 'Senior Brother', target: 'ศิษย์พี่', category: 'title' }]));
    assert.notEqual(base, computeSettingsHash({ ...DEFAULT_SETTINGS, skipSfx: false }, [{ source: 'Senior Brother', target: 'ศิษย์พี่', category: 'title' }]));
    assert.notEqual(base, computeSettingsHash({ ...DEFAULT_SETTINGS, maxApiWidth: 800 }, [{ source: 'Senior Brother', target: 'ศิษย์พี่', category: 'title' }]));
    assert.notEqual(base, computeSettingsHash({ ...DEFAULT_SETTINGS, jpegQuality: 0.7 }, [{ source: 'Senior Brother', target: 'ศิษย์พี่', category: 'title' }]));
    assert.notEqual(base, computeSettingsHash(DEFAULT_SETTINGS, [{ source: 'Senior Brother', target: 'พี่ใหญ่', category: 'title' }]));
    assert.notEqual(base, computeSettingsHash(DEFAULT_SETTINGS, null));
  });

  it('matches normalizeSettings parity for maxApiWidth <= 0, invalid/uppercase baseUrl, and invalid provider/styleMode', () => {
    const rawCases = [
      { ...DEFAULT_SETTINGS, maxApiWidth: 0 },
      { ...DEFAULT_SETTINGS, maxApiWidth: -100 },
      { ...DEFAULT_SETTINGS, maxApiWidth: Number.NaN },
      { ...DEFAULT_SETTINGS, maxApiWidth: '' },
      { ...DEFAULT_SETTINGS, baseUrl: 'javascript:alert(1)' },
      { ...DEFAULT_SETTINGS, baseUrl: 'HTTPS://API.OPENAI.COM/v1/' },
      { ...DEFAULT_SETTINGS, provider: 'unknown-ai', styleMode: 'sci-fi' },
      { ...DEFAULT_SETTINGS, styleMode: 'กำลังภายใน', jpegQuality: '' },
      { ...DEFAULT_SETTINGS, styleMode: 'แฟนตาซี', jpegQuality: Number.POSITIVE_INFINITY },
      { ...DEFAULT_SETTINGS, fontSize: 'large', fontScale: 2.0, apiKey: 'secret-abc' },
    ];

    for (const raw of rawCases) {
      const normalized = normalizeSettings(raw, DEFAULT_SETTINGS);
      assert.equal(
        computeSettingsHash(raw, []),
        computeSettingsHash(normalized, []),
        `Hash parity failed for ${JSON.stringify(raw)}`,
      );
    }

    // Specifically verify maxApiWidth <= 0 falls back to 1000 (not clamped to 320)
    assert.equal(
      computeSettingsHash({ ...DEFAULT_SETTINGS, maxApiWidth: 0 }, []),
      computeSettingsHash({ ...DEFAULT_SETTINGS, maxApiWidth: 1000 }, []),
    );
    assert.notEqual(
      computeSettingsHash({ ...DEFAULT_SETTINGS, maxApiWidth: 0 }, []),
      computeSettingsHash({ ...DEFAULT_SETTINGS, maxApiWidth: 320 }, []),
    );

    // Uppercase baseUrl hashes identically to lowercase baseUrl without trailing slash
    assert.equal(
      computeSettingsHash({ ...DEFAULT_SETTINGS, baseUrl: 'HTTPS://API.OPENAI.COM/v1/' }, []),
      computeSettingsHash({ ...DEFAULT_SETTINGS, baseUrl: 'https://api.openai.com/v1' }, []),
    );

    // Invalid javascript: baseUrl hashes identically to empty baseUrl
    assert.equal(
      computeSettingsHash({ ...DEFAULT_SETTINGS, baseUrl: 'javascript:alert(1)' }, []),
      computeSettingsHash({ ...DEFAULT_SETTINGS, baseUrl: '' }, []),
    );
  });
});

describe('M1 Settings Storage', () => {
  it('returns a fresh copy of DEFAULT_SETTINGS when storage is empty', async () => {
    const area = createMemoryStorageArea();
    const s1 = await getSettings(area);
    assert.deepEqual(s1, DEFAULT_SETTINGS);
    s1.provider = 'claude';
    const s2 = await getSettings(area);
    assert.equal(s2.provider, 'gemini');
  });

  it('persists partial updates and syncs fontSize and fontScale for both partial and spread updates', async () => {
    const area = createMemoryStorageArea();
    await saveSettings({ provider: 'claude', apiKey: 'sk-ant-123', styleMode: 'กำลังภายใน', skipSfx: false }, area);

    let current = await getSettings(area);
    assert.equal(current.provider, 'claude');
    assert.equal(current.apiKey, 'sk-ant-123');
    assert.equal(current.styleMode, 'wuxia');
    assert.equal(current.skipSfx, false);

    // Partial fontSize update
    await saveSettings({ fontSize: 'large' }, area);
    current = await getSettings(area);
    assert.equal(current.fontSize, 'large');
    assert.equal(current.fontScale, 1.2);

    // Spread update where fontSize changes while fontScale retains prior value
    await saveSettings({ ...current, fontSize: 'small' }, area);
    current = await getSettings(area);
    assert.equal(current.fontSize, 'small');
    assert.equal(current.fontScale, 0.85);

    // Custom fontScale update
    await saveSettings({ fontScale: 1.4 }, area);
    current = await getSettings(area);
    assert.equal(current.fontSize, 'custom');
    assert.equal(current.fontScale, 1.4);

    // Clamping custom fontScale
    await saveSettings({ fontScale: 9.0 }, area);
    current = await getSettings(area);
    assert.equal(current.fontScale, 2.5);
  });

  it('clamps numeric bounds and falls back on invalid provider, styleMode, or baseUrl', async () => {
    const area = createMemoryStorageArea();
    const saved = await saveSettings(
      {
        provider: 'unknown-provider',
        styleMode: 'sci-fi',
        baseUrl: 'javascript:alert(1)',
        maxApiWidth: 100,
        jpegQuality: 5,
      },
      area,
    );

    assert.equal(saved.provider, DEFAULT_SETTINGS.provider);
    assert.equal(saved.styleMode, DEFAULT_SETTINGS.styleMode);
    assert.equal(saved.baseUrl, '');
    assert.equal(saved.maxApiWidth, 320);
    assert.equal(saved.jpegQuality, 1.0);

    const savedValidUrl = await saveSettings({ baseUrl: 'https://openrouter.ai/api/v1/' }, area);
    assert.equal(savedValidUrl.baseUrl, 'https://openrouter.ai/api/v1');

    await assert.rejects(() => saveSettings(null, area), TypeError);
    await assert.rejects(() => saveSettings(['bad'], area), TypeError);
  });

  it('works seamlessly with chrome.storage.local-shaped Promise adapter and Node default fallback', async () => {
    const backing = {};
    const chromeLikeArea = {
      async get(key) {
        return key in backing ? { [key]: structuredClone(backing[key]) } : {};
      },
      async set(items) {
        Object.assign(backing, structuredClone(items));
      },
    };

    await saveSettings({ provider: 'openai', model: 'gpt-4o-mini' }, chromeLikeArea);
    assert.equal(backing[STORAGE_KEYS.SETTINGS].provider, 'openai');
    const loaded = await getSettings(chromeLikeArea);
    assert.equal(loaded.model, 'gpt-4o-mini');

    // Node fallback without passing storageArea
    const fallbackSaved = await saveSettings({ styleMode: 'แฟนตาซี' });
    assert.equal(fallbackSaved.styleMode, 'fantasy');
    const fallbackLoaded = await getSettings();
    assert.equal(fallbackLoaded.styleMode, 'fantasy');
  });
});
