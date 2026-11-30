/**
 * Self-contained In-Page Kakao Reader, Overlay, Theater Mode, Hold-to-Peek,
 * and Viewport Observer functions for `chrome.scripting.executeScript({ func })`.
 *
 * IMPORTANT: Every exported function below MUST remain 100% self-contained with
 * zero references to module-scope helpers or variables because Chrome serializes
 * only the function body into the target web page.
 */

export function applyInPageOverlayFrame(
  idx,
  nextDataUrl,
  wantTranslated,
  completedCount,
  totalCount,
  panelSrc,
  options = {},
) {
  function ensureKakaoStyles() {
    let styleEl = document.getElementById('tmt-kakao-styles');
    if (styleEl && styleEl.dataset.tmtFull === '1') return styleEl;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'tmt-kakao-styles';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.dataset.tmtFull = '1';
    styleEl.textContent = `
      @keyframes tmtShimmerPulse {
        0% { opacity: 0.72; filter: brightness(0.88); }
        50% { opacity: 1; filter: brightness(1.06); }
        100% { opacity: 0.72; filter: brightness(0.88); }
      }
      @keyframes tmtFadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      .tmt-loading-shimmer {
        animation: tmtShimmerPulse 1.15s ease-in-out infinite !important;
      }
      .tmt-fade-in {
        animation: tmtFadeIn 250ms ease forwards;
      }
      #tmt-top-progress {
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 2px;
        z-index: 2147483647;
        pointer-events: none;
        background: rgba(255, 255, 255, 0.08);
      }
      #tmt-top-progress-fill {
        height: 100%;
        width: 0%;
        background: #FACC15;
        transition: width 180ms ease;
      }
      #tmt-inpage-bar {
        position: fixed;
        bottom: 16px;
        right: 16px;
        z-index: 2147483647;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        border-radius: 9999px;
        background: rgba(9, 9, 11, 0.84);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        color: #F4F4F5;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.55);
        font-family: system-ui, -apple-system, sans-serif;
        font-size: 12px;
        transition: opacity 220ms ease, transform 220ms ease;
      }
      #tmt-inpage-bar.tmt-hud-idle {
        opacity: 0.18;
        transform: translateY(4px);
      }
      #tmt-inpage-bar:hover,
      #tmt-inpage-bar:focus-within {
        opacity: 1 !important;
        transform: translateY(0) !important;
      }
      .tmt-hud-pill-btn {
        border-radius: 9999px;
        padding: 4px 10px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(255, 255, 255, 0.08);
        color: #F4F4F5;
      }
      #tmt-inpage-toggle-btn {
        background: #FACC15;
        color: #09090B;
        border-color: #FACC15;
      }
      html.tmt-theater-active,
      body.tmt-theater-active {
        background: #000000 !important;
        background-color: #000000 !important;
        margin: 0 !important;
      }
      html.tmt-theater-active header:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active nav:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active aside:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active footer:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active .sidebar:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active .ads:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active .advertisement:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active [role="complementary"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active [role="banner"]:not([data-tmt-panel-ancestor="1"]) {
        display: none !important;
      }
      html.tmt-theater-active [data-tmt-panel-ancestor="1"]:not(body) {
        background: transparent !important;
        max-width: 100% !important;
      }
      html.tmt-theater-active [data-tmt-panel-idx] {
        width: var(--tmt-theater-width, 80%) !important;
        max-width: var(--tmt-theater-width, 80%) !important;
        height: auto !important;
        margin: 0 auto !important;
        display: block !important;
      }
    `;
    return styleEl;
  }

  function ensureTopProgressBar(doneCount, total) {
    let bar = document.getElementById('tmt-top-progress');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'tmt-top-progress';
      const fill = document.createElement('div');
      fill.id = 'tmt-top-progress-fill';
      bar.appendChild(fill);
      document.documentElement.appendChild(bar);
    }
    const fill = document.getElementById('tmt-top-progress-fill');
    if (fill && total > 0) {
      const pct = Math.max(0, Math.min(100, Math.round((doneCount / total) * 100)));
      fill.style.width = `${pct}%`;
    }
  }

  function syncAllOverlaysGeometry() {
    const overlays = document.querySelectorAll('img.tmt-overlay-img');
    for (let i = 0; i < overlays.length; i += 1) {
      const ov = overlays[i];
      const forIdx = ov.getAttribute('data-tmt-overlay-for');
      const target = document.querySelector(`[data-tmt-panel-idx="${forIdx}"]`);
      if (!target || !target.isConnected) continue;
      ov.style.top = `${target.offsetTop}px`;
      ov.style.left = `${target.offsetLeft}px`;
      if (target.offsetWidth > 0) ov.style.width = `${target.offsetWidth}px`;
      if (target.offsetHeight > 0) ov.style.height = `${target.offsetHeight}px`;
    }
  }

  function applyTheaterInternal(enabled, widthPreset) {
    const valid = ['65%', '80%', '100%'];
    const width = valid.includes(widthPreset) ? widthPreset : '80%';
    const root = document.documentElement;
    const body = document.body;

    const prevAncestors = document.querySelectorAll('[data-tmt-panel-ancestor="1"]');
    for (let i = 0; i < prevAncestors.length; i += 1) {
      prevAncestors[i].removeAttribute('data-tmt-panel-ancestor');
    }

    if (enabled) {
      root.classList.add('tmt-theater-active');
      if (body) body.classList.add('tmt-theater-active');
      root.style.setProperty('--tmt-theater-width', width);
      root.dataset.tmtTheaterWidth = width;
      const panels = document.querySelectorAll('[data-tmt-panel-idx]');
      for (let i = 0; i < panels.length; i += 1) {
        let cur = panels[i].parentElement;
        while (cur && cur !== root && cur !== body) {
          cur.setAttribute('data-tmt-panel-ancestor', '1');
          cur = cur.parentElement;
        }
      }
    } else {
      root.classList.remove('tmt-theater-active');
      if (body) body.classList.remove('tmt-theater-active');
      root.style.removeProperty('--tmt-theater-width');
      delete root.dataset.tmtTheaterWidth;
    }

    const theaterBtn = document.getElementById('tmt-theater-btn');
    if (theaterBtn) {
      theaterBtn.textContent = enabled ? 'ปิดโหมดอ่าน' : 'โหมดอ่าน';
    }
    const widthBtn = document.getElementById('tmt-width-btn');
    if (widthBtn) {
      widthBtn.textContent = width;
    }
    syncAllOverlaysGeometry();
  }

  function applyVisualStateToTargets(showTrans) {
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
  }

  function syncSiblingOverlay(target, showTrans) {
    const parent = target.parentElement;
    if (!parent) return;
    if (getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }

    let overlay = parent.querySelector(`img.tmt-overlay-img[data-tmt-overlay-for="${idx}"]`);
    let isNewOverlay = false;
    if (!overlay) {
      isNewOverlay = true;
      overlay = document.createElement('img');
      overlay.className = 'tmt-overlay-img tmt-fade-in';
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
    if (!isNewOverlay) {
      overlay.classList.add('tmt-fade-in');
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
    target.classList.remove('tmt-loading-shimmer');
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
        target.classList.add('tmt-fade-in');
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
        if (showTrans) target.classList.add('tmt-fade-in');
      }
    }
  }

  function wireHudAutoHide(bar) {
    if (window.__tmtHudWake) {
      window.__tmtHudWake();
      return;
    }
    let idleTimer = null;
    const wake = () => {
      bar.classList.remove('tmt-hud-idle');
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        bar.classList.add('tmt-hud-idle');
      }, 2800);
    };
    window.__tmtHudWake = wake;

    window.addEventListener(
      'mousemove',
      (e) => {
        if (e.clientY >= window.innerHeight - 120 || e.clientY <= 40) {
          wake();
        }
      },
      { passive: true },
    );
    window.addEventListener('pointerdown', wake, { passive: true });
    wake();
  }

  function wireHoldToPeek() {
    if (window.__tmtPeekWired) return;
    window.__tmtPeekWired = true;
    let isPeeking = false;
    let holdTimer = null;

    const beginPeek = () => {
      const bar = document.getElementById('tmt-inpage-bar');
      if (bar && bar.dataset.tmtMode === 'original') return;
      if (isPeeking) return;
      isPeeking = true;
      document.documentElement.dataset.tmtPeeking = '1';
      applyVisualStateToTargets(false);
    };

    const endPeek = () => {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (!isPeeking) return;
      isPeeking = false;
      document.documentElement.dataset.tmtPeeking = '0';
      const bar = document.getElementById('tmt-inpage-bar');
      const wantTrans = !bar || bar.dataset.tmtMode !== 'original';
      applyVisualStateToTargets(wantTrans);
    };

    window.addEventListener('keydown', (e) => {
      const activeTag = document.activeElement?.tagName?.toUpperCase() || '';
      if (
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT' ||
        document.activeElement?.isContentEditable
      ) {
        return;
      }
      if (e.code === 'KeyO' || e.code === 'Space') {
        if (document.querySelectorAll('[data-tmt-translated-url]').length === 0) return;
        e.preventDefault();
        if (!e.repeat) {
          beginPeek();
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyO' || e.code === 'Space') {
        endPeek();
      }
    });

    window.addEventListener('pointerdown', (e) => {
      const target = e.target?.closest?.('[data-tmt-translated-url]');
      if (!target) return;
      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        beginPeek();
      }, 180);
    });

    window.addEventListener('pointerup', endPeek);
    window.addEventListener('pointercancel', endPeek);
    window.addEventListener('blur', endPeek);
  }

  ensureKakaoStyles();
  ensureTopProgressBar(completedCount, totalCount);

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

    const labelEl = document.createElement('span');
    labelEl.id = 'tmt-inpage-status';
    labelEl.style.fontWeight = '700';

    const toggleBtn = document.createElement('button');
    toggleBtn.id = 'tmt-inpage-toggle-btn';
    toggleBtn.type = 'button';
    toggleBtn.className = 'tmt-hud-pill-btn';
    toggleBtn.addEventListener('click', () => {
      const currentlyOriginal = bar.dataset.tmtMode === 'original';
      const nextShowTrans = currentlyOriginal;
      applyVisualStateToTargets(nextShowTrans);
      bar.dataset.tmtMode = nextShowTrans ? 'translated' : 'original';
      toggleBtn.textContent = nextShowTrans ? 'ดูต้นฉบับ' : 'ดูฉบับแปล';
    });

    const theaterBtn = document.createElement('button');
    theaterBtn.id = 'tmt-theater-btn';
    theaterBtn.type = 'button';
    theaterBtn.className = 'tmt-hud-pill-btn';
    theaterBtn.textContent = 'โหมดอ่าน';
    theaterBtn.addEventListener('click', () => {
      const nextEnabled = !document.documentElement.classList.contains('tmt-theater-active');
      const curWidth = document.documentElement.dataset.tmtTheaterWidth || '80%';
      applyTheaterInternal(nextEnabled, curWidth);
    });

    const widthBtn = document.createElement('button');
    widthBtn.id = 'tmt-width-btn';
    widthBtn.type = 'button';
    widthBtn.className = 'tmt-hud-pill-btn';
    widthBtn.textContent = '80%';
    widthBtn.addEventListener('click', () => {
      const presets = ['65%', '80%', '100%'];
      const curWidth = document.documentElement.dataset.tmtTheaterWidth || widthBtn.textContent || '80%';
      const nextWidth = presets[(presets.indexOf(curWidth) + 1) % presets.length];
      applyTheaterInternal(true, nextWidth);
    });

    const closeBtn = document.createElement('button');
    closeBtn.id = 'tmt-inpage-close-btn';
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'ปิดแถบ');
    closeBtn.style.cssText = [
      'background:transparent',
      'color:#a1a1aa',
      'border:none',
      'font-size:16px',
      'line-height:1',
      'padding:0 4px',
      'cursor:pointer',
    ].join(';');
    closeBtn.addEventListener('click', () => {
      bar.style.display = 'none';
    });

    bar.append(labelEl, toggleBtn, theaterBtn, widthBtn, closeBtn);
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

  if (typeof options?.theaterMode === 'boolean') {
    applyTheaterInternal(options.theaterMode, options.theaterWidth || '80%');
  }

  wireHudAutoHide(bar);
  wireHoldToPeek();

  return { ok: matched.length > 0 };
}

