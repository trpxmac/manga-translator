/**
 * Side Panel UI Controller & Continuous-Scroll Reader for Thai Manga Translator.
 */

import { DEFAULT_SETTINGS, computeSettingsHash } from '../shared/constants.js';
import { getSettings, saveSettings } from '../shared/storage.js';
import {
  buildPanelCacheKey,
  deleteCachedPanel,
  getCachedChapterPanels,
  getCachedPanel,
  normalizeChapterUrl,
  setCachedPanel,
} from '../shared/cache.js';
import {
  deriveSeriesPrefix,
  findMatchingGlossary,
  saveGlossary,
} from '../shared/glossary.js';
import { PROVIDER_DEFAULT_MODELS, isAbortError } from '../ai/providers.js';
import { translatePanel } from '../ai/translator.js';
import { loadBundledThaiFonts } from '../render/fontLoader.js';
import { renderTranslatedPanel } from '../render/canvasRenderer.js';

const els = {
  translateBtn: document.getElementById('translate-btn'),
  stopBtn: document.getElementById('stop-btn'),
  toggleOriginalBtn: document.getElementById('toggle-original-btn'),
  fontSizeSelect: document.getElementById('font-size-select'),
  settingsToggleBtn: document.getElementById('settings-toggle-btn'),
  glossaryToggleBtn: document.getElementById('glossary-toggle-btn'),
  progressBar: document.getElementById('progress-bar'),
  progressText: document.getElementById('progress-text'),
  progressPercent: document.getElementById('progress-percent'),
  statusMessage: document.getElementById('status-message'),

  settingsPanel: document.getElementById('settings-panel'),
  providerSelect: document.getElementById('provider-select'),
  apiKeyInput: document.getElementById('api-key-input'),
  baseUrlInput: document.getElementById('base-url-input'),
  modelInput: document.getElementById('model-input'),
  styleModeSelect: document.getElementById('style-mode-select'),
  skipSfxCheckbox: document.getElementById('skip-sfx-checkbox'),
  overlayInPageCheckbox: document.getElementById('overlay-in-page-checkbox'),
  sliceTallPanelsCheckbox: document.getElementById('slice-tall-panels-checkbox'),
  saveSettingsBtn: document.getElementById('save-settings-btn'),

  glossaryPanel: document.getElementById('glossary-panel'),
  glossaryPrefixInput: document.getElementById('glossary-prefix-input'),
  glossarySourceInput: document.getElementById('glossary-source-input'),
  glossaryTargetInput: document.getElementById('glossary-target-input'),
  glossaryCategorySelect: document.getElementById('glossary-category-select'),
  glossaryNotesInput: document.getElementById('glossary-notes-input'),
  glossaryAddBtn: document.getElementById('glossary-add-btn'),
  glossaryList: document.getElementById('glossary-list'),
  glossarySaveBtn: document.getElementById('glossary-save-btn'),

  readerContainer: document.getElementById('reader-container'),
};

let currentSettings = { ...DEFAULT_SETTINGS };
let currentChapterUrl = '';
let currentTabId = null;
let glossaryDraftEntries = [];
let panelStates = [];
let isShowingOriginal = false;
let currentAbortController = null;
let activeRunId = 0;
let fontRenderGeneration = 0;

function getEffectiveSettings(settings = currentSettings) {
  const hasExplicitModel =
    typeof settings?.model === 'string' && settings.model.trim().length > 0;
  const effectiveModel = hasExplicitModel
    ? settings.model.trim()
    : PROVIDER_DEFAULT_MODELS[settings?.provider] || DEFAULT_SETTINGS.model;
  return {
    ...settings,
    model: effectiveModel,
  };
}

function setStatusMessage(message = '', isError = false) {
  if (!message) {
    els.statusMessage.hidden = true;
    els.statusMessage.textContent = '';
    els.statusMessage.classList.remove('is-error');
    return;
  }
  els.statusMessage.hidden = false;
  els.statusMessage.textContent = message;
  els.statusMessage.classList.toggle('is-error', Boolean(isError));
}

