/**
 * Manga Translator — Frontend App
 * Handles: Drag & Drop, Queue, API calls, Before/After Slider, Download
 */

const API_BASE = window.location.origin;

// ─── State ────────────────────────────────────────────────────────────────────
const state = {
  apiKey: '',
  model: 'gemini-2.5-flash-lite',
  confidence: 0.35,
  queue: [],          // { id, file, name, size, thumbUrl, status, result }
  results: [],        // processed results { filename, imageB64, translations, ... }
  currentResultIdx: 0,
  isTranslating: false,
};

// ─── DOM Refs ─────────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const dropZone          = $('drop-zone');
const fileInput         = $('file-input');
const queueSection      = $('queue-section');
const queueList         = $('queue-list');
const resultSection     = $('result-section');
const imgBefore         = $('img-before');
const imgAfter          = $('img-after');
const comparisonClip    = $('comparison-clip');
const comparisonDivider = $('comparison-divider');
const logEntries        = $('log-entries');
const resultCounter     = $('result-counter');
const toast             = $('toast');
const apiKeyInput       = $('api-key-input');
const settingsPanel     = $('settings-panel');
const settingsOverlay   = $('settings-overlay');
const apiKeyWarning     = $('api-key-warning');
const modelSelect       = $('model-select');
const confidenceSlider  = $('confidence-slider');
const confidenceValue   = $('confidence-value');
const loadingOverlay    = $('loading-overlay');
const loadingText       = $('loading-text');
const loadingSub        = $('loading-sub');

// ─── Settings ─────────────────────────────────────────────────────────────────
function loadSettings() {
  state.apiKey     = localStorage.getItem('manga_api_key') || '';
  state.model      = localStorage.getItem('manga_model') || 'gemini-2.5-flash-lite';
  state.confidence = parseFloat(localStorage.getItem('manga_confidence') || '0.35');

  apiKeyInput.value       = state.apiKey;
  modelSelect.value       = state.model;
  confidenceSlider.value  = Math.round(state.confidence * 100);
  confidenceValue.textContent = `${Math.round(state.confidence * 100)}%`;
  updateApiKeyWarning();
}

function saveSettings() {
  state.apiKey     = apiKeyInput.value.trim();
  state.model      = modelSelect.value;
  state.confidence = parseInt(confidenceSlider.value) / 100;

  localStorage.setItem('manga_api_key',     state.apiKey);
  localStorage.setItem('manga_model',       state.model);
  localStorage.setItem('manga_confidence',  state.confidence.toString());

  updateApiKeyWarning();
  closeSettings();
  showToast('บันทึกการตั้งค่าแล้ว ✓', 'success');
}

function updateApiKeyWarning() {
  apiKeyWarning.classList.toggle('hidden', state.apiKey.length >= 10);
}

function openSettings() {
  settingsPanel.classList.add('open');
  settingsOverlay.classList.add('visible');
  apiKeyInput.focus();
}
function closeSettings() {
  settingsPanel.classList.remove('open');
  settingsOverlay.classList.remove('visible');
}

$('btn-settings').addEventListener('click', openSettings);
$('btn-close-settings').addEventListener('click', closeSettings);
settingsOverlay.addEventListener('click', closeSettings);
$('btn-save-settings').addEventListener('click', saveSettings);
$('btn-open-settings-warn').addEventListener('click', openSettings);

$('btn-toggle-key').addEventListener('click', () => {
  apiKeyInput.type = apiKeyInput.type === 'password' ? 'text' : 'password';
});

confidenceSlider.addEventListener('input', () => {
  confidenceValue.textContent = `${confidenceSlider.value}%`;
});

// ─── Drop Zone ────────────────────────────────────────────────────────────────
dropZone.addEventListener('dragenter', (e) => { e.preventDefault(); dropZone.classList.add('dragging'); });
dropZone.addEventListener('dragover',  (e) => { e.preventDefault(); dropZone.classList.add('dragging'); });
dropZone.addEventListener('dragleave', (e) => {
  if (!dropZone.contains(e.relatedTarget)) dropZone.classList.remove('dragging');
});
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragging');
  const files = Array.from(e.dataTransfer.files).filter(isValidImage);
  if (files.length) addFilesToQueue(files);
  else showToast('ไฟล์ไม่รองรับ กรุณาใช้ JPG/PNG/WEBP', 'error');
});

