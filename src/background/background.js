/**
 * MV3 Background Service Worker for Thai Manga Translator.
 * Handles Side Panel opening, active chapter tab resolution,
 * on-demand panel extraction, and CORS-free image fetching fallback.
 */

import { extractPanelsFromDocument } from '../content/extractor.js';
import {
  applyInPageOverlayFrame,
  applyInPageReaderFilter,
  applyKakaoTheaterMode,
  controlInPageAutoScroll,
  findInPagePanelIndexBySrc,
  getInPageVisiblePanels,
  markInPagePanelLoading,
  startInPageViewportObserver,
  stopInPageViewportObserver,
  toggleInPageOverlayState,
} from '../content/inPageReader.js';

let lastActiveHttpTabId = null;
const CONTEXT_MENU_RETRANSLATE_ID = 'tmt-retranslate-image';
const CONTEXT_MENU_PRESETS = Object.freeze({
  'tmt-retranslate-fallback': 'fallback_model',
  'tmt-retranslate-natural': 'natural_thai',
  'tmt-retranslate-terms': 'keep_english_terms',
  'tmt-retranslate-boxes': 'accurate_boxes',
});

function isHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

function enableSidePanelOnActionClick() {
  try {
    if (chrome.sidePanel?.setPanelBehavior) {
      chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
    }
  } catch {
    // Ignore environments where sidePanel API is unavailable
  }
}

function ensureContextMenus() {
  try {
    if (!chrome.contextMenus?.create) return;
    chrome.contextMenus.removeAll(() => {
      const ignoreLastErr = () => {
        void chrome.runtime?.lastError;
      };
      try {
        chrome.contextMenus.create(
          {
            id: CONTEXT_MENU_RETRANSLATE_ID,
            title: 'แปลรูปนี้ใหม่ (Thai Manga Translator)',
            contexts: ['image'],
            documentUrlPatterns: ['http://*/*', 'https://*/*'],
          },
          ignoreLastErr,
        );
        chrome.contextMenus.create(
          {
            id: 'tmt-retranslate-quick-parent',
            title: 'แปลรูปนี้ใหม่แบบคำสั่งด่วน',
            contexts: ['image'],
            documentUrlPatterns: ['http://*/*', 'https://*/*'],
          },
          ignoreLastErr,
        );
        const childItems = [
          ['tmt-retranslate-fallback', 'ลองโมเดลสำรอง'],
          ['tmt-retranslate-natural', 'ปรับสำนวนธรรมชาติขึ้น'],
          ['tmt-retranslate-terms', 'คงทับศัพท์อังกฤษ/ชื่อเฉพาะ'],
          ['tmt-retranslate-boxes', 'เน้นจับกรอบข้อความละเอียด'],
        ];
        for (const [id, title] of childItems) {
          chrome.contextMenus.create(
            {
              id,
              parentId: 'tmt-retranslate-quick-parent',
              title,
              contexts: ['image'],
              documentUrlPatterns: ['http://*/*', 'https://*/*'],
            },
            ignoreLastErr,
          );
        }
      } catch {
        // Ignore duplicate or unsupported context menu creation
      }
    });
  } catch {
    // Ignore environments where contextMenus API is unavailable
  }
}

enableSidePanelOnActionClick();
ensureContextMenus();

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanelOnActionClick();
  ensureContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  enableSidePanelOnActionClick();
  ensureContextMenus();
});

