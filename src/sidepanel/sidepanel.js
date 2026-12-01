/**
 * Side Panel UI Controller & Continuous-Scroll Reader for Thai Manga Translator.
 */

import { DEFAULT_SETTINGS, computeSettingsHash } from '../shared/constants.js';
import { getSettings, saveSettings } from '../shared/storage.js';
import {
  buildPanelCacheKey,
  clearAllCache,
  clearCachedChapter,
  clearCachedSeries,
  deleteCachedPanel,
  findCachedPanelByDHash,
  getCacheStats,
  getCachedChapterPanels,
  getCachedPanel,
  normalizeChapterUrl,
  setCachedPanel,
} from '../shared/cache.js';
import { computeDHashFromImage } from '../shared/dhash.js';
import {
  formatQuotaSummary,
  getDailyQuotaStats,
  recordQuotaEvent,
  resetDailyQuotaStats,
} from '../shared/quotaTracker.js';
import {
  buildReaderImageFilter,
  extractSiteHostname,
  isAutoTranslateEnabledForUrl,
  toggleAutoTranslateSite,
} from '../shared/readerHelpers.js';
import {
  deriveSeriesPrefix,
  exportGlossariesJson,
  findMatchingGlossary,
  importGlossariesJson,
  saveGlossary,
} from '../shared/glossary.js';
import {
  computeViewportPriorityIndices,
  releaseOffscreenPanelMemory,
  shouldAbortOnTabEvent,
} from '../shared/viewportQueue.js';
import { planPanelBatches } from '../ai/batcher.js';
import { evaluatePreApiFilter } from '../ai/preFilter.js';
import { PROVIDER_DEFAULT_MODELS, isAbortError } from '../ai/providers.js';
import { RETRANSLATE_PRESETS } from '../ai/retranslatePresets.js';
import { translatePanel, translatePanelBatch } from '../ai/translator.js';
import { loadBundledThaiFonts } from '../render/fontLoader.js';
import { renderTranslatedPanel } from '../render/canvasRenderer.js';
import {
  getLocalDetectorStatus,
  saveLocalOnnxModelMeta,
} from '../render/localTextDetector.js';

const els = {
  translateBtn: document.getElementById('translate-btn'),
  forceRetranslateBtn: document.getElementById('force-retranslate-btn'),
  stopBtn: document.getElementById('stop-btn'),
  toggleOriginalBtn: document.getElementById('toggle-original-btn'),
  fontSizeSelect: document.getElementById('font-size-select'),
  settingsToggleBtn: document.getElementById('settings-toggle-btn'),
  glossaryToggleBtn: document.getElementById('glossary-toggle-btn'),
  progressBar: document.getElementById('progress-bar'),
  progressText: document.getElementById('progress-text'),
  quotaMiniBadge: document.getElementById('quota-mini-badge'),
  progressPercent: document.getElementById('progress-percent'),
  statusMessage: document.getElementById('status-message'),

  settingsPanel: document.getElementById('settings-panel'),
  providerSelect: document.getElementById('provider-select'),
  apiKeyInput: document.getElementById('api-key-input'),
  baseUrlInput: document.getElementById('base-url-input'),
  modelInput: document.getElementById('model-input'),
  fallbackModelInput: document.getElementById('fallback-model-input'),
  styleModeSelect: document.getElementById('style-mode-select'),
  skipSfxCheckbox: document.getElementById('skip-sfx-checkbox'),
  overlayInPageCheckbox: document.getElementById('overlay-in-page-checkbox'),
  sliceTallPanelsCheckbox: document.getElementById('slice-tall-panels-checkbox'),
  viewportFirstCheckbox: document.getElementById('viewport-first-checkbox'),
  smartBatchingCheckbox: document.getElementById('smart-batching-checkbox'),
  theaterModeCheckbox: document.getElementById('theater-mode-checkbox'),
  hideClutterCheckbox: document.getElementById('hide-clutter-checkbox'),
  autoTranslateSiteCheckbox: document.getElementById('auto-translate-site-checkbox'),
  autoTranslateSiteLabel: document.getElementById('auto-translate-site-label'),
  warmPaperCheckbox: document.getElementById('warm-paper-checkbox'),
  preApiFilterCheckbox: document.getElementById('pre-api-filter-checkbox'),
  enhanceApiImageCheckbox: document.getElementById('enhance-api-image-checkbox'),
  advancedDetectorCheckbox: document.getElementById('advanced-detector-checkbox'),
  dhashCacheCheckbox: document.getElementById('dhash-cache-checkbox'),
  detectorBackendStatus: document.getElementById('detector-backend-status'),
  onnxModelBtn: document.getElementById('onnx-model-btn'),
  onnxModelInput: document.getElementById('onnx-model-input'),
  nightDimmerRange: document.getElementById('night-dimmer-range'),
  nightDimmerValue: document.getElementById('night-dimmer-value'),
  autoScrollSpeedInput: document.getElementById('autoscroll-speed-input'),
  theaterWidthSelect: document.getElementById('theater-width-select'),
  maxCacheMbInput: document.getElementById('max-cache-mb-input'),
  dailyQuotaLimitInput: document.getElementById('daily-quota-limit-input'),
  quotaStatsSummary: document.getElementById('quota-stats-summary'),
  quotaProgressBar: document.getElementById('quota-progress-bar'),
  quotaResetBtn: document.getElementById('quota-reset-btn'),
  cacheStatsSummary: document.getElementById('cache-stats-summary'),
  cacheSeriesList: document.getElementById('cache-series-list'),
  cacheClearAllBtn: document.getElementById('cache-clear-all-btn'),
  saveSettingsBtn: document.getElementById('save-settings-btn'),

  glossaryPanel: document.getElementById('glossary-panel'),
  glossaryPrefixInput: document.getElementById('glossary-prefix-input'),
  glossarySourceInput: document.getElementById('glossary-source-input'),
  glossaryTargetInput: document.getElementById('glossary-target-input'),
  glossaryCategorySelect: document.getElementById('glossary-category-select'),
  glossaryNotesInput: document.getElementById('glossary-notes-input'),
  glossaryAddBtn: document.getElementById('glossary-add-btn'),
  glossaryList: document.getElementById('glossary-list'),
  glossaryExportBtn: document.getElementById('glossary-export-btn'),
  glossaryImportBtn: document.getElementById('glossary-import-btn'),
  glossaryImportInput: document.getElementById('glossary-import-input'),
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
let latestVisibleIndices = [];
let viewportWakeResolve = null;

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

function maxCacheBytesFromSettings(settings = currentSettings) {
  const mb = Number(settings?.maxCacheMb || DEFAULT_SETTINGS.maxCacheMb || 200);
  return Math.max(1, mb) * 1024 * 1024;
}

function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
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

function applyLocalReaderFilter(settings = currentSettings) {
  const filterVal = buildReaderImageFilter({
    nightDimmer: settings?.nightDimmer ?? 100,
    warmPaper: Boolean(settings?.warmPaper),
  });
  document.documentElement.style.setProperty('--tmt-reader-filter', filterVal);
}

function syncAutoTranslateSiteUi(url = currentChapterUrl, settings = currentSettings) {
  const host = extractSiteHostname(url);
  if (els.autoTranslateSiteLabel) {
    els.autoTranslateSiteLabel.textContent = host
      ? `แปลตอนถัดไปอัตโนมัติบนเว็บนี้ (${host})`
      : 'แปลตอนถัดไปอัตโนมัติบนเว็บนี้';
  }
  if (els.autoTranslateSiteCheckbox) {
    els.autoTranslateSiteCheckbox.checked = isAutoTranslateEnabledForUrl(
      url,
      settings?.autoTranslateSites,
    );
  }
}

function applySettingsToForm(settings) {
  els.providerSelect.value = settings.provider || DEFAULT_SETTINGS.provider;
  els.apiKeyInput.value = settings.apiKey || '';
  els.baseUrlInput.value = settings.baseUrl || '';
  els.modelInput.value = settings.model || PROVIDER_DEFAULT_MODELS[settings.provider] || '';
  if (els.fallbackModelInput) {
    els.fallbackModelInput.value = settings.fallbackModel || '';
  }
  els.styleModeSelect.value = settings.styleMode || DEFAULT_SETTINGS.styleMode;
  els.skipSfxCheckbox.checked = Boolean(settings.skipSfx);
  if (els.overlayInPageCheckbox) {
    els.overlayInPageCheckbox.checked = settings.overlayInPage !== false;
  }
  if (els.sliceTallPanelsCheckbox) {
    els.sliceTallPanelsCheckbox.checked = Boolean(settings.sliceTallPanels);
  }
  if (els.viewportFirstCheckbox) {
    els.viewportFirstCheckbox.checked = Boolean(settings.viewportFirst);
  }
  if (els.smartBatchingCheckbox) {
    els.smartBatchingCheckbox.checked = Boolean(settings.smartBatching);
  }
  if (els.theaterModeCheckbox) {
    els.theaterModeCheckbox.checked = Boolean(settings.theaterMode);
  }
  if (els.hideClutterCheckbox) {
    els.hideClutterCheckbox.checked = settings.hideClutter !== false;
  }
  if (els.warmPaperCheckbox) {
    els.warmPaperCheckbox.checked = Boolean(settings.warmPaper);
  }
  if (els.preApiFilterCheckbox) {
    els.preApiFilterCheckbox.checked = Boolean(settings.preApiFilter);
  }
  if (els.enhanceApiImageCheckbox) {
    els.enhanceApiImageCheckbox.checked = Boolean(settings.enhanceApiImage);
  }
  if (els.advancedDetectorCheckbox) {
    els.advancedDetectorCheckbox.checked = Boolean(settings.advancedLocalDetector);
  }
  if (els.dhashCacheCheckbox) {
    els.dhashCacheCheckbox.checked = Boolean(settings.dhashCache);
  }
  if (els.dailyQuotaLimitInput) {
    els.dailyQuotaLimitInput.value = String(
      settings.dailyQuotaLimit ?? DEFAULT_SETTINGS.dailyQuotaLimit,
    );
  }
  if (els.nightDimmerRange) {
    const dim = Number(settings.nightDimmer ?? DEFAULT_SETTINGS.nightDimmer);
    els.nightDimmerRange.value = String(dim);
    if (els.nightDimmerValue) {
      els.nightDimmerValue.textContent = `${dim}%`;
    }
  }
  if (els.autoScrollSpeedInput) {
    els.autoScrollSpeedInput.value = String(
      settings.autoScrollSpeed ?? DEFAULT_SETTINGS.autoScrollSpeed,
    );
  }
  if (els.theaterWidthSelect) {
    els.theaterWidthSelect.value = settings.theaterWidth || DEFAULT_SETTINGS.theaterWidth;
  }
  if (els.maxCacheMbInput) {
    els.maxCacheMbInput.value = String(settings.maxCacheMb || DEFAULT_SETTINGS.maxCacheMb);
  }
  if (['small', 'medium', 'large'].includes(settings.fontSize)) {
    els.fontSizeSelect.value = settings.fontSize;
  } else {
    els.fontSizeSelect.value = 'medium';
  }
  syncAutoTranslateSiteUi(currentChapterUrl, settings);
  applyLocalReaderFilter(settings);
}

async function refreshCacheStatsUi() {
  if (!els.cacheStatsSummary || !els.cacheSeriesList) return;
  try {
    const stats = await getCacheStats();
    const evictedNote =
      stats.evictedBlobRecords > 0
        ? ` (ประหยัดพื้นที่แล้ว ${stats.evictedBlobRecords} รูป)`
        : '';
    els.cacheStatsSummary.textContent =
      `แคชในเครื่อง: ${stats.totalRecords} รูป • ${formatBytes(stats.totalBytes)}${evictedNote}`;

    els.cacheSeriesList.textContent = '';
    if (!stats.series.length) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'cache-series-item';
      const span = document.createElement('span');
      span.className = 'cache-series-info';
      span.textContent = 'ยังไม่มีแคชที่บันทึกไว้';
      emptyLi.appendChild(span);
      els.cacheSeriesList.appendChild(emptyLi);
      return;
    }

    for (const item of stats.series) {
      const li = document.createElement('li');
      li.className = 'cache-series-item';

      const info = document.createElement('span');
      info.className = 'cache-series-info';
      info.title = item.seriesPrefix;
      info.textContent = `${item.seriesPrefix} (${item.panelCount} รูป • ${formatBytes(item.totalBytes)})`;

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'cache-clear-series-btn';
      clearBtn.dataset.seriesPrefix = item.seriesPrefix;
      clearBtn.textContent = 'ล้างเรื่องนี้';

      li.append(info, clearBtn);
      els.cacheSeriesList.appendChild(li);
    }
  } catch {
    els.cacheStatsSummary.textContent = 'ไม่สามารถอ่านสถิติแคชได้';
  }
}