function updateProgress(current, total, suffix = '') {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safeCurrent = Math.max(0, Math.min(safeTotal, Number(current) || 0));
  const pct = safeTotal > 0 ? Math.round((safeCurrent / safeTotal) * 100) : 0;
  const countStr = suffix ? `${safeCurrent} / ${safeTotal} รูป ${suffix}` : `${safeCurrent} / ${safeTotal} รูป`;
  els.progressText.textContent = countStr;
  els.progressPercent.textContent = `${pct}%`;
  els.progressBar.value = pct;
  els.progressBar.setAttribute('aria-valuenow', String(pct));
}

function applySettingsToForm(settings) {
  els.providerSelect.value = settings.provider || DEFAULT_SETTINGS.provider;
  els.apiKeyInput.value = settings.apiKey || '';
  els.baseUrlInput.value = settings.baseUrl || '';
  els.modelInput.value = settings.model || PROVIDER_DEFAULT_MODELS[settings.provider] || '';
  els.styleModeSelect.value = settings.styleMode || DEFAULT_SETTINGS.styleMode;
  els.skipSfxCheckbox.checked = Boolean(settings.skipSfx);
  if (els.overlayInPageCheckbox) {
    els.overlayInPageCheckbox.checked = settings.overlayInPage !== false;
  }
  if (els.sliceTallPanelsCheckbox) {
    els.sliceTallPanelsCheckbox.checked = Boolean(settings.sliceTallPanels);
  }
  if (['small', 'medium', 'large'].includes(settings.fontSize)) {
    els.fontSizeSelect.value = settings.fontSize;
  } else {
    els.fontSizeSelect.value = 'medium';
  }
}

async function syncPanelOverlayToPage(
  panelIndex,
  renderedCanvas,
  { completed = 0, total = 0, panelSrc = '' } = {},
) {
  if (!currentSettings.overlayInPage || !Number.isInteger(currentTabId) || !renderedCanvas) {
    return;
  }
  if (typeof renderedCanvas.toDataURL !== 'function') {
    return;
  }
  const dataUrl = renderedCanvas.toDataURL('image/jpeg', 0.92);
  await chrome.runtime
    .sendMessage({
      type: 'APPLY_IN_PAGE_OVERLAY',
      tabId: currentTabId,
      panelIndex,
      panelSrc,
      dataUrl,
      showTranslated: !isShowingOriginal,
      completed,
      total,
    })
    .catch(() => {});
}

function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/is.exec(String(dataUrl || ''));
  if (!match) {
    throw new Error('Invalid data URL');
  }
  const mimeType = match[1] || 'image/png';
  const rawData = match[2] || '';
  const binary = atob(rawData);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function base64ToBlob(base64, mimeType = 'image/png') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

async function fetchPanelBlob(panel, signal, { referer = currentChapterUrl, tabId = currentTabId } = {}) {
  if (panel.kind === 'canvas' || panel.dataUrl || String(panel.src || '').startsWith('data:')) {
    return dataUrlToBlob(panel.dataUrl || panel.src);
  }

  let directError = null;
  if (!String(panel.src || '').startsWith('blob:')) {
    try {
      const res = await fetch(panel.src, { cache: 'no-store', signal });
      if (res.ok) {
        return await res.blob();
      }
      directError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        throw err;
      }
      directError = err;
    }
  }

  const fallback = await chrome.runtime.sendMessage({
    type: 'FETCH_IMAGE',
    url: panel.src,
    referer,
    tabId,
  });
  if (fallback?.ok && fallback.base64) {
    return base64ToBlob(fallback.base64, fallback.mimeType);
  }
  throw new Error(fallback?.error || directError?.message || 'Image fetch failed');
}

function decodeBlobToImage(blob) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        reject(new Error('Decoded image has zero dimensions'));
        return;
      }
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('ไม่สามารถถอดรหัสไฟล์รูปภาพได้'));
    };
    img.src = objectUrl;
  });
}

function blitCanvas(displayCanvas, sourceDrawable, width, height) {
  if (!displayCanvas || !sourceDrawable) return;
  if (displayCanvas.width !== width) displayCanvas.width = width;
  if (displayCanvas.height !== height) displayCanvas.height = height;
  const ctx = displayCanvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(sourceDrawable, 0, 0, width, height);
}

function buildTranslatedTextAttr(regions) {
  if (!Array.isArray(regions)) return '';
  return regions
    .map((r) => (typeof r?.thaiText === 'string' ? r.thaiText.trim() : ''))
    .filter(Boolean)
    .join(' ');
}