async function dispatchContextRetranslate(
  tabId,
  srcUrl = '',
  explicitPanelIndex = null,
  preset = '',
) {
  let panelIndex = Number.isInteger(explicitPanelIndex) ? explicitPanelIndex : null;
  if (panelIndex === null && Number.isInteger(tabId) && srcUrl) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        args: [srcUrl],
        func: findInPagePanelIndexBySrc,
      });
      const found = results?.[0]?.result;
      if (Number.isInteger(found)) {
        panelIndex = found;
      }
    } catch {
      // Ignore executeScript lookup errors
    }
  }
  await chrome.runtime
    .sendMessage({
      type: 'RETRANSLATE_PANEL_REQUEST',
      tabId,
      panelIndex,
      srcUrl,
      preset: typeof preset === 'string' ? preset : '',
    })
    .catch(() => {});
  return { ok: true, tabId, panelIndex, srcUrl, preset: typeof preset === 'string' ? preset : '' };
}

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab?.id) return;
    if (info?.menuItemId === CONTEXT_MENU_RETRANSLATE_ID) {
      dispatchContextRetranslate(tab.id, info.srcUrl || '', null, '').catch(() => {});
      return;
    }
    const preset = CONTEXT_MENU_PRESETS[info?.menuItemId];
    if (preset) {
      dispatchContextRetranslate(tab.id, info.srcUrl || '', null, preset).catch(() => {});
    }
  });
}

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (isHttpUrl(tab?.url)) {
      lastActiveHttpTabId = tab.id;
    }
  } catch {
    // Ignore inaccessible or closed tab
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const candidateUrl = changeInfo?.url || tab?.url;
  if (isHttpUrl(candidateUrl) && (tab?.active || tabId === lastActiveHttpTabId)) {
    lastActiveHttpTabId = tabId;
  }
  if (changeInfo?.url) {
    chrome.runtime
      .sendMessage({
        type: 'CHAPTER_TAB_CHANGED',
        reason: 'navigated',
        tabId,
        url: changeInfo.url,
      })
      .catch(() => {});
  }
  if (changeInfo?.status === 'complete' && isHttpUrl(tab?.url)) {
    chrome.runtime
      .sendMessage({
        type: 'CHAPTER_TAB_LOADED',
        tabId,
        url: tab.url,
        title: tab.title || '',
      })
      .catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === lastActiveHttpTabId) {
    lastActiveHttpTabId = null;
  }
  chrome.runtime
    .sendMessage({
      type: 'CHAPTER_TAB_CHANGED',
      reason: 'closed',
      tabId,
      url: '',
    })
    .catch(() => {});
});

async function getTabSafe(tabId) {
  if (!Number.isInteger(tabId)) return null;
  try {
    const tab = await chrome.tabs.get(tabId);
    return isHttpUrl(tab?.url) ? tab : null;
  } catch {
    return null;
  }
}

async function resolveTargetTab(explicitTabId) {
  // 1. Explicit tabId if provided
  const explicit = await getTabSafe(explicitTabId);
  if (explicit) return explicit;

  // 2. Active tab in last focused window
  try {
    const lastFocused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const match = lastFocused.find((t) => isHttpUrl(t?.url));
    if (match) return match;
  } catch {
    // Continue fallback chain
  }

  // 3. Active tab in current window
  try {
    const currentWin = await chrome.tabs.query({ active: true, currentWindow: true });
    const match = currentWin.find((t) => isHttpUrl(t?.url));
    if (match) return match;
  } catch {
    // Continue fallback chain
  }

  // 4. Last tracked active HTTP(S) tab
  const tracked = await getTabSafe(lastActiveHttpTabId);
  if (tracked) return tracked;

  // 5. Most recently accessed HTTP(S) tab across all tabs (handles Playwright standalone Side Panel tab)
  try {
    const allTabs = await chrome.tabs.query({});
    const httpTabs = allTabs.filter((t) => isHttpUrl(t?.url));
    httpTabs.sort((a, b) => {
      const accDiff = (b.lastAccessed || 0) - (a.lastAccessed || 0);
      if (accDiff !== 0) return accDiff;
      return (b.id || 0) - (a.id || 0);
    });
    return httpTabs[0] || null;
  } catch {
    return null;
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function handleGetActiveChapterTab(msg) {
  const tab = await resolveTargetTab(msg?.tabId);
  if (!tab) {
    return { ok: false, reason: 'NO_CHAPTER_TAB' };
  }
  return {
    ok: true,
    tabId: tab.id,
    url: tab.url,
    title: tab.title || '',
  };
}

async function handleExtractPanels(msg) {
  const tab = await resolveTargetTab(msg?.tabId);
  if (!tab) {
    return { ok: false, error: 'ไม่พบแท็บหน้าเว็บมังงะที่เปิดอยู่' };
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractPanelsFromDocument,
      args: [null, { dedupe: false }],
    });
    const panels = Array.isArray(results?.[0]?.result) ? results[0].result : [];
    return {
      ok: true,
      tabId: tab.id,
      chapterUrl: tab.url,
      title: tab.title || '',
      panels,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'ไม่สามารถดึงรูปภาพจากหน้าเว็บได้',
    };
  }
}