async function refreshQuotaUi(settings = currentSettings) {
  try {
    const limit = Number(settings?.dailyQuotaLimit ?? DEFAULT_SETTINGS.dailyQuotaLimit ?? 250);
    const stats = await getDailyQuotaStats();
    if (els.quotaStatsSummary) {
      els.quotaStatsSummary.textContent = formatQuotaSummary(stats, limit);
    }
    if (els.quotaProgressBar) {
      const pct = limit > 0 ? Math.min(100, Math.round((stats.apiCalls / limit) * 100)) : 0;
      els.quotaProgressBar.value = pct;
      els.quotaProgressBar.setAttribute('aria-valuenow', String(pct));
    }
    if (els.quotaMiniBadge) {
      const speed =
        stats.avgMsPerCall > 0 ? ` • ${(stats.avgMsPerCall / 1000).toFixed(1)}s` : '';
      els.quotaMiniBadge.textContent = `API: ${stats.apiCalls}/${limit}${speed}`;
    }
  } catch {
    // Ignore quota UI update errors
  }
}

async function refreshDetectorStatusUi() {
  if (!els.detectorBackendStatus) return;
  try {
    const status = await getLocalDetectorStatus();
    const gpuLabel = status.webgpuAvailable ? 'WebGPU พร้อม' : 'JS Fallback';
    const modelLabel = status.customModelName
      ? ` • ONNX: ${status.customModelName}`
      : '';
    els.detectorBackendStatus.textContent = `Local Detector: ${status.activeBackend} (${gpuLabel}${modelLabel})`;
  } catch {
    els.detectorBackendStatus.textContent = 'Local Detector: local-stroke-js';
  }
}