function createPanelCard(index) {
  const card = document.createElement('article');
  card.className = 'panel-card';
  card.setAttribute('data-panel-index', String(index));

  const header = document.createElement('div');
  header.className = 'panel-card-header';

  const badge = document.createElement('span');
  badge.className = 'panel-badge';
  badge.textContent = `ภาพที่ ${index + 1}`;

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'retranslate-panel-btn';
  retryBtn.textContent = 'Re-translate this panel';
  retryBtn.addEventListener('click', () => {
    retranslateSinglePanel(index);
  });

  header.append(badge, retryBtn);

  const canvas = document.createElement('canvas');
  canvas.className = 'panel-canvas';

  const statusEl = document.createElement('div');
  statusEl.className = 'panel-status';
  statusEl.textContent = 'กำลังรอแปล...';

  card.append(header, canvas, statusEl);
  return { card, canvas, statusEl, retryBtn };
}

function renderGlossaryList() {
  els.glossaryList.textContent = '';
  if (glossaryDraftEntries.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'glossary-item-meta';
    empty.textContent = 'ยังไม่มีคำศัพท์ในคลังของเรื่องนี้';
    els.glossaryList.appendChild(empty);
    return;
  }

  glossaryDraftEntries.forEach((entry, idx) => {
    const li = document.createElement('li');
    li.className = 'glossary-item';

    const info = document.createElement('div');
    info.className = 'glossary-item-text';

    const mainLine = document.createElement('strong');
    mainLine.textContent = `${entry.source} → ${entry.target}`;

    const metaLine = document.createElement('span');
    metaLine.className = 'glossary-item-meta';
    metaLine.textContent = entry.notes
      ? `[${entry.category || 'term'}] ${entry.notes}`
      : `[${entry.category || 'term'}]`;

    info.append(mainLine, metaLine);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'glossary-delete-btn';
    delBtn.dataset.entryIndex = String(idx);
    delBtn.textContent = 'ลบ';

    li.append(info, delBtn);
    els.glossaryList.appendChild(li);
  });
}

async function openGlossaryPanel() {
  els.settingsPanel.hidden = true;
  try {
    const tabResp = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_CHAPTER_TAB' });
    if (tabResp?.ok && tabResp.url) {
      currentChapterUrl = normalizeChapterUrl(tabResp.url);
      if (Number.isInteger(tabResp.tabId)) {
        currentTabId = tabResp.tabId;
      }
    }
  } catch {
    // Keep existing currentChapterUrl
  }

  if (currentChapterUrl) {
    const matched = await findMatchingGlossary(currentChapterUrl);
    els.glossaryPrefixInput.value = matched.seriesPrefix || deriveSeriesPrefix(currentChapterUrl);
    glossaryDraftEntries = Array.isArray(matched.entries) ? matched.entries.map((e) => ({ ...e })) : [];
  } else {
    glossaryDraftEntries = [];
  }

  renderGlossaryList();
  els.glossaryPanel.hidden = false;
}