// คลิกที่ drop zone เพื่อเปิด file picker
dropZone.addEventListener('click', (e) => {
  // ไม่ trigger ถ้าคลิกที่ input โดยตรง
  if (e.target !== fileInput) fileInput.click();
});
dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
});
fileInput.addEventListener('change', () => {
  const files = Array.from(fileInput.files).filter(isValidImage);
  if (files.length) addFilesToQueue(files);
  fileInput.value = '';
});

function isValidImage(file) {
  return ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.type);
}

// ─── Queue Management ─────────────────────────────────────────────────────────
let itemIdCounter = 0;

function addFilesToQueue(files) {
  files.forEach(file => {
    const id = ++itemIdCounter;
    const thumbUrl = URL.createObjectURL(file);
    const item = { id, file, name: file.name, size: file.size, thumbUrl, status: 'pending', result: null };
    state.queue.push(item);
    renderQueueItem(item);
  });
  queueSection.classList.remove('hidden');
  showToast(`เพิ่ม ${files.length} ไฟล์เข้าคิว`, 'info');
}

function renderQueueItem(item) {
  const el = document.createElement('div');
  el.className = 'queue-item';
  el.id = `queue-item-${item.id}`;
  el.innerHTML = `
    <img class="queue-thumb" src="${item.thumbUrl}" alt="${escapeHtml(item.name)}" />
    <div class="queue-info">
      <div class="queue-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
      <div class="queue-meta">${formatBytes(item.size)}</div>
      <div class="queue-progress"><div class="queue-progress-bar" id="prog-${item.id}"></div></div>
    </div>
    <span class="queue-status pending" id="status-${item.id}">รอแปล</span>
    <button class="queue-remove" title="ลบออก" aria-label="Remove ${escapeHtml(item.name)}" onclick="removeFromQueue(${item.id})">✕</button>
  `;
  queueList.appendChild(el);
}

function removeFromQueue(id) {
  state.queue = state.queue.filter(i => i.id !== id);
  const el = $(`queue-item-${id}`);
  if (el) {
    el.style.opacity = '0';
    el.style.transform = 'translateX(20px)';
    el.style.transition = 'all 0.25s ease';
    setTimeout(() => el.remove(), 250);
  }
  if (!state.queue.length) queueSection.classList.add('hidden');
}

function setItemStatus(id, status, text) {
  const statusEl = $(`status-${id}`);
  const progBar  = $(`prog-${id}`);
  if (!statusEl) return;
  statusEl.className = `queue-status ${status}`;
  statusEl.textContent = text;
  if (progBar) {
    if (status === 'loading') {
      progBar.classList.add('indeterminate');
    } else {
      progBar.classList.remove('indeterminate');
      progBar.style.width = status === 'done' ? '100%' : '0';
    }
  }
}

$('btn-clear-queue').addEventListener('click', () => {
  state.queue = [];
  queueList.innerHTML = '';
  queueSection.classList.add('hidden');
});

// ─── Loading Overlay ──────────────────────────────────────────────────────────
function showLoading(text = 'กำลังประมวลผล...', sub = 'OCR → แปล → Inpainting → Typeset') {
  loadingText.textContent = text;
  loadingSub.textContent = sub;
  loadingOverlay.classList.add('active');
}
function hideLoading() {
  loadingOverlay.classList.remove('active');
}
function updateLoadingText(text, sub) {
  loadingText.textContent = text;
  if (sub !== undefined) loadingSub.textContent = sub;
}

// ─── Translation ──────────────────────────────────────────────────────────────
$('btn-translate-all').addEventListener('click', translateAll);

