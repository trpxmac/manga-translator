/**
 * Self-contained In-Page Kakao Reader, Overlay, Theater Mode, Clutter Hider,
 * Night Dimmer, Auto-Scroll, Next Chapter HUD, Hold-to-Peek, Hotkeys, and
 * Viewport Observer functions for `chrome.scripting.executeScript({ func })`.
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
    if (styleEl && styleEl.dataset.tmtFull === '2') return styleEl;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'tmt-kakao-styles';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.dataset.tmtFull = '2';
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
      [data-tmt-panel-idx],
      img.tmt-overlay-img {
        filter: var(--tmt-reader-filter, none);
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
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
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
      #tmt-autoscroll-btn[data-active="1"] {
        background: rgba(250, 204, 21, 0.22);
        border-color: #FACC15;
        color: #FACC15;
      }
      #tmt-next-chapter-btn {
        background: rgba(255, 255, 255, 0.14);
        border-color: rgba(255, 255, 255, 0.26);
        color: #ffffff;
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
      html.tmt-theater-active.tmt-hide-clutter #comments:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .comments:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter #disqus_thread:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .comment-section:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="comment"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .share-buttons:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .social-share:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="share"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="floating"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="sticky-ad"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="popup"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .ad-banner:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="banner"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [data-tmt-clutter="1"] {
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

  function applyReaderFilterInternal(nightDimmer, warmPaper) {
    const num = Number(nightDimmer);
    const clamped = Number.isFinite(num)
      ? Math.round(Math.min(100, Math.max(70, num)))
      : 100;
    const parts = [];
    if (clamped < 100) {
      parts.push(`brightness(${(clamped / 100).toFixed(2)})`);
    }
    if (warmPaper) {
      parts.push('sepia(0.18)', 'saturate(0.92)');
    }
    const filterVal = parts.length > 0 ? parts.join(' ') : 'none';
    document.documentElement.style.setProperty('--tmt-reader-filter', filterVal);
    document.documentElement.dataset.tmtReaderFilter = filterVal;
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

  function applyTheaterInternal(enabled, widthPreset, hideClutter = true) {
    const valid = ['65%', '80%', '100%'];
    const width = valid.includes(widthPreset) ? widthPreset : '80%';
    const root = document.documentElement;
    const body = document.body;

    const prevAncestors = document.querySelectorAll('[data-tmt-panel-ancestor="1"]');
    for (let i = 0; i < prevAncestors.length; i += 1) {
      prevAncestors[i].removeAttribute('data-tmt-panel-ancestor');
    }
    const prevClutter = document.querySelectorAll('[data-tmt-clutter="1"]');
    for (let i = 0; i < prevClutter.length; i += 1) {
      prevClutter[i].removeAttribute('data-tmt-clutter');
    }

    if (enabled) {
      root.classList.add('tmt-theater-active');
      if (hideClutter) {
        root.classList.add('tmt-hide-clutter');
      } else {
        root.classList.remove('tmt-hide-clutter');
      }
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

      if (hideClutter && body) {
        const all = body.querySelectorAll('*');
        for (let i = 0; i < all.length; i += 1) {
          const el = all[i];
          if (
            !el ||
            el.id === 'tmt-inpage-bar' ||
            el.id === 'tmt-top-progress' ||
            el.closest('#tmt-inpage-bar') ||
            el.hasAttribute('data-tmt-panel-ancestor') ||
            el.hasAttribute('data-tmt-panel-idx') ||
            el.classList?.contains('tmt-overlay-img')
          ) {
            continue;
          }
          const pos = getComputedStyle(el).position;
          if (pos === 'fixed' || pos === 'sticky') {
            el.setAttribute('data-tmt-clutter', '1');
          }
        }
      }
    } else {
      root.classList.remove('tmt-theater-active', 'tmt-hide-clutter');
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

  function findNextChapterAnchor() {
    const nextTextRe =
      /^(?:next(?:\s+chapter|\s+ep(?:isode)?|\s+page)?|ตอนถัดไป|ตอนต่อไป|บทถัดไป|หน้าถัดไป|ถัดไป|ต่อไป|next\s*[→»›>]|[→»›>]+)$/i;
    const nextContainsRe = /(?:next\s*chapter|ตอนถัดไป|ตอนต่อไป|บทถัดไป|อ่านตอนต่อไป)/i;
    const prevExcludeRe = /(?:prev(?:ious)?|ก่อนหน้า|ตอนก่อน|ตอนที่แล้ว|ย้อนกลับ|home|หน้าแรก|index|toc|สารบัญ)/i;
    const nextAttrRe = /(?:next[-_]?chap|chap[-_]?next|next[-_]?ep|next[-_]?page|btn[-_]?next|nav[-_]?next|\bnext\b)/i;

    const anchors = document.querySelectorAll('a[href]');
    const curNoHash = `${location.origin}${location.pathname}${location.search}`;
    let best = null;
    let bestScore = 0;

    for (let i = 0; i < anchors.length; i += 1) {
      const a = anchors[i];
      const rawHref = (a.getAttribute('href') || '').trim();
      if (!rawHref || rawHref.startsWith('#') || /^javascript:/i.test(rawHref)) continue;
      let parsed;
      try {
        parsed = new URL(rawHref, location.href);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      } catch {
        continue;
      }
      if (`${parsed.origin}${parsed.pathname}${parsed.search}` === curNoHash) continue;

      const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
      const rel = (a.getAttribute('rel') || '').trim().toLowerCase();
      const cls = (a.getAttribute('class') || '').trim();
      const id = (a.getAttribute('id') || '').trim();
      const aria = (a.getAttribute('aria-label') || '').trim();
      const meta = `${rel} ${cls} ${id} ${aria}`;

      if (prevExcludeRe.test(text) || prevExcludeRe.test(meta)) continue;

      let score = 0;
      if (rel.split(/\s+/).includes('next')) score += 100;
      if (nextTextRe.test(text)) score += 80;
      else if (nextContainsRe.test(text)) score += 65;
      if (nextTextRe.test(aria) || nextContainsRe.test(aria)) score += 60;
      if (nextAttrRe.test(cls) || nextAttrRe.test(id)) score += 45;

      if (score > bestScore) {
        bestScore = score;
        best = { href: parsed.href, text: text || aria || 'ตอนถัดไป' };
      }
    }
    return bestScore >= 45 ? best : null;
  }

  function ensureAutoScrollController(initialSpeed = 60) {
    if (!window.__tmtAutoScrollState) {
      const parsedSpeed = Number(initialSpeed);
      window.__tmtAutoScrollState = {
        status: 'off',
        speed: Number.isFinite(parsedSpeed) && parsedSpeed >= 15 ? Math.round(parsedSpeed) : 60,
        rafId: null,
        lastTs: 0,
        carry: 0,
      };
    } else if (Number.isFinite(Number(initialSpeed)) && Number(initialSpeed) >= 15) {
      window.__tmtAutoScrollState.speed = Math.round(Number(initialSpeed));
    }

    const state = window.__tmtAutoScrollState;
    const syncUi = () => {
      document.documentElement.dataset.tmtAutoscroll = state.status;
      const btn = document.getElementById('tmt-autoscroll-btn');
      if (btn) {
        btn.dataset.active = state.status === 'running' ? '1' : '0';
        btn.textContent =
          state.status === 'running'
            ? 'หยุดเลื่อน'
            : state.status === 'paused'
              ? 'เลื่อนต่อ'
              : 'เลื่อนอัตโนมัติ';
      }
      const speedBtn = document.getElementById('tmt-autoscroll-speed');
      if (speedBtn) {
        speedBtn.textContent = `${state.speed}px/s`;
      }
    };

    const step = (ts) => {
      if (state.status !== 'running') {
        state.rafId = null;
        return;
      }
      if (!state.lastTs) state.lastTs = ts;
      const dt = Math.min(100, Math.max(0, ts - state.lastTs));
      state.lastTs = ts;
      state.carry += (state.speed * dt) / 1000;
      const px = Math.floor(state.carry);
      if (px >= 1) {
        state.carry -= px;
        window.scrollBy(0, px);
      }
      const docEl = document.documentElement;
      if (window.scrollY + window.innerHeight >= docEl.scrollHeight - 2) {
        state.status = 'off';
        state.rafId = null;
        state.lastTs = 0;
        state.carry = 0;
        syncUi();
        return;
      }
      state.rafId = requestAnimationFrame(step);
    };

    window.__tmtAutoScrollControl = (action) => {
      if (action === 'start' || (action === 'toggle' && state.status !== 'running')) {
        state.status = 'running';
        state.lastTs = 0;
        state.carry = 0;
        if (state.rafId) cancelAnimationFrame(state.rafId);
        state.rafId = requestAnimationFrame(step);
      } else if (action === 'pause' && state.status === 'running') {
        state.status = 'paused';
        if (state.rafId) cancelAnimationFrame(state.rafId);
        state.rafId = null;
      } else if (action === 'pause-toggle') {
        if (state.status === 'running') {
          state.status = 'paused';
          if (state.rafId) cancelAnimationFrame(state.rafId);
          state.rafId = null;
        } else if (state.status === 'paused') {
          state.status = 'running';
          state.lastTs = 0;
          state.carry = 0;
          state.rafId = requestAnimationFrame(step);
        }
      } else {
        state.status = 'off';
        if (state.rafId) cancelAnimationFrame(state.rafId);
        state.rafId = null;
        state.lastTs = 0;
        state.carry = 0;
      }
      syncUi();
      return state.status;
    };

    syncUi();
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

  function togglePersistentTranslatedState() {
    const bar = document.getElementById('tmt-inpage-bar');
    const toggleBtn = document.getElementById('tmt-inpage-toggle-btn');
    const currentlyOriginal = bar ? bar.dataset.tmtMode === 'original' : false;
    const nextShowTrans = currentlyOriginal;
    applyVisualStateToTargets(nextShowTrans);
    if (bar) {
      bar.dataset.tmtMode = nextShowTrans ? 'translated' : 'original';
    }
    if (toggleBtn) {
      toggleBtn.textContent = nextShowTrans ? 'ดูต้นฉบับ' : 'ดูฉบับแปล';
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

  function wireHoldToPeekAndHotkeys() {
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
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const activeTag = document.activeElement?.tagName?.toUpperCase() || '';
      if (
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT' ||
        document.activeElement?.isContentEditable
      ) {
        return;
      }

      if (e.code === 'KeyT' || (e.code === 'KeyO' && e.shiftKey)) {
        if (document.querySelectorAll('[data-tmt-translated-url]').length === 0) return;
        e.preventDefault();
        if (!e.repeat) {
          togglePersistentTranslatedState();
        }
        return;
      }

      if (e.code === 'KeyA') {
        e.preventDefault();
        if (!e.repeat && typeof window.__tmtAutoScrollControl === 'function') {
          window.__tmtAutoScrollControl('toggle');
        }
        return;
      }

      if (e.code === 'Space') {
        const scrollStatus = window.__tmtAutoScrollState?.status || 'off';
        if (scrollStatus === 'running' || scrollStatus === 'paused') {
          e.preventDefault();
          if (!e.repeat && typeof window.__tmtAutoScrollControl === 'function') {
            window.__tmtAutoScrollControl('pause-toggle');
          }
          return;
        }
        if (document.querySelectorAll('[data-tmt-translated-url]').length === 0) return;
        e.preventDefault();
        if (!e.repeat) {
          beginPeek();
        }
        return;
      }

      if (e.code === 'KeyO') {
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

  if (options?.nightDimmer !== undefined || options?.warmPaper !== undefined) {
    applyReaderFilterInternal(options.nightDimmer ?? 100, Boolean(options.warmPaper));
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

    const labelEl = document.createElement('span');
    labelEl.id = 'tmt-inpage-status';
    labelEl.style.fontWeight = '700';

    const toggleBtn = document.createElement('button');
    toggleBtn.id = 'tmt-inpage-toggle-btn';
    toggleBtn.type = 'button';
    toggleBtn.className = 'tmt-hud-pill-btn';
    toggleBtn.addEventListener('click', () => {
      togglePersistentTranslatedState();
    });

    const theaterBtn = document.createElement('button');
    theaterBtn.id = 'tmt-theater-btn';
    theaterBtn.type = 'button';
    theaterBtn.className = 'tmt-hud-pill-btn';
    theaterBtn.textContent = 'โหมดอ่าน';
    theaterBtn.addEventListener('click', () => {
      const nextEnabled = !document.documentElement.classList.contains('tmt-theater-active');
      const curWidth = document.documentElement.dataset.tmtTheaterWidth || '80%';
      applyTheaterInternal(nextEnabled, curWidth, options?.hideClutter !== false);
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
      applyTheaterInternal(true, nextWidth, options?.hideClutter !== false);
    });

    const autoScrollBtn = document.createElement('button');
    autoScrollBtn.id = 'tmt-autoscroll-btn';
    autoScrollBtn.type = 'button';
    autoScrollBtn.className = 'tmt-hud-pill-btn';
    autoScrollBtn.textContent = 'เลื่อนอัตโนมัติ';
    autoScrollBtn.addEventListener('click', () => {
      if (typeof window.__tmtAutoScrollControl === 'function') {
        window.__tmtAutoScrollControl('toggle');
      }
    });

    const autoScrollSpeedBtn = document.createElement('button');
    autoScrollSpeedBtn.id = 'tmt-autoscroll-speed';
    autoScrollSpeedBtn.type = 'button';
    autoScrollSpeedBtn.className = 'tmt-hud-pill-btn';
    autoScrollSpeedBtn.textContent = `${options?.autoScrollSpeed || 60}px/s`;
    autoScrollSpeedBtn.addEventListener('click', () => {
      const speeds = [35, 60, 100, 160];
      const st = window.__tmtAutoScrollState;
      if (!st) return;
      const idxCur = speeds.indexOf(st.speed);
      st.speed = speeds[(idxCur + 1) % speeds.length];
      autoScrollSpeedBtn.textContent = `${st.speed}px/s`;
    });

    const nextChapterBtn = document.createElement('button');
    nextChapterBtn.id = 'tmt-next-chapter-btn';
    nextChapterBtn.type = 'button';
    nextChapterBtn.className = 'tmt-hud-pill-btn';
    nextChapterBtn.textContent = 'ตอนถัดไป →';
    nextChapterBtn.hidden = true;
    nextChapterBtn.addEventListener('click', () => {
      const href = nextChapterBtn.dataset.tmtNextHref;
      if (href) {
        window.location.href = href;
      }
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

    bar.append(
      labelEl,
      toggleBtn,
      theaterBtn,
      widthBtn,
      autoScrollBtn,
      autoScrollSpeedBtn,
      nextChapterBtn,
      closeBtn,
    );
    document.body.appendChild(bar);
  }

  const nextAnchor = findNextChapterAnchor();
  const nextBtn = document.getElementById('tmt-next-chapter-btn');
  if (nextBtn) {
    if (nextAnchor) {
      nextBtn.hidden = false;
      nextBtn.dataset.tmtNextHref = nextAnchor.href;
      nextBtn.title = nextAnchor.text;
    } else {
      nextBtn.hidden = true;
      delete nextBtn.dataset.tmtNextHref;
    }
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
    applyTheaterInternal(
      options.theaterMode,
      options.theaterWidth || '80%',
      options?.hideClutter !== false,
    );
  }

  ensureAutoScrollController(options?.autoScrollSpeed ?? 60);
  wireHudAutoHide(bar);
  wireHoldToPeekAndHotkeys();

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

export function applyKakaoTheaterMode(enabled, widthPreset = '80%', hideClutter = true) {
  let styleEl = document.getElementById('tmt-kakao-styles');
  if (!styleEl || styleEl.dataset.tmtFull !== '2') {
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'tmt-kakao-styles';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = `
      [data-tmt-panel-idx],
      img.tmt-overlay-img {
        filter: var(--tmt-reader-filter, none);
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
      html.tmt-theater-active.tmt-hide-clutter #comments:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .comments:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter #disqus_thread:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .comment-section:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="comment"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .share-buttons:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .social-share:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="share"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="floating"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="sticky-ad"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="popup"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter .ad-banner:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [class*="banner"]:not([data-tmt-panel-ancestor="1"]),
      html.tmt-theater-active.tmt-hide-clutter [data-tmt-clutter="1"] {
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
  }

  const valid = ['65%', '80%', '100%'];
  const width = valid.includes(widthPreset) ? widthPreset : '80%';
  const root = document.documentElement;
  const body = document.body;

  const prevAncestors = document.querySelectorAll('[data-tmt-panel-ancestor="1"]');
  for (let i = 0; i < prevAncestors.length; i += 1) {
    prevAncestors[i].removeAttribute('data-tmt-panel-ancestor');
  }
  const prevClutter = document.querySelectorAll('[data-tmt-clutter="1"]');
  for (let i = 0; i < prevClutter.length; i += 1) {
    prevClutter[i].removeAttribute('data-tmt-clutter');
  }

  if (enabled) {
    root.classList.add('tmt-theater-active');
    if (hideClutter) {
      root.classList.add('tmt-hide-clutter');
    } else {
      root.classList.remove('tmt-hide-clutter');
    }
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

    if (hideClutter && body) {
      const all = body.querySelectorAll('*');
      for (let i = 0; i < all.length; i += 1) {
        const el = all[i];
        if (
          !el ||
          el.id === 'tmt-inpage-bar' ||
          el.id === 'tmt-top-progress' ||
          el.closest('#tmt-inpage-bar') ||
          el.hasAttribute('data-tmt-panel-ancestor') ||
          el.hasAttribute('data-tmt-panel-idx') ||
          el.classList?.contains('tmt-overlay-img')
        ) {
          continue;
        }
        const pos = getComputedStyle(el).position;
        if (pos === 'fixed' || pos === 'sticky') {
          el.setAttribute('data-tmt-clutter', '1');
        }
      }
    }
  } else {
    root.classList.remove('tmt-theater-active', 'tmt-hide-clutter');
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

  return { ok: true, enabled: Boolean(enabled), width, hideClutter: Boolean(hideClutter) };
}

export function applyInPageReaderFilter(nightDimmer = 100, warmPaper = false) {
  if (!document.getElementById('tmt-filter-styles')) {
    const st = document.createElement('style');
    st.id = 'tmt-filter-styles';
    st.textContent = `
      [data-tmt-panel-idx],
      img.tmt-overlay-img {
        filter: var(--tmt-reader-filter, none);
      }
    `;
    (document.head || document.documentElement).appendChild(st);
  }
  const num = Number(nightDimmer);
  const clamped = Number.isFinite(num)
    ? Math.round(Math.min(100, Math.max(70, num)))
    : 100;
  const parts = [];
  if (clamped < 100) {
    parts.push(`brightness(${(clamped / 100).toFixed(2)})`);
  }
  if (warmPaper) {
    parts.push('sepia(0.18)', 'saturate(0.92)');
  }
  const filterVal = parts.length > 0 ? parts.join(' ') : 'none';
  document.documentElement.style.setProperty('--tmt-reader-filter', filterVal);
  document.documentElement.dataset.tmtReaderFilter = filterVal;
  return { ok: true, filter: filterVal };
}

export function controlInPageAutoScroll(action = 'toggle', speed = 60) {
  if (!window.__tmtAutoScrollState) {
    const parsedSpeed = Number(speed);
    window.__tmtAutoScrollState = {
      status: 'off',
      speed: Number.isFinite(parsedSpeed) && parsedSpeed >= 15 ? Math.round(parsedSpeed) : 60,
      rafId: null,
      lastTs: 0,
      carry: 0,
    };
  } else if (Number.isFinite(Number(speed)) && Number(speed) >= 15) {
    window.__tmtAutoScrollState.speed = Math.round(Number(speed));
  }
  const state = window.__tmtAutoScrollState;
  const syncUi = () => {
    document.documentElement.dataset.tmtAutoscroll = state.status;
    const btn = document.getElementById('tmt-autoscroll-btn');
    if (btn) {
      btn.dataset.active = state.status === 'running' ? '1' : '0';
      btn.textContent =
        state.status === 'running'
          ? 'หยุดเลื่อน'
          : state.status === 'paused'
            ? 'เลื่อนต่อ'
            : 'เลื่อนอัตโนมัติ';
    }
    const speedBtn = document.getElementById('tmt-autoscroll-speed');
    if (speedBtn) {
      speedBtn.textContent = `${state.speed}px/s`;
    }
  };
  const step = (ts) => {
    if (state.status !== 'running') {
      state.rafId = null;
      return;
    }
    if (!state.lastTs) state.lastTs = ts;
    const dt = Math.min(100, Math.max(0, ts - state.lastTs));
    state.lastTs = ts;
    state.carry += (state.speed * dt) / 1000;
    const px = Math.floor(state.carry);
    if (px >= 1) {
      state.carry -= px;
      window.scrollBy(0, px);
    }
    const docEl = document.documentElement;
    if (window.scrollY + window.innerHeight >= docEl.scrollHeight - 2) {
      state.status = 'off';
      state.rafId = null;
      state.lastTs = 0;
      state.carry = 0;
      syncUi();
      return;
    }
    state.rafId = requestAnimationFrame(step);
  };

  if (action === 'speed') {
    syncUi();
    return { ok: true, status: state.status, speed: state.speed };
  }
  if (action === 'start' || (action === 'toggle' && state.status !== 'running')) {
    state.status = 'running';
    state.lastTs = 0;
    state.carry = 0;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.rafId = requestAnimationFrame(step);
  } else if (action === 'pause' && state.status === 'running') {
    state.status = 'paused';
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.rafId = null;
  } else {
    state.status = 'off';
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.rafId = null;
    state.lastTs = 0;
    state.carry = 0;
  }
  syncUi();
  return { ok: true, status: state.status, speed: state.speed };
}

export function findInPagePanelIndexBySrc(srcUrl = '') {
  if (!srcUrl || typeof srcUrl !== 'string') return null;
  const overlays = document.querySelectorAll('img.tmt-overlay-img');
  for (let i = 0; i < overlays.length; i += 1) {
    if (overlays[i].src === srcUrl || overlays[i].currentSrc === srcUrl) {
      const idx = Number(overlays[i].getAttribute('data-tmt-overlay-for'));
      if (Number.isInteger(idx)) return idx;
    }
  }
  const panels = document.querySelectorAll('[data-tmt-panel-idx]');
  for (let i = 0; i < panels.length; i += 1) {
    const el = panels[i];
    if (
      el.src === srcUrl ||
      el.currentSrc === srcUrl ||
      el.getAttribute('data-src') === srcUrl ||
      el.getAttribute('data-tmt-orig-src') === srcUrl ||
      el.getAttribute('data-tmt-orig-best-src') === srcUrl ||
      el.getAttribute('data-tmt-translated-url') === srcUrl
    ) {
      const idx = Number(el.getAttribute('data-tmt-panel-idx'));
      if (Number.isInteger(idx)) return idx;
    }
  }
  return null;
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