async function tryRestoreCachedChapter(chapterUrl) {
  if (!chapterUrl) return false;
  const matchedGlossary = await findMatchingGlossary(chapterUrl);
  const effectiveSettings = getEffectiveSettings(currentSettings);
  const expectedHash = computeSettingsHash(effectiveSettings, matchedGlossary.entries);
  const records = await getCachedChapterPanels(chapterUrl);

  const matching = records.filter(
    (rec) => rec && rec.settingsHash === expectedHash && rec.originalBlob,
  );
  if (matching.length === 0) {
    return false;
  }

  els.readerContainer.textContent = '';
  panelStates = [];
  isShowingOriginal = false;
  els.toggleOriginalBtn.textContent = 'ดูต้นฉบับ';

  for (let idx = 0; idx < matching.length; idx += 1) {
    const rec = matching[idx];
    const panelIndex = Number.isFinite(rec.panelIndex) ? rec.panelIndex : idx;
    const originalImage = await decodeBlobToImage(rec.originalBlob);
    const regions = Array.isArray(rec.regions) ? rec.regions : [];
    const rendered = await renderTranslatedPanel({
      sourceImage: originalImage,
      regions,
      fontScale: currentSettings.fontScale,
      skipSfx: currentSettings.skipSfx,
      includeDataUrl: false,
    });

    const ui = createPanelCard(panelIndex);
    ui.statusEl.hidden = true;
    ui.card.setAttribute('data-translated-text', buildTranslatedTextAttr(regions));
    blitCanvas(ui.canvas, rendered.canvas, rendered.width, rendered.height);
    els.readerContainer.appendChild(ui.card);

    panelStates[panelIndex] = {
      index: panelIndex,
      panelKey: rec.panelKey,
      panel: {
        index: panelIndex,
        kind: rec.panelKind || 'img',
        src: rec.panelSrc || '',
      },
      originalBlob: rec.originalBlob,
      originalImage,
      translatedCanvas: rendered.canvas,
      regions,
      settingsHash: rec.settingsHash,
      cacheKey: rec.key,
      ...ui,
    };
  }

  const readyCount = panelStates.filter(Boolean).length;
  updateProgress(readyCount, readyCount);
  if (readyCount > 0 && currentSettings.overlayInPage && Number.isInteger(currentTabId)) {
    await chrome.runtime.sendMessage({ type: 'EXTRACT_PANELS', tabId: currentTabId }).catch(() => {});
    for (const state of panelStates) {
      if (!state || !state.translatedCanvas) continue;
      await syncPanelOverlayToPage(state.index, state.translatedCanvas, {
        completed: readyCount,
        total: readyCount,
        panelSrc: state.panel?.src || '',
      });
    }
  }
  return readyCount > 0;
}

async function reRenderAllPanelsForFontScale(fontScale) {
  const generation = ++fontRenderGeneration;
  const readyCount = panelStates.filter(Boolean).length;
  for (const state of panelStates) {
    if (!state || !state.originalImage) continue;
    const rendered = await renderTranslatedPanel({
      sourceImage: state.originalImage,
      regions: state.regions || [],
      fontScale,
      skipSfx: currentSettings.skipSfx,
      includeDataUrl: false,
    });
    if (generation !== fontRenderGeneration) {
      return;
    }
    state.translatedCanvas = rendered.canvas;
    if (!isShowingOriginal) {
      blitCanvas(state.canvas, rendered.canvas, rendered.width, rendered.height);
    }
    await syncPanelOverlayToPage(state.index, rendered.canvas, {
      completed: readyCount,
      total: readyCount,
      panelSrc: state.panel?.src || '',
    });
  }
}

async function retranslateSinglePanel(panelIndex) {
  const state = panelStates[panelIndex];
  if (!state || state.retrying) return;

  state.retrying = true;
  state.retryBtn.disabled = true;
  state.statusEl.hidden = false;
  state.statusEl.classList.remove('is-error');
  state.statusEl.textContent = 'กำลังแปลภาพนี้ใหม่...';

  try {
    currentSettings = await getSettings();
    const effectiveSettings = getEffectiveSettings(currentSettings);
    if (!effectiveSettings.apiKey?.trim() && !effectiveSettings.baseUrl?.trim()) {
      els.glossaryPanel.hidden = true;
      els.settingsPanel.hidden = false;
      throw new Error('กรุณากรอก API Key ในเมนู "ตั้งค่า" ก่อนแปล');
    }

    const matchedGlossary = await findMatchingGlossary(currentChapterUrl);

    if (!state.originalBlob) {
      state.originalBlob = await fetchPanelBlob(state.panel, undefined, {
        referer: currentChapterUrl,
        tabId: currentTabId,
      });
    }
    if (!state.originalImage) {
      state.originalImage = await decodeBlobToImage(state.originalBlob);
    }

    const result = await translatePanel({
      chapterUrl: currentChapterUrl,
      panelKey: state.panelKey,
      panelIndex: state.index,
      imageInput: state.originalBlob,
      settings: effectiveSettings,
      glossaryEntries: matchedGlossary.entries,
      seriesPrefix: matchedGlossary.seriesPrefix,
      bypassCache: true,
    });

    const regions = Array.isArray(result.regions) ? result.regions : [];
    await setCachedPanel({
      key: result.cacheKey,
      chapterUrl: currentChapterUrl,
      panelKey: state.panelKey,
      panelIndex: state.index,
      settingsHash: result.settingsHash,
      regions,
      glossaryUpdates: result.glossaryUpdates,
      apiImageMeta: result.apiImageMeta,
      originalWidth: state.originalImage.naturalWidth,
      originalHeight: state.originalImage.naturalHeight,
      originalBlob: state.originalBlob,
      panelSrc: state.panel?.src || '',
      panelKind: state.panel?.kind || 'img',
    });

    const rendered = await renderTranslatedPanel({
      sourceImage: state.originalImage,
      regions,
      fontScale: currentSettings.fontScale,
      skipSfx: currentSettings.skipSfx,
      includeDataUrl: false,
    });

    state.regions = regions;
    state.settingsHash = result.settingsHash;
    state.cacheKey = result.cacheKey;
    state.translatedCanvas = rendered.canvas;
    state.card.setAttribute('data-translated-text', buildTranslatedTextAttr(regions));
    state.statusEl.hidden = true;

    if (!isShowingOriginal) {
      blitCanvas(state.canvas, rendered.canvas, rendered.width, rendered.height);
    }
    const readyCount = panelStates.filter(Boolean).length;
    await syncPanelOverlayToPage(state.index, rendered.canvas, {
      completed: readyCount,
      total: readyCount,
      panelSrc: state.panel?.src || '',
    });
  } catch (err) {
    state.statusEl.hidden = false;
    state.statusEl.classList.add('is-error');
    state.statusEl.textContent = `แปลซ้ำไม่สำเร็จ: ${err?.message || String(err)}`;
  } finally {
    state.retrying = false;
    state.retryBtn.disabled = false;
  }
}

