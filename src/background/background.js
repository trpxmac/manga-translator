/**
 * MV3 Background Service Worker for Thai Manga Translator.
 * Handles Side Panel opening, active chapter tab resolution,
 * on-demand panel extraction, and CORS-free image fetching fallback.
 */

import { extractPanelsFromDocument } from '../content/extractor.js';

let lastActiveHttpTabId = null;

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

enableSidePanelOnActionClick();

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanelOnActionClick();
});

chrome.runtime.onStartup.addListener(() => {
  enableSidePanelOnActionClick();
});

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
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === lastActiveHttpTabId) {
    lastActiveHttpTabId = null;
  }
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
      ],
      func: (idx, nextDataUrl, wantTranslated, completedCount, totalCount, panelSrc) => {
        function syncSiblingOverlay(target, showTrans) {
          const parent = target.parentElement;
          if (!parent) return;
          if (getComputedStyle(parent).position === 'static') {
            parent.style.position = 'relative';
          }

          let overlay = parent.querySelector(`img.tmt-overlay-img[data-tmt-overlay-for="${idx}"]`);
          if (!overlay) {
            overlay = document.createElement('img');
            overlay.className = 'tmt-overlay-img';
            overlay.setAttribute('data-tmt-overlay-for', String(idx));
            overlay.alt = '';
            overlay.style.cssText = [
              'position:absolute',
              'pointer-events:none',
              'z-index:20',
              'object-fit:contain',
              'margin:0',
              'padding:0',
              'border:none',
            ].join(';');
            parent.appendChild(overlay);
          }

          const syncGeometry = () => {
            if (!target.isConnected || !overlay.isConnected) return;
            overlay.style.top = `${target.offsetTop}px`;
            overlay.style.left = `${target.offsetLeft}px`;
            if (target.offsetWidth > 0) {
              overlay.style.width = `${target.offsetWidth}px`;
            }
            if (target.offsetHeight > 0) {
              overlay.style.height = `${target.offsetHeight}px`;
            }
          };

          if (target.dataset.tmtTranslatedUrl) {
            overlay.src = target.dataset.tmtTranslatedUrl;
          }
          syncGeometry();
          overlay.style.display = showTrans ? 'block' : 'none';

          if (!target.dataset.tmtObserved && typeof ResizeObserver === 'function') {
            target.dataset.tmtObserved = '1';
            const ro = new ResizeObserver(() => {
              syncGeometry();
            });
            ro.observe(target);
          }
        }

        function applyStateToElement(target, showTrans) {
          if (!target) return;
          const tag = target.tagName ? target.tagName.toUpperCase() : '';
          if (tag === 'IMG') {
            if (target.dataset.tmtOrigSrc === undefined) {
              target.dataset.tmtOrigSrc = target.getAttribute('src') || '';
              target.dataset.tmtOrigSrcset = target.getAttribute('srcset') || '';
            }
            const parent = target.parentElement;
            if (parent && parent.tagName && parent.tagName.toUpperCase() === 'PICTURE') {
              const sources = parent.querySelectorAll('source');
              for (let i = 0; i < sources.length; i += 1) {
                const srcEl = sources[i];
                if (srcEl.dataset.tmtOrigSrcset === undefined) {
                  srcEl.dataset.tmtOrigSrcset = srcEl.getAttribute('srcset') || '';
                }
                if (showTrans) {
                  srcEl.removeAttribute('srcset');
                } else if (srcEl.dataset.tmtOrigSrcset) {
                  srcEl.setAttribute('srcset', srcEl.dataset.tmtOrigSrcset);
                }
              }
            }

            if (showTrans && target.dataset.tmtTranslatedUrl) {
              target.removeAttribute('srcset');
              target.src = target.dataset.tmtTranslatedUrl;
              target.dataset.tmtShowing = 'translated';
            } else {
              if (target.dataset.tmtOrigSrcset) {
                target.setAttribute('srcset', target.dataset.tmtOrigSrcset);
              } else {
                target.removeAttribute('srcset');
              }
              if (target.dataset.tmtOrigSrc) {
                target.src = target.dataset.tmtOrigSrc;
              }
              target.dataset.tmtShowing = 'original';
            }

            syncSiblingOverlay(target, showTrans);
          } else if (tag === 'CANVAS') {
            try {
              if (!target.getAttribute('data-tmt-orig-canvas-url')) {
                target.setAttribute('data-tmt-orig-canvas-url', target.toDataURL('image/png'));
              }
            } catch {
              // Ignore tainted canvas
            }
            const drawUrl = showTrans
              ? target.dataset.tmtTranslatedUrl
              : target.getAttribute('data-tmt-orig-canvas-url');
            if (drawUrl) {
              const img = new Image();
              img.onload = () => {
                const ctx = target.getContext('2d');
                if (!ctx) return;
                ctx.clearRect(0, 0, target.width, target.height);
                ctx.drawImage(img, 0, 0, target.width, target.height);
              };
              img.src = drawUrl;
              target.dataset.tmtShowing = showTrans ? 'translated' : 'original';
            }
          }
        }

        const matchedSet = new Set();
        const byIdx = document.querySelectorAll(`[data-tmt-panel-idx="${idx}"]`);
        for (let i = 0; i < byIdx.length; i += 1) {
          matchedSet.add(byIdx[i]);
        }

        if (panelSrc) {
          const allImgs = document.querySelectorAll('img:not(.tmt-overlay-img)');
          for (let i = 0; i < allImgs.length; i += 1) {
            const candidate = allImgs[i];
            if (
              candidate.src === panelSrc ||
              candidate.currentSrc === panelSrc ||
              candidate.getAttribute('data-src') === panelSrc ||
              candidate.getAttribute('data-tmt-orig-best-src') === panelSrc ||
              candidate.dataset.tmtOrigSrc === panelSrc
            ) {
              matchedSet.add(candidate);
            }
          }
        }

        const matched = Array.from(matchedSet);
        for (let i = 0; i < matched.length; i += 1) {
          const el = matched[i];
          el.dataset.tmtTranslatedUrl = nextDataUrl;
          applyStateToElement(el, wantTranslated);
        }

        let bar = document.getElementById('tmt-inpage-bar');
        if (!bar) {
          bar = document.createElement('div');
          bar.id = 'tmt-inpage-bar';
          bar.style.cssText = [
            'position:fixed',
            'bottom:16px',
            'right:16px',
            'z-index:2147483647',
            'display:flex',
            'align-items:center',
            'gap:8px',
            'padding:8px 12px',
            'border-radius:999px',
            'background:rgba(19,21,34,0.94)',
            'color:#f8fafc',
            'border:1px solid #4f46e5',
            'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
            'font-family:system-ui,-apple-system,sans-serif',
            'font-size:12px',
          ].join(';');

          const labelEl = document.createElement('span');
          labelEl.id = 'tmt-inpage-status';
          labelEl.style.fontWeight = '700';

          const toggleBtn = document.createElement('button');
          toggleBtn.id = 'tmt-inpage-toggle-btn';
          toggleBtn.type = 'button';
          toggleBtn.style.cssText = [
            'background:#4f46e5',
            'color:#ffffff',
            'border:none',
            'border-radius:999px',
            'padding:4px 10px',
            'font-size:12px',
            'font-weight:700',
            'cursor:pointer',
          ].join(';');

          toggleBtn.addEventListener('click', () => {
            const currentlyOriginal = bar.dataset.tmtMode === 'original';
            const nextShowTrans = currentlyOriginal;
            const targets = document.querySelectorAll('[data-tmt-translated-url]');
            for (let i = 0; i < targets.length; i += 1) {
              const target = targets[i];
              const tag = target.tagName ? target.tagName.toUpperCase() : '';
              if (tag === 'IMG') {
                const parent = target.parentElement;
                if (parent && parent.tagName && parent.tagName.toUpperCase() === 'PICTURE') {
                  const sources = parent.querySelectorAll('source');
                  for (let j = 0; j < sources.length; j += 1) {
                    const srcEl = sources[j];
                    if (nextShowTrans) {
                      srcEl.removeAttribute('srcset');
                    } else if (srcEl.dataset.tmtOrigSrcset) {
                      srcEl.setAttribute('srcset', srcEl.dataset.tmtOrigSrcset);
                    }
                  }
                }
                if (nextShowTrans && target.dataset.tmtTranslatedUrl) {
                  target.removeAttribute('srcset');
                  target.src = target.dataset.tmtTranslatedUrl;
                  target.dataset.tmtShowing = 'translated';
                } else {
                  if (target.dataset.tmtOrigSrcset) {
                    target.setAttribute('srcset', target.dataset.tmtOrigSrcset);
                  } else {
                    target.removeAttribute('srcset');
                  }
                  if (target.dataset.tmtOrigSrc) {
                    target.src = target.dataset.tmtOrigSrc;
                  }
                  target.dataset.tmtShowing = 'original';
                }
              } else if (tag === 'CANVAS') {
                const drawUrl = nextShowTrans
                  ? target.dataset.tmtTranslatedUrl
                  : target.getAttribute('data-tmt-orig-canvas-url');
                if (drawUrl) {
                  const img = new Image();
                  img.onload = () => {
                    const ctx = target.getContext('2d');
                    if (!ctx) return;
                    ctx.clearRect(0, 0, target.width, target.height);
                    ctx.drawImage(img, 0, 0, target.width, target.height);
                  };
                  img.src = drawUrl;
                  target.dataset.tmtShowing = nextShowTrans ? 'translated' : 'original';
                }
              }
            }
            const overlays = document.querySelectorAll('img.tmt-overlay-img');
            for (let i = 0; i < overlays.length; i += 1) {
              overlays[i].style.display = nextShowTrans ? 'block' : 'none';
            }
            bar.dataset.tmtMode = nextShowTrans ? 'translated' : 'original';
            toggleBtn.textContent = nextShowTrans ? 'ดูต้นฉบับ' : 'ดูฉบับแปล';
          });

          const closeBtn = document.createElement('button');
          closeBtn.id = 'tmt-inpage-close-btn';
          closeBtn.type = 'button';
          closeBtn.textContent = '×';
          closeBtn.setAttribute('aria-label', 'ปิดแถบ');
          closeBtn.style.cssText = [
            'background:transparent',
            'color:#94a3b8',
            'border:none',
            'font-size:16px',
            'line-height:1',
            'padding:0 4px',
            'cursor:pointer',
          ].join(';');
          closeBtn.addEventListener('click', () => {
            bar.style.display = 'none';
          });

          bar.append(labelEl, toggleBtn, closeBtn);
          document.body.appendChild(bar);
        }

        bar.style.display = 'flex';
        bar.dataset.tmtMode = wantTranslated ? 'translated' : 'original';
        const statusEl = document.getElementById('tmt-inpage-status');
        if (statusEl) {
          if (totalCount > 0 && completedCount >= totalCount) {
            statusEl.textContent = `แปลครบ ${totalCount} รูป`;
          } else if (totalCount > 0) {
            statusEl.textContent = `แปลแล้ว ${completedCount} / ${totalCount} รูป`;
          } else {
            statusEl.textContent = 'Thai Manga Translator';
          }
        }
        const toggleBtn = document.getElementById('tmt-inpage-toggle-btn');
        if (toggleBtn) {
          toggleBtn.textContent = wantTranslated ? 'ดูต้นฉบับ' : 'ดูฉบับแปล';
        }

        return { ok: matched.length > 0 };
      },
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
      func: (wantOriginal) => {
        const showTrans = !wantOriginal;
        const targets = document.querySelectorAll('[data-tmt-translated-url]');
        for (let i = 0; i < targets.length; i += 1) {
          const target = targets[i];
          const tag = target.tagName ? target.tagName.toUpperCase() : '';
          if (tag === 'IMG') {
            const parent = target.parentElement;
            if (parent && parent.tagName && parent.tagName.toUpperCase() === 'PICTURE') {
              const sources = parent.querySelectorAll('source');
              for (let j = 0; j < sources.length; j += 1) {
                const srcEl = sources[j];
                if (showTrans) {
                  srcEl.removeAttribute('srcset');
                } else if (srcEl.dataset.tmtOrigSrcset) {
                  srcEl.setAttribute('srcset', srcEl.dataset.tmtOrigSrcset);
                }
              }
            }

            if (showTrans && target.dataset.tmtTranslatedUrl) {
              target.removeAttribute('srcset');
              target.src = target.dataset.tmtTranslatedUrl;
              target.dataset.tmtShowing = 'translated';
            } else {
              if (target.dataset.tmtOrigSrcset) {
                target.setAttribute('srcset', target.dataset.tmtOrigSrcset);
              } else {
                target.removeAttribute('srcset');
              }
              if (target.dataset.tmtOrigSrc) {
                target.src = target.dataset.tmtOrigSrc;
              }
              target.dataset.tmtShowing = 'original';
            }
          } else if (tag === 'CANVAS') {
            const drawUrl = showTrans
              ? target.dataset.tmtTranslatedUrl
              : target.getAttribute('data-tmt-orig-canvas-url');
            if (drawUrl) {
              const img = new Image();
              img.onload = () => {
                const ctx = target.getContext('2d');
                if (!ctx) return;
                ctx.clearRect(0, 0, target.width, target.height);
                ctx.drawImage(img, 0, 0, target.width, target.height);
              };
              img.src = drawUrl;
              target.dataset.tmtShowing = showTrans ? 'translated' : 'original';
            }
          }
        }

        const overlays = document.querySelectorAll('img.tmt-overlay-img');
        for (let i = 0; i < overlays.length; i += 1) {
          overlays[i].style.display = showTrans ? 'block' : 'none';
        }

        const bar = document.getElementById('tmt-inpage-bar');
        if (bar) {
          bar.dataset.tmtMode = showTrans ? 'translated' : 'original';
          const toggleBtn = document.getElementById('tmt-inpage-toggle-btn');
          if (toggleBtn) {
            toggleBtn.textContent = showTrans ? 'ดูต้นฉบับ' : 'ดูฉบับแปล';
          }
        }
      },
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to toggle in-page overlay' };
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

  return false;
});