const IMAGE_ACCEPT_HEADER = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';

let nextDnrRuleId = 10000;

function allocateDnrRuleId() {
  const id = nextDnrRuleId;
  nextDnrRuleId = nextDnrRuleId >= 89999 ? 10000 : nextDnrRuleId + 1;
  return id;
}

function formatHttpError(status, url) {
  let hostname = '';
  try {
    hostname = new URL(url).hostname;
  } catch {
    hostname = '';
  }
  return hostname ? `HTTP ${status} (${hostname})` : `HTTP ${status}`;
}

function isIpOrLocalhostHost(host) {
  return host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':');
}

function computeSecFetchSite(targetUrl, pageUrl) {
  if (!isHttpUrl(targetUrl) || !isHttpUrl(pageUrl)) {
    return 'cross-site';
  }
  try {
    const target = new URL(targetUrl);
    const page = new URL(pageUrl);
    if (target.origin === page.origin) {
      return 'same-origin';
    }
    if (target.protocol !== page.protocol) {
      return 'cross-site';
    }
    const a = target.hostname.toLowerCase();
    const b = page.hostname.toLowerCase();
    if (a === b) {
      return 'same-site';
    }
    if (isIpOrLocalhostHost(a) || isIpOrLocalhostHost(b)) {
      return 'cross-site';
    }
    if (a.endsWith(`.${b}`) || b.endsWith(`.${a}`)) {
      return 'same-site';
    }
    const partsA = a.split('.');
    const partsB = b.split('.');
    if (
      partsA.length >= 2 &&
      partsB.length >= 2 &&
      partsA.slice(-2).join('.') === partsB.slice(-2).join('.')
    ) {
      return 'same-site';
    }
    return 'cross-site';
  } catch {
    return 'cross-site';
  }
}

function buildUrlCondition(url, extra = {}) {
  const parsed = new URL(url);
  if (!isIpOrLocalhostHost(parsed.hostname)) {
    return {
      ...extra,
      requestDomains: [parsed.hostname],
    };
  }
  const candidateFilter = `${parsed.origin}${parsed.pathname}`;
  return {
    ...extra,
    ...(!/[*^|]/.test(candidateFilter)
      ? { urlFilter: candidateFilter }
      : { requestDomains: [parsed.hostname] }),
  };
}

async function fetchWithRefererRule(
  url,
  { refererMode = 'set', refererValue = '', secFetchSite = 'cross-site' } = {},
) {
  let ruleId = null;
  const requestHeaders = [
    { header: 'origin', operation: 'remove' },
    { header: 'sec-fetch-dest', operation: 'set', value: 'image' },
    { header: 'sec-fetch-mode', operation: 'set', value: 'no-cors' },
    { header: 'sec-fetch-site', operation: 'set', value: secFetchSite },
  ];
  if (refererMode === 'remove') {
    requestHeaders.push({ header: 'referer', operation: 'remove' });
  } else if (refererMode === 'set' && isHttpUrl(refererValue)) {
    requestHeaders.push({ header: 'referer', operation: 'set', value: refererValue });
  }

  const canUseDnr =
    Boolean(chrome.declarativeNetRequest?.updateSessionRules) && requestHeaders.length > 0;

  try {
    if (canUseDnr) {
      const condition = buildUrlCondition(url, {
        tabIds: [-1],
        resourceTypes: ['xmlhttprequest', 'other'],
      });

      ruleId = allocateDnrRuleId();
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [
          {
            id: ruleId,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              requestHeaders,
            },
            condition,
          },
        ],
      });
    }

    const res = await fetch(url, {
      cache: 'no-store',
      credentials: 'include',
      headers: { Accept: IMAGE_ACCEPT_HEADER },
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: formatHttpError(res.status, url),
        finalUrl: res.url || url,
      };
    }
    const contentType = res.headers.get('content-type') || 'image/png';
    const buffer = await res.arrayBuffer();
    return {
      ok: true,
      base64: arrayBufferToBase64(buffer),
      mimeType: contentType.split(';')[0].trim() || 'image/png',
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.message || 'Failed to fetch image',
    };
  } finally {
    if (ruleId !== null) {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
    }
  }
}