async function syncChapterEntriesToHash(completedEntries, targetHash) {
  for (const item of completedEntries) {
    if (!item || item.settingsHash === targetHash) continue;
    const oldKey = item.key;
    const newKey = buildPanelCacheKey({
      chapterUrl: item.chapterUrl,
      panelKey: item.panelKey,
      settingsHash: targetHash,
    });

    await deleteCachedPanel(oldKey);
    await setCachedPanel({
      key: newKey,
      chapterUrl: item.chapterUrl,
      panelKey: item.panelKey,
      panelIndex: item.panelIndex,
      settingsHash: targetHash,
      regions: item.regions,
      glossaryUpdates: item.glossaryUpdates,
      apiImageMeta: item.apiImageMeta,
      originalWidth: item.originalWidth,
      originalHeight: item.originalHeight,
      originalBlob: item.originalBlob,
      panelSrc: item.panelSrc,
      panelKind: item.panelKind,
    });

    item.key = newKey;
    item.settingsHash = targetHash;

    const state = panelStates[item.panelIndex];
    if (state) {
      state.cacheKey = newKey;
      state.settingsHash = targetHash;
    }
  }
}

async function translateChapter() {
  if (currentAbortController) {
    currentAbortController.abort();
  }
  const abortController = new AbortController();
  currentAbortController = abortController;
  const { signal } = abortController;
  const runId = ++activeRunId;

  setStatusMessage('');
  els.translateBtn.disabled = true;
  els.stopBtn.hidden = false;
  els.stopBtn.disabled = false;
  isShowingOriginal = false;
  els.toggleOriginalBtn.textContent = 'ดูต้นฉบับ';
  els.readerContainer.textContent = '';
  panelStates = [];
  updateProgress(0, 0);

  let total = 0;
  let completed = 0;

  try {
    currentSettings = await getSettings();
    const effectiveSettings = getEffectiveSettings(currentSettings);
    if (!effectiveSettings.apiKey?.trim() && !effectiveSettings.baseUrl?.trim()) {
      setStatusMessage('กรุณากรอก API Key ในเมนู "ตั้งค่า" แล้วกด "บันทึก" ก่อนเริ่มแปล', true);
      els.glossaryPanel.hidden = true;
      els.settingsPanel.hidden = false;
      return;
    }

    const extractResp = await chrome.runtime.sendMessage({ type: 'EXTRACT_PANELS' });
    if (signal.aborted || runId !== activeRunId) return;

    if (!extractResp?.ok) {
      setStatusMessage(extractResp?.error || 'ไม่พบหน้ามังงะที่ต้องการแปล', true);
      return;
    }

    currentChapterUrl = normalizeChapterUrl(extractResp.chapterUrl);
    if (Number.isInteger(extractResp.tabId)) {
      currentTabId = extractResp.tabId;
    }
    const panels = Array.isArray(extractResp.panels) ? extractResp.panels : [];
    total = panels.length;
    updateProgress(0, total);

    if (total === 0) {
      setStatusMessage('ไม่พบรูปภาพมังงะในหน้านี้');
      return;
    }

    const uiCards = panels.map((_, idx) => {
      const ui = createPanelCard(idx);
      els.readerContainer.appendChild(ui.card);
      return ui;
    });

    const previousContextLines = [];
    const completedEntriesForSync = [];

    for (let i = 0; i < total; i += 1) {
      if (signal.aborted || runId !== activeRunId) break;

      const panel = panels[i];
      const ui = uiCards[i];
      const panelKey = `${i}:${panel.kind === 'canvas' ? 'canvas' : panel.src}`;
      ui.statusEl.hidden = false;
      ui.statusEl.classList.remove('is-error');
      ui.statusEl.textContent = 'กำลังแปลภาพนี้...';

      try {
        const preGlossary = await findMatchingGlossary(currentChapterUrl);
        const preHash = computeSettingsHash(effectiveSettings, preGlossary.entries);
        const expectedCacheKey = buildPanelCacheKey({
          chapterUrl: currentChapterUrl,
          panelKey,
          settingsHash: preHash,
        });

        let originalBlob = null;
        let originalImage = null;
        let regions = [];
        let glossaryUpdates = [];
        let apiImageMeta = null;
        let finalCacheKey = expectedCacheKey;
        let finalHash = preHash;

        const existingCache = await getCachedPanel(expectedCacheKey);
        if (existingCache && existingCache.originalBlob) {
          originalBlob = existingCache.originalBlob;
          originalImage = await decodeBlobToImage(originalBlob);
          regions = Array.isArray(existingCache.regions) ? existingCache.regions : [];
          glossaryUpdates = Array.isArray(existingCache.glossaryUpdates)
            ? existingCache.glossaryUpdates
            : [];
          apiImageMeta = existingCache.apiImageMeta ?? null;
        } else {
          originalBlob = await fetchPanelBlob(panel, signal, {
            referer: currentChapterUrl,
            tabId: currentTabId,
          });
          if (signal.aborted || runId !== activeRunId) break;

          originalImage = await decodeBlobToImage(originalBlob);
          if (signal.aborted || runId !== activeRunId) break;

          const result = await translatePanel({
            chapterUrl: currentChapterUrl,
            panelKey,
            panelIndex: i,
            imageInput: originalBlob,
            settings: effectiveSettings,
            glossaryEntries: preGlossary.entries,
            seriesPrefix: preGlossary.seriesPrefix,
            previousContext: previousContextLines.slice(-6).join('\n'),
            signal,
          });

          if (signal.aborted || runId !== activeRunId) break;

          regions = Array.isArray(result.regions) ? result.regions : [];
          glossaryUpdates = Array.isArray(result.glossaryUpdates)
            ? result.glossaryUpdates
            : [];
          apiImageMeta = result.apiImageMeta ?? null;
          finalCacheKey = result.cacheKey || expectedCacheKey;
          finalHash = result.settingsHash || preHash;

          await setCachedPanel({
            key: finalCacheKey,
            chapterUrl: currentChapterUrl,
            panelKey,
            panelIndex: i,
            settingsHash: finalHash,
            regions,
            glossaryUpdates,
            apiImageMeta,
            originalWidth: originalImage.naturalWidth,
            originalHeight: originalImage.naturalHeight,
            originalBlob,
            panelSrc: panel.src,
            panelKind: panel.kind,
          });
        }

        if (signal.aborted || runId !== activeRunId) break;

        const rendered = await renderTranslatedPanel({
          sourceImage: originalImage,
          regions,
          fontScale: currentSettings.fontScale,
          skipSfx: currentSettings.skipSfx,
          includeDataUrl: false,
        });

        if (signal.aborted || runId !== activeRunId) break;

        ui.statusEl.hidden = true;
        ui.card.setAttribute('data-translated-text', buildTranslatedTextAttr(regions));
        blitCanvas(
          ui.canvas,
          isShowingOriginal ? originalImage : rendered.canvas,
          rendered.width,
          rendered.height,
        );

        panelStates[i] = {
          index: i,
          panelKey,
          panel,
          originalBlob,
          originalImage,
          translatedCanvas: rendered.canvas,
          regions,
          settingsHash: finalHash,
          cacheKey: finalCacheKey,
          ...ui,
        };

        for (const r of regions) {
          if (typeof r?.thaiText === 'string' && r.thaiText.trim()) {
            previousContextLines.push(r.thaiText.trim());
          }
        }

        const cacheRecordMeta = {
          key: finalCacheKey,
          chapterUrl: currentChapterUrl,
          panelKey,
          panelIndex: i,
          settingsHash: finalHash,
          regions,
          glossaryUpdates,
          apiImageMeta,
          originalWidth: originalImage.naturalWidth,
          originalHeight: originalImage.naturalHeight,
          originalBlob,
          panelSrc: panel.src,
          panelKind: panel.kind,
        };
        completedEntriesForSync.push(cacheRecordMeta);

        const postGlossary = await findMatchingGlossary(currentChapterUrl);
        const postHash = computeSettingsHash(effectiveSettings, postGlossary.entries);
        if (postHash !== finalHash) {
          await syncChapterEntriesToHash(completedEntriesForSync, postHash);
        }

        completed += 1;
        updateProgress(completed, total);
        await syncPanelOverlayToPage(i, rendered.canvas, {
          completed,
          total,
          panelSrc: panel.src || '',
        });
      } catch (err) {
        if (isAbortError(err) || signal.aborted || runId !== activeRunId) {
          break;
        }
        panelStates[i] = {
          index: i,
          panelKey,
          panel,
          originalBlob: null,
          originalImage: null,
          translatedCanvas: null,
          regions: [],
          settingsHash: '',
          cacheKey: '',
          ...ui,
        };
        ui.statusEl.hidden = false;
        ui.statusEl.classList.add('is-error');
        ui.statusEl.textContent = `เกิดข้อผิดพลาด: ${err?.message || String(err)}`;
      }
    }

    if (signal.aborted && runId === activeRunId) {
      updateProgress(completed, total, '(หยุดแล้ว)');
    }
  } finally {
    if (runId === activeRunId) {
      els.translateBtn.disabled = false;
      els.stopBtn.disabled = true;
      els.stopBtn.hidden = true;
      if (currentAbortController === abortController) {
        currentAbortController = null;
      }
    }
  }
}