export function toggleInPageOverlayState(wantOriginal) {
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
}

export function markInPagePanelLoading(panelIndex, completedCount, totalCount) {
  if (!document.getElementById('tmt-kakao-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'tmt-kakao-styles';
    styleEl.textContent = `
      @keyframes tmtShimmerPulse {
        0% { opacity: 0.72; filter: brightness(0.88); }
        50% { opacity: 1; filter: brightness(1.06); }
        100% { opacity: 0.72; filter: brightness(0.88); }
      }
      .tmt-loading-shimmer {
        animation: tmtShimmerPulse 1.15s ease-in-out infinite !important;
      }
      #tmt-top-progress {
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 2px;
        z-index: 2147483647;
        pointer-events: none;
        background: rgba(255, 255, 255, 0.08);
      }
      #tmt-top-progress-fill {
        height: 100%;
        width: 0%;
        background: #FACC15;
        transition: width 180ms ease;
      }
    `;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  let progress = document.getElementById('tmt-top-progress');
  if (!progress) {
    progress = document.createElement('div');
    progress.id = 'tmt-top-progress';
    const fill = document.createElement('div');
    fill.id = 'tmt-top-progress-fill';
    progress.appendChild(fill);
    document.documentElement.appendChild(progress);
  }
  const fillEl = document.getElementById('tmt-top-progress-fill');
  if (fillEl && totalCount > 0) {
    const pct = Math.max(0, Math.min(100, Math.round((completedCount / totalCount) * 100)));
    fillEl.style.width = `${pct}%`;
  }

  const targets = document.querySelectorAll(`[data-tmt-panel-idx="${panelIndex}"]`);
  for (let i = 0; i < targets.length; i += 1) {
    targets[i].classList.add('tmt-loading-shimmer');
  }
}

export function applyKakaoTheaterMode(enabled, widthPreset = '80%') {
  if (!document.getElementById('tmt-kakao-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'tmt-kakao-styles';
    styleEl.textContent = `
      html.tmt-theater-active,
      body.tmt-theater-active {
        background: #000000 !important;
        background-color: #000000 !important;
        margin: 0 !important;
      }
      html.tmt-theater-active header:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active nav:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active aside:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active footer:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active .sidebar:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active .ads:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active .advertisement:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active [role="complementary"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active [role="banner"]:not([data-tmt-panel-ancestor="1"]) {
        display: none !important;
      }
      html.tmt-theater-active [data-tmt-panel-ancestor="1"]:not(body) {
        background: transparent !important;
        max-width: 100% !important;
      }
      html.tmt-theater-active [data-tmt-panel-idx] {
        width: var(--tmt-theater-width, 80%) !important;
        max-width: var(--tmt-theater-width, 80%) !important;
        height: auto !important;
        margin: 0 auto !important;
        display: block !important;
      }
    `;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  const valid = ['65%', '80%', '100%'];
  const width = valid.includes(widthPreset) ? widthPreset : '80%';
  const root = document.documentElement;
  const body = document.body;

  const prevAncestors = document.querySelectorAll('[data-tmt-panel-ancestor="1"]');
  for (let i = 0; i < prevAncestors.length; i += 1) {
    prevAncestors[i].removeAttribute('data-tmt-panel-ancestor');
  }

  if (enabled) {
    root.classList.add('tmt-theater-active');
    if (body) body.classList.add('tmt-theater-active');
    root.style.setProperty('--tmt-theater-width', width);
    root.dataset.tmtTheaterWidth = width;
    const panels = document.querySelectorAll('[data-tmt-panel-idx]');
    for (let i = 0; i < panels.length; i += 1) {
      let cur = panels[i].parentElement;
      while (cur && cur !== root && cur !== body) {
        cur.setAttribute('data-tmt-panel-ancestor', '1');
        cur = cur.parentElement;
      }
    }
  } else {
    root.classList.remove('tmt-theater-active');
    if (body) body.classList.remove('tmt-theater-active');
    root.style.removeProperty('--tmt-theater-width');
    delete root.dataset.tmtTheaterWidth;
  }

  const theaterBtn = document.getElementById('tmt-theater-btn');
  if (theaterBtn) {
    theaterBtn.textContent = enabled ? 'ปิดโหมดอ่าน' : 'โหมดอ่าน';
  }
  const widthBtn = document.getElementById('tmt-width-btn');
  if (widthBtn) {
    widthBtn.textContent = width;
  }

  const overlays = document.querySelectorAll('img.tmt-overlay-img');
  for (let i = 0; i < overlays.length; i += 1) {
    const ov = overlays[i];
    const forIdx = ov.getAttribute('data-tmt-overlay-for');
    const target = document.querySelector(`[data-tmt-panel-idx="${forIdx}"]`);
    if (!target || !target.isConnected) continue;
    ov.style.top = `${target.offsetTop}px`;
    ov.style.left = `${target.offsetLeft}px`;
    if (target.offsetWidth > 0) ov.style.width = `${target.offsetWidth}px`;
    if (target.offsetHeight > 0) ov.style.height = `${target.offsetHeight}px`;
  }

  return { ok: true, enabled: Boolean(enabled), width };
}

export function getInPageVisiblePanels() {
  const vh = window.innerHeight || document.documentElement.clientHeight || 800;
  const marginTop = 200;
  const marginBottom = 400;
  const els = document.querySelectorAll('[data-tmt-panel-idx]');
  const visible = [];
  for (let i = 0; i < els.length; i += 1) {
    const idx = Number(els[i].getAttribute('data-tmt-panel-idx'));
    if (!Number.isInteger(idx)) continue;
    const rect = els[i].getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    if (rect.bottom >= -marginTop && rect.top <= vh + marginBottom) {
      visible.push(idx);
    }
  }
  visible.sort((a, b) => a - b);
  return Array.from(new Set(visible));
}

export function startInPageViewportObserver() {
  if (window.__tmtViewportObserver) {
    try {
      window.__tmtViewportObserver.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    window.__tmtViewportObserver = null;
  }
  if (window.__tmtViewportScrollHandler) {
    window.removeEventListener('scroll', window.__tmtViewportScrollHandler);
    window.__tmtViewportScrollHandler = null;
  }

  const computeVisible = () => {
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const els = document.querySelectorAll('[data-tmt-panel-idx]');
    const list = [];
    for (let i = 0; i < els.length; i += 1) {
      const idx = Number(els[i].getAttribute('data-tmt-panel-idx'));
      if (!Number.isInteger(idx)) continue;
      const rect = els[i].getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.bottom >= -200 && rect.top <= vh + 400) {
        list.push(idx);
      }
    }
    list.sort((a, b) => a - b);
    return Array.from(new Set(list));
  };

  let lastSignature = '';
  let emitTimer = null;
  const emitVisible = () => {
    const indices = computeVisible();
    const sig = indices.join(',');
    if (sig === lastSignature) return;
    lastSignature = sig;
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: 'VIEWPORT_PANELS_CHANGED', indices }).catch(() => {});
      }
    } catch {
      // Ignore extension messaging failure when side panel is closed
    }
  };

  const scheduleEmit = () => {
    if (emitTimer) clearTimeout(emitTimer);
    emitTimer = setTimeout(emitVisible, 60);
  };

  const panels = document.querySelectorAll('[data-tmt-panel-idx]');
  if (typeof IntersectionObserver === 'function') {
    const observer = new IntersectionObserver(
      () => {
        scheduleEmit();
      },
      { root: null, rootMargin: '200px 0px 400px 0px', threshold: 0 },
    );
    for (let i = 0; i < panels.length; i += 1) {
      observer.observe(panels[i]);
    }
    window.__tmtViewportObserver = observer;
  }

  window.__tmtViewportScrollHandler = scheduleEmit;
  window.addEventListener('scroll', scheduleEmit, { passive: true });

  const initial = computeVisible();
  lastSignature = initial.join(',');
  return initial;
}

export function stopInPageViewportObserver() {
  if (window.__tmtViewportObserver) {
    try {
      window.__tmtViewportObserver.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    window.__tmtViewportObserver = null;
  }
  if (window.__tmtViewportScrollHandler) {
    window.removeEventListener('scroll', window.__tmtViewportScrollHandler);
    window.__tmtViewportScrollHandler = null;
  }
  return { ok: true };
}