async function fetchImageInTab(tabId, imageUrl, pageUrl = '') {
  let pageOrigin = '*';
  if (isHttpUrl(pageUrl)) {
    try {
      pageOrigin = new URL(pageUrl).origin;
    } catch {
      pageOrigin = '*';
    }
  }

  let ruleId = null;
  const canUseDnr =
    Boolean(chrome.declarativeNetRequest?.updateSessionRules) && isHttpUrl(imageUrl);
  const secFetchSite = computeSecFetchSite(imageUrl, pageUrl);

  try {
    if (canUseDnr) {
      const responseHeaders = [
        { header: 'access-control-allow-origin', operation: 'set', value: pageOrigin },
      ];
      if (pageOrigin !== '*') {
        responseHeaders.push({
          header: 'access-control-allow-credentials',
          operation: 'set',
          value: 'true',
        });
      }

      ruleId = allocateDnrRuleId();
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [
          {
            id: ruleId,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              requestHeaders: [
                { header: 'origin', operation: 'remove' },
                { header: 'sec-fetch-dest', operation: 'set', value: 'image' },
                { header: 'sec-fetch-mode', operation: 'set', value: 'no-cors' },
                { header: 'sec-fetch-site', operation: 'set', value: secFetchSite },
              ],
              responseHeaders,
            },
            condition: buildUrlCondition(imageUrl, {
              tabIds: [tabId],
              resourceTypes: ['xmlhttprequest', 'image', 'other'],
            }),
          },
        ],
      });
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      args: [imageUrl, IMAGE_ACCEPT_HEADER, pageOrigin],
      func: async (targetUrl, imageAccept, resolvedPageOrigin) => {
        function bytesToBase64(buffer) {
          const bytes = new Uint8Array(buffer);
          const chunkSize = 0x8000;
          let binary = '';
          for (let i = 0; i < bytes.length; i += chunkSize) {
            const chunk = bytes.subarray(i, i + chunkSize);
            binary += String.fromCharCode(...chunk);
          }
          return btoa(binary);
        }

        function drawImgToBase64(imgEl) {
          const canvas = document.createElement('canvas');
          canvas.width = imgEl.naturalWidth;
          canvas.height = imgEl.naturalHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          ctx.drawImage(imgEl, 0, 0);
          const dataUrl = canvas.toDataURL('image/png');
          const commaIdx = dataUrl.indexOf(',');
          if (commaIdx > 0) {
            return {
              ok: true,
              base64: dataUrl.slice(commaIdx + 1),
              mimeType: 'image/png',
            };
          }
          return null;
        }

        let matchedImg = null;
        let imgReferrerPolicy = '';
        const imgs = document.querySelectorAll('img');
        for (let i = 0; i < imgs.length; i += 1) {
          const img = imgs[i];
          if (img.currentSrc === targetUrl || img.src === targetUrl) {
            matchedImg = img;
            imgReferrerPolicy = img.referrerPolicy || '';
            break;
          }
        }

        if (matchedImg && matchedImg.complete && matchedImg.naturalWidth > 0 && matchedImg.naturalHeight > 0) {
          try {
            const direct = drawImgToBase64(matchedImg);
            if (direct) return direct;
          } catch {
            // Tainted canvas; continue with fetch / CORS image probe
          }
        }

        let lastStatus = 0;
        let lastError = 'Failed to fetch image in tab';

        async function tryInTabFetch(referrerPolicy) {
          const init = {
            credentials: 'include',
            cache: 'force-cache',
            headers: { Accept: imageAccept },
            ...(referrerPolicy ? { referrerPolicy } : {}),
          };
          const res = await fetch(targetUrl, init);
          if (res.ok) {
            const contentType = res.headers.get('content-type') || 'image/png';
            const buffer = await res.arrayBuffer();
            return {
              ok: true,
              base64: bytesToBase64(buffer),
              mimeType: contentType.split(';')[0].trim() || 'image/png',
            };
          }
          return { ok: false, status: res.status, error: `HTTP ${res.status}` };
        }

        try {
          let fetchRes = await tryInTabFetch(imgReferrerPolicy);
          if (fetchRes.ok) return fetchRes;
          lastStatus = fetchRes.status;
          lastError = fetchRes.error;

          if (fetchRes.status === 403 && imgReferrerPolicy !== 'no-referrer') {
            fetchRes = await tryInTabFetch('no-referrer');
            if (fetchRes.ok) return fetchRes;
            lastStatus = fetchRes.status;
            lastError = fetchRes.error;
          }
        } catch (err) {
          lastError = err?.message || lastError;
        }

        function loadViaImageElement(referrerPolicy) {
          return new Promise((resolve) => {
            const probe = new Image();
            probe.crossOrigin = resolvedPageOrigin !== '*' ? 'use-credentials' : 'anonymous';
            if (referrerPolicy) {
              probe.referrerPolicy = referrerPolicy;
            }
            const timerId = setTimeout(() => {
              probe.onload = null;
              probe.onerror = null;
              resolve({ ok: false, status: 0, error: 'Image probe timed out' });
            }, 15000);

            probe.onload = () => {
              clearTimeout(timerId);
              if (probe.naturalWidth <= 0 || probe.naturalHeight <= 0) {
                resolve({ ok: false, status: 0, error: 'Image probe loaded empty dimensions' });
                return;
              }
              try {
                const encoded = drawImgToBase64(probe);
                if (encoded) {
                  resolve(encoded);
                  return;
                }
              } catch (err) {
                resolve({ ok: false, status: 0, error: err?.message || 'Canvas export failed' });
                return;
              }
              resolve({ ok: false, status: 0, error: 'Canvas export returned empty' });
            };

            probe.onerror = () => {
              clearTimeout(timerId);
              resolve({ ok: false, status: 0, error: 'Image probe failed to load' });
            };

            probe.src = targetUrl;
          });
        }

        const probe1 = await loadViaImageElement(imgReferrerPolicy);
        if (probe1.ok) return probe1;

        if (imgReferrerPolicy !== 'no-referrer') {
          const probe2 = await loadViaImageElement('no-referrer');
          if (probe2.ok) return probe2;
        }

        return { ok: false, status: lastStatus, error: lastError };
      },
    });
    return results?.[0]?.result || { ok: false, status: 0, error: 'Failed to fetch image in tab' };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.message || 'Failed to execute tab image fetch',
    };
  } finally {
    if (ruleId !== null) {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
    }
  }
}