async function translateAll() {
  if (!state.apiKey) {
    openSettings();
    showToast('กรุณาตั้งค่า API Key ก่อน', 'error');
    return;
  }
  if (state.isTranslating) return;

  const pending = state.queue.filter(i => i.status === 'pending' || i.status === 'error');
  if (!pending.length) {
    showToast('ไม่มีไฟล์ที่รอแปล', 'info');
    return;
  }

  state.isTranslating = true;
  const btn = $('btn-translate-all');
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-icon-left">⏳</span> กำลังแปล...';
  state.results = [];

  for (let i = 0; i < pending.length; i++) {
    const item = pending[i];
    updateLoadingText(
      `กำลังแปล ${item.name}`,
      `${i + 1} / ${pending.length} — OCR → แปล → Inpaint → Typeset`
    );
    await translateItem(item);
  }

  hideLoading();
  state.isTranslating = false;
  btn.disabled = false;
  btn.innerHTML = '<span class="btn-icon-left">⚡</span> แปลทั้งหมด';

  const successful = state.results.filter(r => r.success);
  if (successful.length) {
    state.currentResultIdx = 0;
    showResult(0);
    resultSection.classList.remove('hidden');
    setTimeout(() => {
      resultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);

    if (successful.length > 1) {
      $('btn-download-all').classList.remove('hidden');
    }
    showToast(`แปลเสร็จแล้ว ${successful.length}/${pending.length} รูป ✓`, 'success');
  } else {
    showToast('ไม่สามารถแปลได้ กรุณาตรวจสอบ API Key', 'error');
  }
}

async function translateItem(item) {
  item.status = 'loading';
  setItemStatus(item.id, 'loading', 'กำลังแปล...');
  showLoading(`กำลังแปล: ${item.name}`, 'กรุณารอสักครู่...');

  const formData = new FormData();
  formData.append('file', item.file);
  formData.append('api_key', state.apiKey);
  formData.append('model', state.model);
  formData.append('confidence', state.confidence.toString());

  try {
    const res = await fetch(`${API_BASE}/api/translate`, {
      method: 'POST',
      body: formData,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Unknown error' }));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }

    const data = await res.json();

    if (data.warning && !data.translation_success) {
      // Translation itself failed (returned originals) — mark as error
      item.status = 'error';
      item.result = data;
      setItemStatus(item.id, 'error', '⚠️ แปลไม่สำเร็จ');
      showToast(`⚠️ ${item.name}: ${data.warning}`, 'error');
      state.results.push({
        success: false,
        filename: item.name,
        originalUrl: item.thumbUrl,
        imageB64: data.image_base64,
        translations: data.translations,
        warning: data.warning
      });
    } else {
      // Success (even if warning about no text found)
      item.status = 'done';
      item.result = data;
      setItemStatus(item.id, 'done', `✓ ${data.regions_count} บอลลูน`);
      state.results.push({
        success: true,
        filename: item.name,
        originalUrl: item.thumbUrl,
        imageB64: data.image_base64,
        translations: data.translations,
        warning: data.warning
      });
    }

  } catch (err) {
    item.status = 'error';
    item.result = null;
    setItemStatus(item.id, 'error', 'ผิดพลาด');
    state.results.push({ success: false, filename: item.name, error: err.message });
    showToast(`❌ ${item.name}: ${err.message}`, 'error');
    console.error('Translation error:', err);
  }
}

// ─── Result Display ───────────────────────────────────────────────────────────
function showResult(idx) {
  const successful = state.results.filter(r => r.success);
  if (!successful.length) return;

  idx = Math.max(0, Math.min(idx, successful.length - 1));
  state.currentResultIdx = idx;
  const result = successful[idx];

  // Update counter
  resultCounter.textContent = `${idx + 1} / ${successful.length}`;

  // Set images — wait for after image to load before setting position
  imgAfter.onload = () => {
    // Force before to match same natural size
    imgBefore.style.width = imgAfter.offsetWidth + 'px';
    imgBefore.style.height = imgAfter.offsetHeight + 'px';
    resetDivider();
  };

  const afterSrc = `data:image/png;base64,${result.imageB64}`;
  const beforeSrc = result.originalUrl;

  imgAfter.src = afterSrc;
  imgBefore.src = beforeSrc;

  // Update translation log
  logEntries.innerHTML = '';
  if (result.translations && result.translations.length) {
    result.translations.forEach(t => {
      const entry = document.createElement('div');
      entry.className = 'log-entry';
      entry.innerHTML = `
        <span class="log-original">${escapeHtml(t.original)}</span>
        <span class="log-arrow">→</span>
        <span class="log-thai">${escapeHtml(t.thai)}</span>
      `;
      logEntries.appendChild(entry);
    });
    $('translation-log').classList.remove('hidden');
  } else {
    $('translation-log').classList.add('hidden');
  }

  // Warning banner
  if (result.warning) {
    showToast(result.warning, 'info');
  }

  // Download button
  $('btn-download').onclick = () => downloadResult(result);
}

$('btn-prev-result').addEventListener('click', () => {
  if (state.currentResultIdx > 0) showResult(state.currentResultIdx - 1);
});
$('btn-next-result').addEventListener('click', () => {
  const successful = state.results.filter(r => r.success);
  if (state.currentResultIdx < successful.length - 1) showResult(state.currentResultIdx + 1);
});

// ─── Before/After Comparison Slider ──────────────────────────────────────────
let isDraggingSlider = false;

function resetDivider() {
  setSliderPosition(0.5);
}

function setSliderPosition(fraction) {
  const pct = Math.max(0, Math.min(1, fraction)) * 100;
  comparisonClip.style.width = `${pct}%`;
  comparisonDivider.style.left = `${pct}%`;
}

function getSliderFraction(e, container) {
  const rect = container.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  return (clientX - rect.left) / rect.width;
}

const compContainer = $('comparison-container');

compContainer.addEventListener('mousedown', (e) => {
  isDraggingSlider = true;
  e.preventDefault();
  setSliderPosition(getSliderFraction(e, compContainer));
});
window.addEventListener('mousemove', (e) => {
  if (isDraggingSlider) {
    e.preventDefault();
    setSliderPosition(getSliderFraction(e, compContainer));
  }
});
window.addEventListener('mouseup', () => { isDraggingSlider = false; });

compContainer.addEventListener('touchstart', (e) => {
  isDraggingSlider = true;
  setSliderPosition(getSliderFraction(e, compContainer));
}, { passive: true });
window.addEventListener('touchmove', (e) => {
  if (isDraggingSlider) setSliderPosition(getSliderFraction(e, compContainer));
}, { passive: true });
window.addEventListener('touchend', () => { isDraggingSlider = false; });

// ─── Download ─────────────────────────────────────────────────────────────────
function downloadResult(result) {
  const link = document.createElement('a');
  link.href = `data:image/png;base64,${result.imageB64}`;
  const baseName = result.filename.replace(/\.[^.]+$/, '');
  link.download = `translated_${baseName}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

$('btn-download-all').addEventListener('click', async () => {
  const successful = state.results.filter(r => r.success);
  if (!successful.length) return;

  for (const result of successful) {
    downloadResult(result);
    await new Promise(r => setTimeout(r, 300));
  }
  showToast('ดาวน์โหลดทั้งหมดแล้ว ✓', 'success');
});

// ─── Toast Notifications ──────────────────────────────────────────────────────
let toastTimer = null;

function showToast(message, type = 'info') {
  if (toastTimer) clearTimeout(toastTimer);
  toast.textContent = message;
  toast.className = `toast ${type} show`;
  toastTimer = setTimeout(() => {
    toast.className = 'toast';
  }, 4000);
}

// ─── Utilities ────────────────────────────────────────────────────────────────
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── Keyboard shortcuts ───────────────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  // Escape closes settings
  if (e.key === 'Escape') {
    closeSettings();
  }
  // Arrow keys navigate results (when not in input)
  if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA') {
    if (e.key === 'ArrowLeft')  $('btn-prev-result').click();
    if (e.key === 'ArrowRight') $('btn-next-result').click();
  }
});

// ─── Init ─────────────────────────────────────────────────────────────────────
loadSettings();
resetDivider();
console.log('%c🎌 Manga Translator Ready', 'color:#7c3aed;font-size:14px;font-weight:bold;');