function wireEvents() {
  els.settingsToggleBtn.addEventListener('click', () => {
    const willShow = els.settingsPanel.hidden;
    els.glossaryPanel.hidden = true;
    els.settingsPanel.hidden = !willShow;
  });

  els.glossaryToggleBtn.addEventListener('click', () => {
    if (els.glossaryPanel.hidden) {
      openGlossaryPanel();
    } else {
      els.glossaryPanel.hidden = true;
    }
  });

  els.providerSelect.addEventListener('change', () => {
    const currentModel = els.modelInput.value.trim();
    const knownDefaults = new Set(Object.values(PROVIDER_DEFAULT_MODELS));
    if (!currentModel || knownDefaults.has(currentModel)) {
      els.modelInput.value = PROVIDER_DEFAULT_MODELS[els.providerSelect.value] || '';
    }
  });

  els.saveSettingsBtn.addEventListener('click', async () => {
    const prevOverlay = Boolean(currentSettings.overlayInPage);
    currentSettings = await saveSettings({
      provider: els.providerSelect.value,
      apiKey: els.apiKeyInput.value,
      baseUrl: els.baseUrlInput.value,
      model: els.modelInput.value,
      styleMode: els.styleModeSelect.value,
      skipSfx: els.skipSfxCheckbox.checked,
      overlayInPage: els.overlayInPageCheckbox ? els.overlayInPageCheckbox.checked : true,
      sliceTallPanels: els.sliceTallPanelsCheckbox ? els.sliceTallPanelsCheckbox.checked : false,
      fontSize: els.fontSizeSelect.value,
    });
    applySettingsToForm(currentSettings);
    els.settingsPanel.hidden = true;
    if (prevOverlay && !currentSettings.overlayInPage && Number.isInteger(currentTabId)) {
      chrome.runtime
        .sendMessage({
          type: 'TOGGLE_IN_PAGE_OVERLAY',
          tabId: currentTabId,
          showOriginal: true,
        })
        .catch(() => {});
    }
  });

  els.fontSizeSelect.addEventListener('change', async () => {
    currentSettings = await saveSettings({ fontSize: els.fontSizeSelect.value });
    await reRenderAllPanelsForFontScale(currentSettings.fontScale);
  });

  els.glossaryAddBtn.addEventListener('click', () => {
    const source = els.glossarySourceInput.value.trim();
    const target = els.glossaryTargetInput.value.trim();
    const category = els.glossaryCategorySelect.value || 'term';
    const notes = els.glossaryNotesInput.value.trim();

    if (!source || !target) {
      return;
    }

    const lower = source.toLowerCase();
    const existingIdx = glossaryDraftEntries.findIndex(
      (e) => String(e.source || '').trim().toLowerCase() === lower,
    );
    const nextEntry = { source, target, category, notes };
    if (existingIdx >= 0) {
      glossaryDraftEntries[existingIdx] = { ...glossaryDraftEntries[existingIdx], ...nextEntry };
    } else {
      glossaryDraftEntries.push(nextEntry);
    }

    els.glossarySourceInput.value = '';
    els.glossaryTargetInput.value = '';
    els.glossaryNotesInput.value = '';
    renderGlossaryList();
  });

  els.glossaryList.addEventListener('click', (event) => {
    const btn = event.target.closest('.glossary-delete-btn');
    if (!btn) return;
    const idx = Number(btn.dataset.entryIndex);
    if (Number.isInteger(idx) && idx >= 0 && idx < glossaryDraftEntries.length) {
      glossaryDraftEntries.splice(idx, 1);
      renderGlossaryList();
    }
  });

  els.glossarySaveBtn.addEventListener('click', async () => {
    const prefix =
      els.glossaryPrefixInput.value.trim() || deriveSeriesPrefix(currentChapterUrl);
    if (prefix) {
      const saved = await saveGlossary(prefix, glossaryDraftEntries);
      glossaryDraftEntries = saved.entries;
      els.glossaryPrefixInput.value = saved.seriesPrefix;
    }
    els.glossaryPanel.hidden = true;
  });

  els.translateBtn.addEventListener('click', () => {
    translateChapter();
  });

  els.stopBtn.addEventListener('click', () => {
    els.stopBtn.disabled = true;
    currentAbortController?.abort();
  });

  els.toggleOriginalBtn.addEventListener('click', () => {
    isShowingOriginal = !isShowingOriginal;
    els.toggleOriginalBtn.textContent = isShowingOriginal ? 'ดูฉบับแปล' : 'ดูต้นฉบับ';
    for (const state of panelStates) {
      if (!state || !state.originalImage) continue;
      const drawable = isShowingOriginal
        ? state.originalImage
        : state.translatedCanvas || state.originalImage;
      blitCanvas(
        state.canvas,
        drawable,
        state.originalImage.naturalWidth,
        state.originalImage.naturalHeight,
      );
    }
    if (currentSettings.overlayInPage && Number.isInteger(currentTabId)) {
      chrome.runtime
        .sendMessage({
          type: 'TOGGLE_IN_PAGE_OVERLAY',
          tabId: currentTabId,
          showOriginal: isShowingOriginal,
        })
        .catch(() => {});
    }
  });
}

async function init() {
  wireEvents();
  await loadBundledThaiFonts().catch(() => {});

  currentSettings = await getSettings();
  applySettingsToForm(currentSettings);
  updateProgress(0, 0);

  try {
    const tabResp = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_CHAPTER_TAB' });
    if (tabResp?.ok && tabResp.url) {
      currentChapterUrl = normalizeChapterUrl(tabResp.url);
      if (Number.isInteger(tabResp.tabId)) {
        currentTabId = tabResp.tabId;
      }
      const matched = await findMatchingGlossary(tabResp.url);
      els.glossaryPrefixInput.value = matched.seriesPrefix || deriveSeriesPrefix(tabResp.url);
      glossaryDraftEntries = Array.isArray(matched.entries)
        ? matched.entries.map((e) => ({ ...e }))
        : [];
      await tryRestoreCachedChapter(currentChapterUrl);
    }
  } catch {
    // Standalone Side Panel open without active HTTP chapter tab
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