async function handleFetchImage(msg) {
  const url = msg?.url;
  const targetTab = await resolveTargetTab(msg?.tabId);
  const refererUrl = isHttpUrl(targetTab?.url)
    ? targetTab.url
    : isHttpUrl(msg?.referer)
      ? msg.referer
      : '';

  if (typeof url === 'string' && /^blob:/i.test(url)) {
    if (targetTab?.id) {
      return fetchImageInTab(targetTab.id, url, refererUrl);
    }
    return { ok: false, status: 0, error: 'No active tab for blob image URL' };
  }

  if (!isHttpUrl(url)) {
    return { ok: false, status: 0, error: 'Invalid image URL' };
  }

  const secFetchSite = computeSecFetchSite(url, refererUrl);

  // Attempt 1: Full chapter URL as Referer + native <img> Fetch Metadata
  let lastResult = await fetchWithRefererRule(url, {
    refererMode: 'set',
    refererValue: refererUrl,
    secFetchSite,
  });
  if (lastResult.ok) {
    return lastResult;
  }

  let chapterOriginRoot = '';
  if (isHttpUrl(refererUrl)) {
    try {
      const parsedReferer = new URL(refererUrl);
      chapterOriginRoot = `${parsedReferer.origin}/`;
      if (
        lastResult.status === 403 &&
        (parsedReferer.pathname !== '/' || parsedReferer.search || parsedReferer.hash)
      ) {
        // Attempt 2: Chapter origin root as Referer
        const retryRoot = await fetchWithRefererRule(url, {
          refererMode: 'set',
          refererValue: chapterOriginRoot,
          secFetchSite,
        });
        if (retryRoot.ok) {
          return retryRoot;
        }
        lastResult = retryRoot;
      }
    } catch {
      // Ignore invalid referer URL parsing
    }
  }

  if (
    lastResult.status === 403 &&
    lastResult.finalUrl &&
    isHttpUrl(lastResult.finalUrl) &&
    lastResult.finalUrl !== url
  ) {
    const retryRedirectTarget = await fetchWithRefererRule(lastResult.finalUrl, {
      refererMode: 'set',
      refererValue: refererUrl,
      secFetchSite: computeSecFetchSite(lastResult.finalUrl, refererUrl),
    });
    if (retryRedirectTarget.ok) {
      return retryRedirectTarget;
    }
    lastResult = retryRedirectTarget;
  }

  if (lastResult.status === 403) {
    // Attempt 3: Remove both Referer and Origin (no-referrer aggregator hotlinking)
    const retryNoReferer = await fetchWithRefererRule(url, {
      refererMode: 'remove',
      secFetchSite,
    });
    if (retryNoReferer.ok) {
      return retryNoReferer;
    }
    lastResult = retryNoReferer;
  }

  if (lastResult.status === 403) {
    // Attempt 4: Image's own origin as Referer
    try {
      const imageOriginRoot = `${new URL(url).origin}/`;
      if (imageOriginRoot !== chapterOriginRoot) {
        const retryImageOrigin = await fetchWithRefererRule(url, {
          refererMode: 'set',
          refererValue: imageOriginRoot,
          secFetchSite: 'same-origin',
        });
        if (retryImageOrigin.ok) {
          return retryImageOrigin;
        }
        lastResult = retryImageOrigin;
      }
    } catch {
      // Ignore invalid image URL parsing
    }
  }

  if (targetTab?.id) {
    // Attempt 5: In-tab fetch + DNR CORS injection + Sec-Fetch-Dest: image probe
    const tabResult = await fetchImageInTab(targetTab.id, url, refererUrl);
    if (tabResult?.ok) {
      return tabResult;
    }
    if (tabResult && tabResult.status > 0) {
      lastResult = {
        ...tabResult,
        error: formatHttpError(tabResult.status, url),
      };
    }
  }

  return lastResult;
}