function extractSmallRgbaForPreFilter(drawable, maxWidth = 240) {
  if (!drawable) return null;
  const origW = Number(drawable.naturalWidth || drawable.width || 0);
  const origH = Number(drawable.naturalHeight || drawable.height || 0);
  if (origW <= 0 || origH <= 0) return null;

  const scale = origW > maxWidth ? maxWidth / origW : 1;
  const w = Math.max(2, Math.round(origW * scale));
  const h = Math.max(2, Math.round(origH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.getImageData !== 'function') return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(drawable, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  return imgData?.data ? { rgbaData: imgData.data, width: w, height: h } : null;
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
      theaterMode: Boolean(currentSettings.theaterMode),
      theaterWidth: currentSettings.theaterWidth || DEFAULT_SETTINGS.theaterWidth,
      hideClutter: currentSettings.hideClutter !== false,
      nightDimmer: Number(currentSettings.nightDimmer ?? 100),
      warmPaper: Boolean(currentSettings.warmPaper),
      autoScrollSpeed: Number(currentSettings.autoScrollSpeed ?? 60),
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

async function ensurePanelOriginalImage(state) {
  if (!state) return null;
  if (state.originalImage) return state.originalImage;
  if (!state.originalBlob && state.panel?.src) {
    state.originalBlob = await fetchPanelBlob(state.panel, undefined, {
      referer: currentChapterUrl,
      tabId: currentTabId,
    });
  }
  if (!state.originalBlob) return null;
  state.originalImage = await decodeBlobToImage(state.originalBlob);
  return state.originalImage;
}

async function ensurePanelTranslatedCanvas(state) {
  if (!state) return null;
  if (state.translatedCanvas) return state.translatedCanvas;
  const origImg = await ensurePanelOriginalImage(state);
  if (!origImg) return null;
  const rendered = await renderTranslatedPanel({
    sourceImage: origImg,
    regions: state.regions || [],
    fontScale: currentSettings.fontScale,
    skipSfx: currentSettings.skipSfx,
    includeDataUrl: false,
  });
  return rendered.canvas;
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

  const controls = document.createElement('div');
  controls.className = 'retranslate-controls';

  const presetSelect = document.createElement('select');
  presetSelect.className = 'retranslate-preset-select';
  presetSelect.setAttribute('aria-label', `คำสั่งแปลใหม่ภาพที่ ${index + 1}`);
  for (const preset of RETRANSLATE_PRESETS) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.label;
    opt.title = preset.description;
    presetSelect.appendChild(opt);
  }

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'retranslate-panel-btn';
  retryBtn.textContent = 'Re-translate this panel';
  retryBtn.addEventListener('click', () => {
    retranslateSinglePanel(index, { preset: presetSelect.value || 'default' });
  });

  controls.append(presetSelect, retryBtn);
  header.append(badge, controls);

  const canvas = document.createElement('canvas');
  canvas.className = 'panel-canvas';

  const statusEl = document.createElement('div');
  statusEl.className = 'panel-status';
  statusEl.textContent = 'กำลังรอแปล...';

  card.append(header, canvas, statusEl);
  return { card, canvas, statusEl, retryBtn, presetSelect };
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
    (rec) => rec && rec.settingsHash === expectedHash && (rec.originalBlob || rec.panelSrc),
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
    let originalBlob = rec.originalBlob;
    if (!originalBlob && rec.panelSrc) {
      try {
        originalBlob = await fetchPanelBlob(
          { kind: rec.panelKind || 'img', src: rec.panelSrc },
          undefined,
          { referer: chapterUrl, tabId: currentTabId },
        );
      } catch {
        continue;
      }
    }
    if (!originalBlob) continue;

    const originalImage = await decodeBlobToImage(originalBlob);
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
    ui.canvas.classList.add('is-revealed');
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
      originalBlob,
      originalImage,
      translatedCanvas: rendered.canvas,
      regions,
      settingsHash: rec.settingsHash,
      dhash: rec.dhash || '',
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
  releaseOffscreenPanelMemory(panelStates, [0], {
    keepRadius: 6,
    overlayInPage: Boolean(currentSettings.overlayInPage),
  });
  return readyCount > 0;
}

async function reRenderAllPanelsForFontScale(fontScale) {
  const generation = ++fontRenderGeneration;
  const readyCount = panelStates.filter(Boolean).length;
  for (const state of panelStates) {
    if (!state || (!state.originalImage && !state.originalBlob && !state.panel?.src)) continue;
    const origImg = await ensurePanelOriginalImage(state);
    if (!origImg || generation !== fontRenderGeneration) return;

    const rendered = await renderTranslatedPanel({
      sourceImage: origImg,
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
    releaseOffscreenPanelMemory(panelStates, [state.index], {
      keepRadius: 6,
      overlayInPage: Boolean(currentSettings.overlayInPage),
    });
  }
}

async function retranslateSinglePanel(panelIndex, { preset = 'default' } = {}) {
  const state = panelStates[panelIndex];
  if (!state || state.retrying) return;

  state.retrying = true;
  state.retryBtn.disabled = true;
  if (state.presetSelect) {
    state.presetSelect.value = preset || 'default';
    state.presetSelect.disabled = true;
  }
  state.card.classList.add('is-loading');
  state.statusEl.hidden = false;
  state.statusEl.classList.remove('is-error');
  state.statusEl.textContent = 'กำลังแปลภาพนี้ใหม่...';

  try {
    currentSettings = await getSettings();
    const effectiveSettings = getEffectiveSettings(currentSettings);
    if (!effectiveSettings.apiKey?.trim() && !effectiveSettings.baseUrl?.trim()) {
      els.glossaryPanel.hidden = true;
      els.settingsPanel.hidden = false;
      await refreshCacheStatsUi();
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

    const dhash =
      state.dhash ||
      (await computeDHashFromImage(state.originalBlob || state.originalImage).catch(() => ''));
    const result = await translatePanel({
      chapterUrl: currentChapterUrl,
      panelKey: state.panelKey,
      panelIndex: state.index,
      panelSrc: state.panel?.src || '',
      imageInput: state.originalBlob,
      settings: effectiveSettings,
      glossaryEntries: matchedGlossary.entries,
      seriesPrefix: matchedGlossary.seriesPrefix,
      bypassCache: true,
      skipPreFilter: true,
      retranslatePreset: preset,
      dhash,
    });

    await recordQuotaEvent({
      apiCalls: result.apiCallCount || 1,
      panelsTranslated: 1,
      durationMs: result.durationMs || 0,
    });
    await refreshQuotaUi();

    const regions = Array.isArray(result.regions) ? result.regions : [];
    await setCachedPanel(
      {
        key: result.cacheKey,
        chapterUrl: currentChapterUrl,
        panelKey: state.panelKey,
        panelIndex: state.index,
        settingsHash: result.settingsHash,
        dhash: result.dhash || dhash,
        regions,
        glossaryUpdates: result.glossaryUpdates,
        apiImageMeta: result.apiImageMeta,
        originalWidth: state.originalImage.naturalWidth,
        originalHeight: state.originalImage.naturalHeight,
        originalBlob: state.originalBlob,
        panelSrc: state.panel?.src || '',
        panelKind: state.panel?.kind || 'img',
      },
      undefined,
      { maxCacheBytes: maxCacheBytesFromSettings(currentSettings) },
    );

    const rendered = await renderTranslatedPanel({
      sourceImage: state.originalImage,
      regions,
      fontScale: currentSettings.fontScale,
      skipSfx: preset === 'include_sfx' ? false : currentSettings.skipSfx,
      includeDataUrl: false,
    });

    state.regions = regions;
    state.settingsHash = result.settingsHash;
    state.dhash = result.dhash || dhash;
    state.cacheKey = result.cacheKey;
    state.translatedCanvas = rendered.canvas;
    state.card.classList.remove('is-loading');
    state.card.setAttribute('data-translated-text', buildTranslatedTextAttr(regions));
    state.card.setAttribute('data-last-preset', result.appliedPreset || preset || 'default');
    state.card.removeAttribute('data-skipped-reason');
    state.canvas.classList.add('is-revealed');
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
    releaseOffscreenPanelMemory(panelStates, [state.index], {
      keepRadius: 6,
      overlayInPage: Boolean(currentSettings.overlayInPage),
    });
  } catch (err) {
    state.card.classList.remove('is-loading');
    state.statusEl.hidden = false;
    state.statusEl.classList.add('is-error');
    state.statusEl.textContent = `แปลซ้ำไม่สำเร็จ: ${err?.message || String(err)}`;
  } finally {
    state.retrying = false;
    state.retryBtn.disabled = false;
    if (state.presetSelect) state.presetSelect.disabled = false;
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
    await setCachedPanel(
      {
        key: newKey,
        chapterUrl: item.chapterUrl,
        panelKey: item.panelKey,
        panelIndex: item.panelIndex,
        settingsHash: targetHash,
        dhash: item.dhash || '',
        regions: item.regions,
        glossaryUpdates: item.glossaryUpdates,
        apiImageMeta: item.apiImageMeta,
        originalWidth: item.originalWidth,
        originalHeight: item.originalHeight,
        originalBlob: item.originalBlob,
        panelSrc: item.panelSrc,
        panelKind: item.panelKind,
      },
      undefined,
      { skipEviction: true },
    );

    item.key = newKey;
    item.settingsHash = targetHash;

    const state = panelStates[item.panelIndex];
    if (state) {
      state.cacheKey = newKey;
      state.settingsHash = targetHash;
    }
  }
}

function wakeViewportWaiter() {
  if (typeof viewportWakeResolve === 'function') {
    const fn = viewportWakeResolve;
    viewportWakeResolve = null;
    fn();
  }
}

function waitForViewportSignal(signal, timeoutMs = 1000) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (viewportWakeResolve === finish) {
        viewportWakeResolve = null;
      }
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    viewportWakeResolve = finish;
    signal?.addEventListener('abort', finish, { once: true });
    timer = setTimeout(finish, timeoutMs);
  });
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
  if (els.forceRetranslateBtn) els.forceRetranslateBtn.disabled = true;
  els.stopBtn.hidden = false;
  els.stopBtn.disabled = false;
  isShowingOriginal = false;
  els.toggleOriginalBtn.textContent = 'ดูต้นฉบับ';
  els.readerContainer.textContent = '';
  panelStates = [];
  latestVisibleIndices = [];
  updateProgress(0, 0);

  let total = 0;
  let completed = 0;
  let viewportObserverStarted = false;

  try {
    currentSettings = await getSettings();
    const effectiveSettings = getEffectiveSettings(currentSettings);
    if (!effectiveSettings.apiKey?.trim() && !effectiveSettings.baseUrl?.trim()) {
      setStatusMessage('กรุณากรอก API Key ในเมนู "ตั้งค่า" แล้วกด "บันทึก" ก่อนเริ่มแปล', true);
      els.glossaryPanel.hidden = true;
      els.settingsPanel.hidden = false;
      await refreshCacheStatsUi();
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

    const uiCards = panels.map((panel, idx) => {
      const ui = createPanelCard(idx);
      const panelKey = `${idx}:${panel.kind === 'canvas' ? 'canvas' : panel.src}`;
      panelStates[idx] = {
        index: idx,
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
      els.readerContainer.appendChild(ui.card);
      return ui;
    });

    const previousContextLines = [];
    const completedEntriesForSync = [];
    const completedSet = new Set();
    const failedSet = new Set();
    const inFlightSet = new Set();
    const maxCacheBytes = maxCacheBytesFromSettings(currentSettings);

    async function commitRenderedPanel(
      i,
      {
        panel,
        panelKey,
        ui,
        originalBlob,
        originalImage,
        regions,
        glossaryUpdates,
        apiImageMeta,
        finalCacheKey,
        finalHash,
        dhash = '',
        saveCacheRecord = false,
      },
    ) {
      if (signal.aborted || runId !== activeRunId) return;

      if (saveCacheRecord) {
        await setCachedPanel(
          {
            key: finalCacheKey,
            chapterUrl: currentChapterUrl,
            panelKey,
            panelIndex: i,
            settingsHash: finalHash,
            dhash,
            regions,
            glossaryUpdates,
            apiImageMeta,
            originalWidth: originalImage.naturalWidth,
            originalHeight: originalImage.naturalHeight,
            originalBlob,
            panelSrc: panel.src,
            panelKind: panel.kind,
          },
          undefined,
          { maxCacheBytes },
        );
      }

      const rendered = await renderTranslatedPanel({
        sourceImage: originalImage,
        regions,
        fontScale: currentSettings.fontScale,
        skipSfx: currentSettings.skipSfx,
        includeDataUrl: false,
      });

      if (signal.aborted || runId !== activeRunId) return;

      ui.card.classList.remove('is-loading');
      ui.statusEl.hidden = true;
      ui.card.setAttribute('data-translated-text', buildTranslatedTextAttr(regions));
      ui.canvas.classList.add('is-revealed');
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
        dhash,
        cacheKey: finalCacheKey,
        ...ui,
      };

      for (const r of regions) {
        if (typeof r?.thaiText === 'string' && r.thaiText.trim()) {
          previousContextLines.push(r.thaiText.trim());
        }
      }

      completedEntriesForSync.push({
        key: finalCacheKey,
        chapterUrl: currentChapterUrl,
        panelKey,
        panelIndex: i,
        settingsHash: finalHash,
        dhash,
        regions,
        glossaryUpdates,
        apiImageMeta,
        originalWidth: originalImage.naturalWidth,
        originalHeight: originalImage.naturalHeight,
        originalBlob,
        panelSrc: panel.src,
        panelKind: panel.kind,
      });

      const postGlossary = await findMatchingGlossary(currentChapterUrl);
      const postHash = computeSettingsHash(effectiveSettings, postGlossary.entries);
      if (postHash !== finalHash) {
        await syncChapterEntriesToHash(completedEntriesForSync, postHash);
      }

      completedSet.add(i);
      completed = completedSet.size;
      updateProgress(completed, total);
      await syncPanelOverlayToPage(i, rendered.canvas, {
        completed,
        total,
        panelSrc: panel.src || '',
      });

      releaseOffscreenPanelMemory(panelStates, [i], {
        keepRadius: 6,
        overlayInPage: Boolean(currentSettings.overlayInPage),
      });
    }

    async function processSinglePanel(i) {
      if (signal.aborted || runId !== activeRunId) return;
      if (completedSet.has(i) || failedSet.has(i) || inFlightSet.has(i)) return;

      inFlightSet.add(i);
      const panel = panels[i];
      const ui = uiCards[i];
      const panelKey = `${i}:${panel.kind === 'canvas' ? 'canvas' : panel.src}`;

      ui.card.classList.add('is-loading');
      ui.statusEl.hidden = false;
      ui.statusEl.classList.remove('is-error');
      ui.statusEl.textContent = 'กำลังแปลภาพนี้...';

      if (currentSettings.overlayInPage && Number.isInteger(currentTabId)) {
        chrome.runtime
          .sendMessage({
            type: 'MARK_PANEL_LOADING',
            tabId: currentTabId,
            panelIndex: i,
            completed,
            total,
          })
          .catch(() => {});
      }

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
        let panelDHash = '';
        let saveCacheRecord = false;
        let skippedReason = '';

        const existingCache = await getCachedPanel(expectedCacheKey);
        if (existingCache && existingCache.originalBlob) {
          originalBlob = existingCache.originalBlob;
          originalImage = await decodeBlobToImage(originalBlob);
          regions = Array.isArray(existingCache.regions) ? existingCache.regions : [];
          glossaryUpdates = Array.isArray(existingCache.glossaryUpdates)
            ? existingCache.glossaryUpdates
            : [];
          apiImageMeta = existingCache.apiImageMeta ?? null;
          panelDHash = existingCache.dhash || '';
          await recordQuotaEvent({ cacheHits: 1 });
          await refreshQuotaUi();
        } else if (existingCache && Array.isArray(existingCache.regions)) {
          // Metadata-only hit after LRU blob eviction: re-fetch raw image with 0 Vision AI calls
          originalBlob = await fetchPanelBlob(panel, signal, {
            referer: currentChapterUrl,
            tabId: currentTabId,
          });
          if (signal.aborted || runId !== activeRunId) return;
          originalImage = await decodeBlobToImage(originalBlob);
          if (signal.aborted || runId !== activeRunId) return;
          regions = existingCache.regions;
          glossaryUpdates = Array.isArray(existingCache.glossaryUpdates)
            ? existingCache.glossaryUpdates
            : [];
          apiImageMeta = existingCache.apiImageMeta ?? null;
          panelDHash = existingCache.dhash || '';
          saveCacheRecord = true;
          await recordQuotaEvent({ cacheHits: 1 });
          await refreshQuotaUi();
        } else {
          originalBlob = await fetchPanelBlob(panel, signal, {
            referer: currentChapterUrl,
            tabId: currentTabId,
          });
          if (signal.aborted || runId !== activeRunId) return;

          originalImage = await decodeBlobToImage(originalBlob);
          if (signal.aborted || runId !== activeRunId) return;

          panelDHash = await computeDHashFromImage(originalImage).catch(() => '');
          let handled = false;

          if (effectiveSettings.dhashCache && panelDHash) {
            const dhashHit = await findCachedPanelByDHash({
              dhash: panelDHash,
              settingsHash: preHash,
            });
            if (dhashHit?.record) {
              regions = Array.isArray(dhashHit.record.regions) ? dhashHit.record.regions : [];
              glossaryUpdates = Array.isArray(dhashHit.record.glossaryUpdates)
                ? dhashHit.record.glossaryUpdates
                : [];
              apiImageMeta = dhashHit.record.apiImageMeta ?? null;
              saveCacheRecord = true;
              handled = true;
              ui.card.setAttribute('data-cache-hit', 'dhash');
              await recordQuotaEvent({ cacheHits: 1, dhashHits: 1 });
              await refreshQuotaUi();
            }
          }

          if (!handled && effectiveSettings.preApiFilter) {
            const sample = extractSmallRgbaForPreFilter(originalImage);
            const preCheck = evaluatePreApiFilter({
              src: panel.src || '',
              rgbaData: sample?.rgbaData || null,
              width: sample?.width || 0,
              height: sample?.height || 0,
            });
            if (preCheck.skip) {
              regions = [];
              glossaryUpdates = [];
              apiImageMeta = null;
              saveCacheRecord = false;
              skippedReason = preCheck.reason || 'pre_filtered';
              handled = true;
              ui.card.setAttribute('data-skipped-reason', skippedReason);
              await recordQuotaEvent({ skippedPanels: 1 });
              await refreshQuotaUi();
            }
          }

          if (!handled) {
            const result = await translatePanel({
              chapterUrl: currentChapterUrl,
              panelKey,
              panelIndex: i,
              panelSrc: panel.src || '',
              imageInput: originalBlob,
              settings: effectiveSettings,
              glossaryEntries: preGlossary.entries,
              seriesPrefix: preGlossary.seriesPrefix,
              previousContext: previousContextLines.slice(-6).join('\n'),
              dhash: panelDHash,
              skipPreFilter: true,
              signal,
            });
            if (signal.aborted || runId !== activeRunId) return;

            regions = Array.isArray(result.regions) ? result.regions : [];
            glossaryUpdates = Array.isArray(result.glossaryUpdates)
              ? result.glossaryUpdates
              : [];
            apiImageMeta = result.apiImageMeta ?? null;
            finalCacheKey = result.cacheKey || expectedCacheKey;
            finalHash = result.settingsHash || preHash;
            saveCacheRecord = true;
            await recordQuotaEvent({
              apiCalls: result.apiCallCount || 1,
              panelsTranslated: 1,
              durationMs: result.durationMs || 0,
            });
            await refreshQuotaUi();
          }
        }

        await commitRenderedPanel(i, {
          panel,
          panelKey,
          ui,
          originalBlob,
          originalImage,
          regions,
          glossaryUpdates,
          apiImageMeta,
          finalCacheKey,
          finalHash,
          dhash: panelDHash,
          saveCacheRecord,
        });
        if (skippedReason) {
          ui.statusEl.hidden = false;
          ui.statusEl.textContent = `ข้ามก่อนยิง AI (${skippedReason})`;
        }
      } catch (err) {
        if (isAbortError(err) || signal.aborted || runId !== activeRunId) {
          ui.card.classList.remove('is-loading');
          return;
        }
        failedSet.add(i);
        ui.card.classList.remove('is-loading');
        ui.statusEl.hidden = false;
        ui.statusEl.classList.add('is-error');
        ui.statusEl.textContent = `เกิดข้อผิดพลาด: ${err?.message || String(err)}`;
      } finally {
        inFlightSet.delete(i);
      }
    }

    async function processBatchPanels(batchPanels) {
      if (!Array.isArray(batchPanels) || batchPanels.length === 0) return;
      if (batchPanels.length === 1) {
        await processSinglePanel(batchPanels[0].index);
        return;
      }

      const preGlossary = await findMatchingGlossary(currentChapterUrl);
      const preHash = computeSettingsHash(effectiveSettings, preGlossary.entries);
      const uncached = [];

      for (const panel of batchPanels) {
        if (signal.aborted || runId !== activeRunId) return;
        const i = panel.index;
        if (completedSet.has(i) || failedSet.has(i) || inFlightSet.has(i)) continue;
        const panelKey = `${i}:${panel.kind === 'canvas' ? 'canvas' : panel.src}`;
        const expectedCacheKey = buildPanelCacheKey({
          chapterUrl: currentChapterUrl,
          panelKey,
          settingsHash: preHash,
        });
        const existingCache = await getCachedPanel(expectedCacheKey);
        if (existingCache) {
          await processSinglePanel(i);
        } else {
          uncached.push({ index: i, panel, panelKey, ui: uiCards[i] });
        }
      }

      if (uncached.length === 0 || signal.aborted || runId !== activeRunId) return;
      if (uncached.length === 1) {
        await processSinglePanel(uncached[0].index);
        return;
      }

      for (const entry of uncached) {
        inFlightSet.add(entry.index);
        entry.ui.card.classList.add('is-loading');
        entry.ui.statusEl.hidden = false;
        entry.ui.statusEl.classList.remove('is-error');
        entry.ui.statusEl.textContent = 'กำลังแปลแบบรวมกลุ่ม...';
        if (currentSettings.overlayInPage && Number.isInteger(currentTabId)) {
          chrome.runtime
            .sendMessage({
              type: 'MARK_PANEL_LOADING',
              tabId: currentTabId,
              panelIndex: entry.index,
              completed,
              total,
            })
            .catch(() => {});
        }
      }

      try {
        const toTranslate = [];
        for (const entry of uncached) {
          if (signal.aborted || runId !== activeRunId) return;
          entry.originalBlob = await fetchPanelBlob(entry.panel, signal, {
            referer: currentChapterUrl,
            tabId: currentTabId,
          });
          if (signal.aborted || runId !== activeRunId) return;
          entry.originalImage = await decodeBlobToImage(entry.originalBlob);
          entry.dhash = await computeDHashFromImage(entry.originalImage).catch(() => '');

          if (effectiveSettings.dhashCache && entry.dhash) {
            const dhashHit = await findCachedPanelByDHash({
              dhash: entry.dhash,
              settingsHash: preHash,
            });
            if (dhashHit?.record) {
              entry.ui.card.setAttribute('data-cache-hit', 'dhash');
              await recordQuotaEvent({ cacheHits: 1, dhashHits: 1 });
              await refreshQuotaUi();
              await commitRenderedPanel(entry.index, {
                panel: entry.panel,
                panelKey: entry.panelKey,
                ui: entry.ui,
                originalBlob: entry.originalBlob,
                originalImage: entry.originalImage,
                regions: Array.isArray(dhashHit.record.regions) ? dhashHit.record.regions : [],
                glossaryUpdates: Array.isArray(dhashHit.record.glossaryUpdates)
                  ? dhashHit.record.glossaryUpdates
                  : [],
                apiImageMeta: dhashHit.record.apiImageMeta ?? null,
                finalCacheKey: buildPanelCacheKey({
                  chapterUrl: currentChapterUrl,
                  panelKey: entry.panelKey,
                  settingsHash: preHash,
                }),
                finalHash: preHash,
                dhash: entry.dhash,
                saveCacheRecord: true,
              });
              continue;
            }
          }

          if (effectiveSettings.preApiFilter) {
            const sample = extractSmallRgbaForPreFilter(entry.originalImage);
            const preCheck = evaluatePreApiFilter({
              src: entry.panel?.src || '',
              rgbaData: sample?.rgbaData || null,
              width: sample?.width || 0,
              height: sample?.height || 0,
            });
            if (preCheck.skip) {
              entry.ui.card.setAttribute('data-skipped-reason', preCheck.reason || 'pre_filtered');
              await recordQuotaEvent({ skippedPanels: 1 });
              await refreshQuotaUi();
              await commitRenderedPanel(entry.index, {
                panel: entry.panel,
                panelKey: entry.panelKey,
                ui: entry.ui,
                originalBlob: entry.originalBlob,
                originalImage: entry.originalImage,
                regions: [],
                glossaryUpdates: [],
                apiImageMeta: null,
                finalCacheKey: '',
                finalHash: preHash,
                dhash: entry.dhash,
                saveCacheRecord: false,
              });
              entry.ui.statusEl.hidden = false;
              entry.ui.statusEl.textContent = `ข้ามก่อนยิง AI (${preCheck.reason || 'pre_filtered'})`;
              continue;
            }
          }

          toTranslate.push(entry);
        }

        if (toTranslate.length === 0 || signal.aborted || runId !== activeRunId) {
          return;
        }

        if (toTranslate.length === 1) {
          const single = toTranslate[0];
          const res = await translatePanel({
            chapterUrl: currentChapterUrl,
            panelKey: single.panelKey,
            panelIndex: single.index,
            panelSrc: single.panel?.src || '',
            imageInput: single.originalBlob,
            settings: effectiveSettings,
            glossaryEntries: preGlossary.entries,
            seriesPrefix: preGlossary.seriesPrefix,
            previousContext: previousContextLines.slice(-6).join('\n'),
            dhash: single.dhash,
            skipPreFilter: true,
            signal,
          });
          if (signal.aborted || runId !== activeRunId) return;
          await recordQuotaEvent({
            apiCalls: res.apiCallCount || 1,
            panelsTranslated: 1,
            durationMs: res.durationMs || 0,
          });
          await refreshQuotaUi();
          await commitRenderedPanel(single.index, {
            panel: single.panel,
            panelKey: single.panelKey,
            ui: single.ui,
            originalBlob: single.originalBlob,
            originalImage: single.originalImage,
            regions: Array.isArray(res.regions) ? res.regions : [],
            glossaryUpdates: Array.isArray(res.glossaryUpdates) ? res.glossaryUpdates : [],
            apiImageMeta: res.apiImageMeta ?? null,
            finalCacheKey: res.cacheKey || buildPanelCacheKey({
              chapterUrl: currentChapterUrl,
              panelKey: single.panelKey,
              settingsHash: preHash,
            }),
            finalHash: res.settingsHash || preHash,
            dhash: single.dhash,
            saveCacheRecord: true,
          });
          return;
        }

        const batchResults = await translatePanelBatch({
          chapterUrl: currentChapterUrl,
          items: toTranslate.map((entry) => ({
            panelIndex: entry.index,
            panelKey: entry.panelKey,
            imageInput: entry.originalBlob,
            dhash: entry.dhash,
          })),
          settings: effectiveSettings,
          glossaryEntries: preGlossary.entries,
          seriesPrefix: preGlossary.seriesPrefix,
          previousContext: previousContextLines.slice(-6).join('\n'),
          signal,
          maxCacheBytes,
        });
        if (signal.aborted || runId !== activeRunId) return;

        const batchDuration = Number(batchResults[0]?.durationMs || 0);
        await recordQuotaEvent({
          apiCalls: 1,
          panelsTranslated: toTranslate.length,
          durationMs: batchDuration,
        });
        await refreshQuotaUi();

        for (let idx = 0; idx < toTranslate.length; idx += 1) {
          const entry = toTranslate[idx];
          const res = batchResults[idx] || {};
          await commitRenderedPanel(entry.index, {
            panel: entry.panel,
            panelKey: entry.panelKey,
            ui: entry.ui,
            originalBlob: entry.originalBlob,
            originalImage: entry.originalImage,
            regions: Array.isArray(res.regions) ? res.regions : [],
            glossaryUpdates: Array.isArray(res.glossaryUpdates) ? res.glossaryUpdates : [],
            apiImageMeta: res.apiImageMeta ?? null,
            finalCacheKey: res.cacheKey || buildPanelCacheKey({
              chapterUrl: currentChapterUrl,
              panelKey: entry.panelKey,
              settingsHash: preHash,
            }),
            finalHash: res.settingsHash || preHash,
            dhash: entry.dhash,
            saveCacheRecord: true,
          });
        }
      } catch (err) {
        if (isAbortError(err) || signal.aborted || runId !== activeRunId) {
          for (const entry of uncached) {
            entry.ui.card.classList.remove('is-loading');
          }
          return;
        }
        for (const entry of uncached) {
          failedSet.add(entry.index);
          entry.ui.card.classList.remove('is-loading');
          entry.ui.statusEl.hidden = false;
          entry.ui.statusEl.classList.add('is-error');
          entry.ui.statusEl.textContent = `เกิดข้อผิดพลาด: ${err?.message || String(err)}`;
        }
      } finally {
        for (const entry of uncached) {
          inFlightSet.delete(entry.index);
        }
      }
    }

    if (!effectiveSettings.viewportFirst) {
      if (!effectiveSettings.smartBatching) {
        for (let i = 0; i < total; i += 1) {
          if (signal.aborted || runId !== activeRunId) break;
          await processSinglePanel(i);
        }
      } else {
        const batches = planPanelBatches(panels, { maxWidth: effectiveSettings.maxApiWidth });
        for (const batch of batches) {
          if (signal.aborted || runId !== activeRunId) break;
          if (batch.isBatched) {
            await processBatchPanels(batch.panels);
          } else {
            await processSinglePanel(batch.panels[0].index);
          }
        }
      }
    } else {
      viewportObserverStarted = true;
      const startResp = await chrome.runtime
        .sendMessage({ type: 'START_VIEWPORT_OBSERVER', tabId: currentTabId })
        .catch(() => ({ indices: [] }));
      if (Array.isArray(startResp?.indices)) {
        latestVisibleIndices = startResp.indices;
      }

      while (
        completedSet.size + failedSet.size < total &&
        !signal.aborted &&
        runId === activeRunId
      ) {
        let priorityIndices = computeViewportPriorityIndices({
          totalPanels: total,
          visibleIndices: latestVisibleIndices,
          completedSet,
          failedSet,
          inFlightSet,
          prefetchAhead: effectiveSettings.prefetchAhead,
        });

        if (priorityIndices.length === 0) {
          const visResp = await chrome.runtime
            .sendMessage({ type: 'GET_VISIBLE_PANELS', tabId: currentTabId })
            .catch(() => ({ indices: [] }));
          if (Array.isArray(visResp?.indices)) {
            latestVisibleIndices = visResp.indices;
          }
          priorityIndices = computeViewportPriorityIndices({
            totalPanels: total,
            visibleIndices: latestVisibleIndices,
            completedSet,
            failedSet,
            inFlightSet,
            prefetchAhead: effectiveSettings.prefetchAhead,
          });
          if (priorityIndices.length === 0) {
            setStatusMessage(
              `แปลภาพที่กำลังอ่านครบแล้ว (${completedSet.size} / ${total} รูป) — เลื่อนหน้าเพื่อแปลต่อ`,
            );
            await waitForViewportSignal(signal, 900);
            continue;
          }
        }

        setStatusMessage('');

        if (effectiveSettings.smartBatching && priorityIndices.length >= 2) {
          const orderedTargets = priorityIndices
            .map((idx) => panels[idx])
            .filter(Boolean);
          const planned = planPanelBatches(orderedTargets, {
            maxWidth: effectiveSettings.maxApiWidth,
          });
          const firstBatch = planned[0];
          if (firstBatch?.isBatched) {
            await processBatchPanels(firstBatch.panels);
            continue;
          }
        }

        const nextIdx = priorityIndices[0];
        if (Number.isInteger(nextIdx)) {
          await processSinglePanel(nextIdx);
        }
      }

      if (!signal.aborted && runId === activeRunId && completedSet.size + failedSet.size >= total) {
        setStatusMessage('');
      }
    }

    if (signal.aborted && runId === activeRunId) {
      updateProgress(completed, total, '(หยุดแล้ว)');
    }
  } finally {
    if (viewportObserverStarted && Number.isInteger(currentTabId)) {
      chrome.runtime
        .sendMessage({ type: 'STOP_VIEWPORT_OBSERVER', tabId: currentTabId })
        .catch(() => {});
    }
    wakeViewportWaiter();
    if (runId === activeRunId) {
      els.translateBtn.disabled = false;
      if (els.forceRetranslateBtn) els.forceRetranslateBtn.disabled = false;
      els.stopBtn.disabled = true;
      els.stopBtn.hidden = true;
      if (currentAbortController === abortController) {
        currentAbortController = null;
      }
    }
  }
}

function wireEvents() {
  els.settingsToggleBtn.addEventListener('click', async () => {
    const willShow = els.settingsPanel.hidden;
    els.glossaryPanel.hidden = true;
    els.settingsPanel.hidden = !willShow;
    if (willShow) {
      if (!currentChapterUrl) {
        try {
          const tabResp = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_CHAPTER_TAB' });
          if (tabResp?.ok && tabResp.url) {
            currentChapterUrl = normalizeChapterUrl(tabResp.url);
            if (Number.isInteger(tabResp.tabId)) currentTabId = tabResp.tabId;
          }
        } catch {
          // Ignore tab lookup failure
        }
      }
      syncAutoTranslateSiteUi(currentChapterUrl, currentSettings);
      await refreshQuotaUi();
      await refreshDetectorStatusUi();
      await refreshCacheStatsUi();
    }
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

  els.cacheSeriesList?.addEventListener('click', async (event) => {
    const btn = event.target.closest('.cache-clear-series-btn');
    if (!btn) return;
    const prefix = btn.dataset.seriesPrefix;
    if (!prefix) return;
    await clearCachedSeries(prefix);
    await refreshCacheStatsUi();
    setStatusMessage(`ล้างแคชของ ${prefix} แล้ว`);
  });

  els.quotaResetBtn?.addEventListener('click', async () => {
    await resetDailyQuotaStats();
    await refreshQuotaUi();
    setStatusMessage('รีเซ็ตตัวนับโควต้ารายวันแล้ว');
  });

  els.onnxModelBtn?.addEventListener('click', () => {
    if (els.onnxModelInput) {
      els.onnxModelInput.value = '';
      els.onnxModelInput.click();
    }
  });

  els.onnxModelInput?.addEventListener('change', async () => {
    const file = els.onnxModelInput.files?.[0];
    if (!file) return;
    await saveLocalOnnxModelMeta({
      name: file.name,
      sizeBytes: file.size,
      updatedAt: Date.now(),
    });
    await refreshDetectorStatusUi();
    setStatusMessage(`บันทึกข้อมูลโมเดลในเครื่อง ${file.name} แล้ว`);
  });

  els.cacheClearAllBtn?.addEventListener('click', async () => {
    await clearAllCache();
    await refreshCacheStatsUi();
    setStatusMessage('ล้างแคชทั้งหมดในเครื่องแล้ว');
  });

  const pushLiveFilterPreview = () => {
    const dimmer = Number(els.nightDimmerRange?.value ?? currentSettings.nightDimmer ?? 100);
    const warm = Boolean(els.warmPaperCheckbox?.checked);
    if (els.nightDimmerValue) {
      els.nightDimmerValue.textContent = `${dimmer}%`;
    }
    applyLocalReaderFilter({ nightDimmer: dimmer, warmPaper: warm });
    if (Number.isInteger(currentTabId)) {
      chrome.runtime
        .sendMessage({
          type: 'APPLY_READER_FILTER',
          tabId: currentTabId,
          nightDimmer: dimmer,
          warmPaper: warm,
        })
        .catch(() => {});
    }
  };

  els.nightDimmerRange?.addEventListener('input', pushLiveFilterPreview);
  els.warmPaperCheckbox?.addEventListener('change', pushLiveFilterPreview);

  els.saveSettingsBtn.addEventListener('click', async () => {
    const prevOverlay = Boolean(currentSettings.overlayInPage);
    const prevTheater = Boolean(currentSettings.theaterMode);
    const prevWidth = currentSettings.theaterWidth;
    const prevHideClutter = currentSettings.hideClutter !== false;
    const prevDimmer = Number(currentSettings.nightDimmer ?? 100);
    const prevWarm = Boolean(currentSettings.warmPaper);
    const prevSpeed = Number(currentSettings.autoScrollSpeed ?? 60);

    const nextAutoSites =
      els.autoTranslateSiteCheckbox && currentChapterUrl
        ? toggleAutoTranslateSite(
            currentChapterUrl,
            currentSettings.autoTranslateSites,
            els.autoTranslateSiteCheckbox.checked,
          )
        : currentSettings.autoTranslateSites;

    currentSettings = await saveSettings({
      provider: els.providerSelect.value,
      apiKey: els.apiKeyInput.value,
      baseUrl: els.baseUrlInput.value,
      model: els.modelInput.value,
      fallbackModel: els.fallbackModelInput ? els.fallbackModelInput.value : '',
      styleMode: els.styleModeSelect.value,
      skipSfx: els.skipSfxCheckbox.checked,
      overlayInPage: els.overlayInPageCheckbox ? els.overlayInPageCheckbox.checked : true,
      sliceTallPanels: els.sliceTallPanelsCheckbox ? els.sliceTallPanelsCheckbox.checked : false,
      viewportFirst: els.viewportFirstCheckbox ? els.viewportFirstCheckbox.checked : false,
      smartBatching: els.smartBatchingCheckbox ? els.smartBatchingCheckbox.checked : false,
      theaterMode: els.theaterModeCheckbox ? els.theaterModeCheckbox.checked : false,
      hideClutter: els.hideClutterCheckbox ? els.hideClutterCheckbox.checked : true,
      autoTranslateSites: nextAutoSites,
      warmPaper: els.warmPaperCheckbox ? els.warmPaperCheckbox.checked : false,
      preApiFilter: els.preApiFilterCheckbox ? els.preApiFilterCheckbox.checked : false,
      enhanceApiImage: els.enhanceApiImageCheckbox ? els.enhanceApiImageCheckbox.checked : false,
      advancedLocalDetector: els.advancedDetectorCheckbox
        ? els.advancedDetectorCheckbox.checked
        : false,
      dhashCache: els.dhashCacheCheckbox ? els.dhashCacheCheckbox.checked : false,
      dailyQuotaLimit: els.dailyQuotaLimitInput
        ? els.dailyQuotaLimitInput.value
        : DEFAULT_SETTINGS.dailyQuotaLimit,
      nightDimmer: els.nightDimmerRange ? els.nightDimmerRange.value : DEFAULT_SETTINGS.nightDimmer,
      autoScrollSpeed: els.autoScrollSpeedInput
        ? els.autoScrollSpeedInput.value
        : DEFAULT_SETTINGS.autoScrollSpeed,
      theaterWidth: els.theaterWidthSelect ? els.theaterWidthSelect.value : DEFAULT_SETTINGS.theaterWidth,
      maxCacheMb: els.maxCacheMbInput ? els.maxCacheMbInput.value : DEFAULT_SETTINGS.maxCacheMb,
      fontSize: els.fontSizeSelect.value,
    });
    applySettingsToForm(currentSettings);
    await refreshQuotaUi();
    await refreshDetectorStatusUi();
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

    if (
      (prevTheater !== currentSettings.theaterMode ||
        prevWidth !== currentSettings.theaterWidth ||
        prevHideClutter !== (currentSettings.hideClutter !== false)) &&
      Number.isInteger(currentTabId)
    ) {
      chrome.runtime
        .sendMessage({
          type: 'APPLY_THEATER_MODE',
          tabId: currentTabId,
          enabled: Boolean(currentSettings.theaterMode),
          width: currentSettings.theaterWidth || DEFAULT_SETTINGS.theaterWidth,
          hideClutter: currentSettings.hideClutter !== false,
        })
        .catch(() => {});
    }

    if (
      (prevDimmer !== currentSettings.nightDimmer || prevWarm !== currentSettings.warmPaper) &&
      Number.isInteger(currentTabId)
    ) {
      chrome.runtime
        .sendMessage({
          type: 'APPLY_READER_FILTER',
          tabId: currentTabId,
          nightDimmer: Number(currentSettings.nightDimmer ?? 100),
          warmPaper: Boolean(currentSettings.warmPaper),
        })
        .catch(() => {});
    }

    if (prevSpeed !== currentSettings.autoScrollSpeed && Number.isInteger(currentTabId)) {
      chrome.runtime
        .sendMessage({
          type: 'CONTROL_AUTO_SCROLL',
          tabId: currentTabId,
          action: 'speed',
          speed: Number(currentSettings.autoScrollSpeed ?? 60),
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

  els.glossaryExportBtn?.addEventListener('click', async () => {
    try {
      const jsonText = await exportGlossariesJson();
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'thai-manga-glossary.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatusMessage('ส่งออกไฟล์คลังคำศัพท์ JSON แล้ว');
    } catch (err) {
      setStatusMessage(`ส่งออกคำศัพท์ไม่สำเร็จ: ${err?.message || String(err)}`, true);
    }
  });

  els.glossaryImportBtn?.addEventListener('click', () => {
    if (els.glossaryImportInput) {
      els.glossaryImportInput.value = '';
      els.glossaryImportInput.click();
    }
  });

  els.glossaryImportInput?.addEventListener('change', async () => {
    const file = els.glossaryImportInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const fallbackPrefix =
        els.glossaryPrefixInput.value.trim() || deriveSeriesPrefix(currentChapterUrl);
      const summary = await importGlossariesJson(text, undefined, {
        fallbackSeriesPrefix: fallbackPrefix,
      });
      if (currentChapterUrl) {
        const matched = await findMatchingGlossary(currentChapterUrl);
        els.glossaryPrefixInput.value = matched.seriesPrefix || fallbackPrefix;
        glossaryDraftEntries = Array.isArray(matched.entries)
          ? matched.entries.map((e) => ({ ...e }))
          : [];
        renderGlossaryList();
      }
      setStatusMessage(
        `นำเข้าคำศัพท์ ${summary.importedEntryCount} คำ (${summary.importedSeriesCount} เรื่อง) สำเร็จ`,
      );
    } catch (err) {
      setStatusMessage(`นำเข้าคำศัพท์ไม่สำเร็จ: ${err?.message || String(err)}`, true);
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

  els.forceRetranslateBtn?.addEventListener('click', async () => {
    let targetUrl = currentChapterUrl;
    if (!targetUrl) {
      try {
        const tabResp = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_CHAPTER_TAB' });
        if (tabResp?.ok && tabResp.url) {
          targetUrl = normalizeChapterUrl(tabResp.url);
          currentChapterUrl = targetUrl;
          if (Number.isInteger(tabResp.tabId)) currentTabId = tabResp.tabId;
        }
      } catch {
        // Ignore lookup error
      }
    }
    if (targetUrl) {
      await clearCachedChapter(targetUrl);
    }
    translateChapter();
  });

  els.stopBtn.addEventListener('click', () => {
    els.stopBtn.disabled = true;
    currentAbortController?.abort();
  });

  els.toggleOriginalBtn.addEventListener('click', async () => {
    isShowingOriginal = !isShowingOriginal;
    els.toggleOriginalBtn.textContent = isShowingOriginal ? 'ดูฉบับแปล' : 'ดูต้นฉบับ';

    if (currentSettings.overlayInPage && Number.isInteger(currentTabId)) {
      chrome.runtime
        .sendMessage({
          type: 'TOGGLE_IN_PAGE_OVERLAY',
          tabId: currentTabId,
          showOriginal: isShowingOriginal,
        })
        .catch(() => {});
    }

    for (const state of panelStates) {
      if (!state || (!state.originalImage && !state.originalBlob && !state.panel?.src)) continue;
      const drawable = isShowingOriginal
        ? await ensurePanelOriginalImage(state)
        : state.translatedCanvas || (await ensurePanelTranslatedCanvas(state));
      if (!drawable) continue;
      const w = state.originalImage?.naturalWidth || drawable.width;
      const h = state.originalImage?.naturalHeight || drawable.height;
      blitCanvas(state.canvas, drawable, w, h);
    }
  });

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((msg, sender) => {
      if (msg?.type === 'VIEWPORT_PANELS_CHANGED') {
        if (
          !sender?.tab?.id ||
          !Number.isInteger(currentTabId) ||
          sender.tab.id === currentTabId
        ) {
          latestVisibleIndices = Array.isArray(msg.indices) ? msg.indices : [];
          wakeViewportWaiter();
        }
      } else if (msg?.type === 'CHAPTER_TAB_CHANGED' && currentAbortController) {
        const shouldAbort = shouldAbortOnTabEvent({
          trackedTabId: currentTabId,
          trackedChapterUrl: currentChapterUrl,
          eventType: msg.reason === 'closed' ? 'removed' : 'updated',
          tabId: msg.tabId,
          newUrl: msg.url,
        });
        if (shouldAbort) {
          setStatusMessage('หยุดคิวแปลอัตโนมัติเนื่องจากเปลี่ยนหน้าหรือปิดแท็บ');
          currentAbortController.abort();
        }
      } else if (msg?.type === 'RETRANSLATE_PANEL_REQUEST') {
        if (!Number.isInteger(currentTabId) || msg.tabId === currentTabId) {
          let targetIdx = Number.isInteger(msg.panelIndex) ? msg.panelIndex : null;
          if (targetIdx === null && msg.srcUrl) {
            const found = panelStates.find((st) => st?.panel?.src === msg.srcUrl);
            if (found) targetIdx = found.index;
          }
          if (targetIdx !== null && panelStates[targetIdx]) {
            retranslateSinglePanel(targetIdx, { preset: msg.preset || 'default' });
          }
        }
      } else if (msg?.type === 'CHAPTER_TAB_LOADED') {
        const matchesTab = !Number.isInteger(currentTabId) || msg.tabId === currentTabId;
        const normNext = normalizeChapterUrl(msg.url);
        if (
          matchesTab &&
          normNext &&
          normNext !== currentChapterUrl &&
          isAutoTranslateEnabledForUrl(normNext, currentSettings.autoTranslateSites)
        ) {
          currentTabId = msg.tabId;
          currentChapterUrl = normNext;
          syncAutoTranslateSiteUi(currentChapterUrl, currentSettings);
          const effective = getEffectiveSettings(currentSettings);
          if (effective.apiKey?.trim() || effective.baseUrl?.trim()) {
            findMatchingGlossary(normNext)
              .then((matched) => {
                els.glossaryPrefixInput.value =
                  matched.seriesPrefix || deriveSeriesPrefix(normNext);
                glossaryDraftEntries = Array.isArray(matched.entries)
                  ? matched.entries.map((e) => ({ ...e }))
                  : [];
              })
              .catch(() => {})
              .finally(() => {
                translateChapter();
              });
          }
        }
      }
    });
  }
}

async function init() {
  wireEvents();
  await loadBundledThaiFonts().catch(() => {});

  currentSettings = await getSettings();
  applySettingsToForm(currentSettings);
  updateProgress(0, 0);
  await refreshQuotaUi();
  await refreshDetectorStatusUi();

  try {
    const tabResp = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_CHAPTER_TAB' });
    if (tabResp?.ok && tabResp.url) {
      currentChapterUrl = normalizeChapterUrl(tabResp.url);
      if (Number.isInteger(tabResp.tabId)) {
        currentTabId = tabResp.tabId;
      }
      syncAutoTranslateSiteUi(currentChapterUrl, currentSettings);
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
