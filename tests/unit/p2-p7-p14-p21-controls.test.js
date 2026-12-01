import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_SETTINGS, computeSettingsHash } from '../../src/shared/constants.js';
import { createMemoryStorageArea, getSettings, saveSettings } from '../../src/shared/storage.js';
import {
  buildReaderImageFilter,
  extractSiteHostname,
  findNextChapterLink,
  isAutoTranslateEnabledForUrl,
  toggleAutoTranslateSite,
} from '../../src/shared/readerHelpers.js';

describe('P2/P7/P14/P21 Reading & Controls Helpers & Settings', () => {
  it('normalizes and bounds new reading/control settings without changing computeSettingsHash', async () => {
    const baseHash = computeSettingsHash(DEFAULT_SETTINGS, []);
    const area = createMemoryStorageArea();

    const saved = await saveSettings(
      {
        autoTranslateSites: ['https://Manga.Test/ch-1', 'other.site', 'manga.test'],
        autoScrollSpeed: 999,
        nightDimmer: 40,
        warmPaper: true,
        hideClutter: false,
      },
      area,
    );

    assert.deepEqual(saved.autoTranslateSites, ['manga.test', 'other.site']);
    assert.equal(saved.autoScrollSpeed, 300);
    assert.equal(saved.nightDimmer, 70);
    assert.equal(saved.warmPaper, true);
    assert.equal(saved.hideClutter, false);

    const reloaded = await getSettings(area);
    assert.deepEqual(reloaded.autoTranslateSites, ['manga.test', 'other.site']);
    assert.equal(computeSettingsHash(reloaded, []), baseHash);
  });

  it('extracts hostnames and toggles per-site auto-translate cleanly', () => {
    assert.equal(extractSiteHostname('https://ReadManga.Example/series/1/ch-2'), 'readmanga.example');
    assert.equal(extractSiteHostname('chrome://extensions'), '');

    let sites = toggleAutoTranslateSite('https://site-a.com/ch-1', [], true);
    assert.equal(isAutoTranslateEnabledForUrl('https://site-a.com/ch-2', sites), true);
    assert.equal(isAutoTranslateEnabledForUrl('https://site-b.com/ch-1', sites), false);

    sites = toggleAutoTranslateSite('https://site-a.com/ch-2', sites, false);
    assert.equal(isAutoTranslateEnabledForUrl('https://site-a.com/ch-2', sites), false);
  });

  it('builds Night Dimmer and Warm Paper CSS filters accurately', () => {
    assert.equal(buildReaderImageFilter({ nightDimmer: 100, warmPaper: false }), 'none');
    assert.equal(
      buildReaderImageFilter({ nightDimmer: 80, warmPaper: false }),
      'brightness(0.80)',
    );
    assert.equal(
      buildReaderImageFilter({ nightDimmer: 50, warmPaper: true }),
      'brightness(0.70) sepia(0.18) saturate(0.92)',
    );
  });

  it('finds Next Chapter links while excluding Prev/Home/same-page links', () => {
    const currentUrl = 'https://manga.test/series/hero/chapter-1';
    const next = findNextChapterLink(
      [
        { href: 'https://manga.test/series/hero', text: 'สารบัญ' },
        { href: 'https://manga.test/series/hero/chapter-0', text: 'ตอนก่อนหน้า', className: 'prev-btn' },
        { href: '#top', text: 'Next' },
        { href: '/series/hero/chapter-2', text: 'ตอนถัดไป →', className: 'next-chapter' },
      ],
      currentUrl,
    );
    assert.ok(next);
    assert.equal(next.href, 'https://manga.test/series/hero/chapter-2');

    const byRel = findNextChapterLink(
      [
        { href: '/series/hero/chapter-1', text: 'Current' },
        { href: '/series/hero/chapter-2', text: 'Ch 2', rel: 'next' },
      ],
      currentUrl,
    );
    assert.equal(byRel?.href, 'https://manga.test/series/hero/chapter-2');
  });
});