async function handleApplyInPageOverlay(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab || typeof msg?.dataUrl !== 'string' || !msg.dataUrl) {
    return { ok: false, error: 'Missing target tab or overlay dataUrl' };
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      args: [
        msg.panelIndex,
        msg.dataUrl,
        msg.showTranslated !== false,
        Number(msg.completed) || 0,
        Number(msg.total) || 0,
        typeof msg?.panelSrc === 'string' ? msg.panelSrc : '',
        {
          ...(typeof msg?.theaterMode === 'boolean' ? { theaterMode: msg.theaterMode } : {}),
          ...(typeof msg?.theaterWidth === 'string' ? { theaterWidth: msg.theaterWidth } : {}),
          ...(typeof msg?.hideClutter === 'boolean' ? { hideClutter: msg.hideClutter } : {}),
          ...(Number.isFinite(msg?.nightDimmer) ? { nightDimmer: msg.nightDimmer } : {}),
          ...(typeof msg?.warmPaper === 'boolean' ? { warmPaper: msg.warmPaper } : {}),
          ...(Number.isFinite(msg?.autoScrollSpeed) ? { autoScrollSpeed: msg.autoScrollSpeed } : {}),
        },
      ],
      func: applyInPageOverlayFrame,
    });
    return results?.[0]?.result || { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to apply in-page overlay' };
  }
}

async function handleToggleInPageOverlay(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab) {
    return { ok: false, error: 'Missing target tab' };
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      args: [Boolean(msg?.showOriginal)],
      func: toggleInPageOverlayState,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to toggle in-page overlay' };
  }
}

async function handleMarkPanelLoading(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab) return { ok: false, error: 'Missing target tab' };
  try {
    await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      args: [msg.panelIndex, Number(msg.completed) || 0, Number(msg.total) || 0],
      func: markInPagePanelLoading,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to mark panel loading' };
  }
}

async function handleApplyTheaterMode(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab) return { ok: false, error: 'Missing target tab' };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      args: [
        Boolean(msg?.enabled),
        typeof msg?.width === 'string' ? msg.width : '80%',
        msg?.hideClutter !== false,
      ],
      func: applyKakaoTheaterMode,
    });
    return results?.[0]?.result || { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to apply theater mode' };
  }
}

async function handleApplyReaderFilter(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab) return { ok: false, error: 'Missing target tab' };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      args: [Number(msg?.nightDimmer ?? 100), Boolean(msg?.warmPaper)],
      func: applyInPageReaderFilter,
    });
    return results?.[0]?.result || { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to apply reader filter' };
  }
}

async function handleControlAutoScroll(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab) return { ok: false, error: 'Missing target tab' };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      args: [typeof msg?.action === 'string' ? msg.action : 'toggle', Number(msg?.speed ?? 60)],
      func: controlInPageAutoScroll,
    });
    return results?.[0]?.result || { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to control auto-scroll' };
  }
}

async function handleStartViewportObserver(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab) return { ok: false, indices: [] };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      func: startInPageViewportObserver,
    });
    return {
      ok: true,
      indices: Array.isArray(results?.[0]?.result) ? results[0].result : [],
    };
  } catch (err) {
    return { ok: false, indices: [], error: err?.message || String(err) };
  }
}

async function handleGetVisiblePanels(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab) return { ok: false, indices: [] };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      func: getInPageVisiblePanels,
    });
    return {
      ok: true,
      indices: Array.isArray(results?.[0]?.result) ? results[0].result : [],
    };
  } catch (err) {
    return { ok: false, indices: [], error: err?.message || String(err) };
  }
}

async function handleStopViewportObserver(msg) {
  const targetTab = await resolveTargetTab(msg?.tabId);
  if (!targetTab) return { ok: false };
  try {
    await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      func: stopInPageViewportObserver,
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const type = msg?.type;
  if (type === 'GET_ACTIVE_CHAPTER_TAB') {
    handleGetActiveChapterTab(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'EXTRACT_PANELS') {
    handleExtractPanels(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'FETCH_IMAGE') {
    handleFetchImage(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, status: 0, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'APPLY_IN_PAGE_OVERLAY') {
    handleApplyInPageOverlay(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'TOGGLE_IN_PAGE_OVERLAY') {
    handleToggleInPageOverlay(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'MARK_PANEL_LOADING') {
    handleMarkPanelLoading(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'APPLY_THEATER_MODE') {
    handleApplyTheaterMode(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'START_VIEWPORT_OBSERVER') {
    handleStartViewportObserver(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, indices: [], error: err?.message || String(err) }));
    return true;
  }

  if (type === 'GET_VISIBLE_PANELS') {
    handleGetVisiblePanels(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, indices: [], error: err?.message || String(err) }));
    return true;
  }

  if (type === 'STOP_VIEWPORT_OBSERVER') {
    handleStopViewportObserver(msg)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (type === 'APPLY_READER_FILTER') {
    handleApplyReaderFilter(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'CONTROL_AUTO_SCROLL') {
    handleControlAutoScroll(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (type === 'TRIGGER_CONTEXT_RETRANSLATE') {
    resolveTargetTab(msg?.tabId)
      .then((tab) =>
        tab
          ? dispatchContextRetranslate(
              tab.id,
              msg?.srcUrl || '',
              msg?.panelIndex ?? null,
              msg?.preset || '',
            )
          : { ok: false, error: 'Missing target tab' },
      )
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  return false;
});
