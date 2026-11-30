import {
  createSolidPng,
  createSolidBubblePng,
  createGradientArtPng,
  createTallWebtoonPng,
  createLoneAPng,
  createSfxPng,
  createMinimalGifBuffer,
  createInvalidImageBuffer,
} from './pngBuilder.mjs';

function normalizeBaseUrl(url) {
  return String(url || '').replace(/\/+$/, '');
}

function createLazyAsset(assetPath, contentType, factory) {
  let cached = null;
  return {
    path: assetPath,
    contentType,
    get buffer() {
      if (!cached) {
        cached = factory();
      }
      return cached;
    },
  };
}

function renderHtmlShell({ title, bodyContent, inlineScript = '' }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <style>
    body { margin: 0; padding: 0; background: #141418; color: #f0f0f5; font-family: sans-serif; }
    .toolbar { display: flex; gap: 12px; align-items: center; padding: 12px; background: #1e1e26; }
    .reader-container { display: flex; flex-direction: column; align-items: center; gap: 24px; padding: 20px; }
    .panel-item { display: block; max-width: 100%; }
    .below-fold-spacer { width: 100%; height: 1100px; }
    .tracker-pixel { width: 1px; height: 1px; }
  </style>
</head>
<body>
  ${bodyContent}
  ${inlineScript ? `<script>\n${inlineScript}\n</script>` : ''}
</body>
</html>`;
}

function buildCanvasDrawScript(canvasId, titleText, subtitleText, palette = {}) {
  const bg = palette.bg || '#eef2f8';
  const bubbleBg = palette.bubbleBg || '#ffffff';
  const border = palette.border || '#1a1a22';
  const textColor = palette.textColor || '#15151c';
  return `(function () {
    var canvas = document.getElementById(${JSON.stringify(canvasId)});
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    var w = canvas.width;
    var h = canvas.height;
    ctx.fillStyle = ${JSON.stringify(bg)};
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#9aa4b8';
    ctx.lineWidth = 4;
    ctx.strokeRect(16, 16, w - 32, h - 32);
    // Solid speech bubble (expanded outward by 20px so [bx, by, bw, bh] perimeter sits on uniform bubbleBg)
    var bx = Math.round(w * 0.12);
    var by = Math.round(h * 0.10);
    var bw = Math.round(w * 0.76);
    var bh = Math.round(h * 0.24);
    var pad = 20;
    var ox = Math.max(24, bx - pad);
    var oy = Math.max(24, by - pad);
    var ow = Math.min(w - 24 - ox, bw + pad * 2);
    var oh = Math.min(h - 24 - oy, bh + pad * 2);
    ctx.fillStyle = ${JSON.stringify(bubbleBg)};
    ctx.fillRect(ox, oy, ow, oh);
    ctx.strokeStyle = ${JSON.stringify(border)};
    ctx.lineWidth = 4;
    ctx.strokeRect(ox, oy, ow, oh);
    ctx.fillStyle = ${JSON.stringify(textColor)};
    ctx.font = 'bold 34px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(${JSON.stringify(titleText)}, w / 2, by + bh * 0.42);
    if (${JSON.stringify(subtitleText)}) {
      ctx.font = '24px sans-serif';
      ctx.fillText(${JSON.stringify(subtitleText)}, w / 2, by + bh * 0.72);
    }
  })();`;
}

export function buildChapterFixtures(baseUrl, options = {}) {
  const normBase = normalizeBaseUrl(baseUrl);
  const imgBase = normalizeBaseUrl(options.imageBaseUrl ?? normBase);

  const assetEntries = [
    // UI icon & placeholder noise
    createLazyAsset('/images/ui-icon-32.png', 'image/png', () =>
      createSolidPng({ width: 32, height: 32, color: [90, 120, 210, 255] }),
    ),
    createLazyAsset('/images/ui-btn-48.png', 'image/png', () =>
      createSolidPng({ width: 48, height: 48, color: [210, 90, 110, 255] }),
    ),
    createLazyAsset('/images/ui-icon-64.png', 'image/png', () =>
      createSolidPng({ width: 64, height: 64, color: [100, 175, 130, 255] }),
    ),
    createLazyAsset('/images/placeholder.gif', 'image/gif', () => createMinimalGifBuffer()),

    // Martial Peak Chapter 1
    createLazyAsset('/images/mp-c1-p1.png', 'image/png', () =>
      createSolidBubblePng({
        width: 1400,
        height: 1800,
        text: 'SENIOR BROTHER YANG KAI!',
        textScale: 4,
      }),
    ),
    createLazyAsset('/images/mp-c1-p2.png', 'image/png', () =>
      createGradientArtPng({
        width: 800,
        height: 1200,
        text: 'THIS SWORD TECHNIQUE...',
      }),
    ),
    createLazyAsset('/images/mp-c1-p4.png', 'image/png', () =>
      createSolidBubblePng({
        width: 800,
        height: 1200,
        text: 'WAIT FOR ME!',
      }),
    ),

    // Martial Peak Chapter 2
    createLazyAsset('/images/mp-c2-p1.png', 'image/png', () =>
      createSolidBubblePng({
        width: 800,
        height: 1200,
        text: 'YANG KAI RETURNS!',
      }),
    ),
    createLazyAsset('/images/mp-c2-p2-small.png', 'image/png', () =>
      createSolidBubblePng({
        width: 400,
        height: 533,
        text: 'DISCIPLE REPORT!',
        textScale: 2,
      }),
    ),
    createLazyAsset('/images/mp-c2-p2-hd.png', 'image/png', () =>
      createSolidBubblePng({
        width: 1200,
        height: 1600,
        text: 'DISCIPLE REPORT!',
        textScale: 4,
      }),
    ),
    createLazyAsset('/images/mp-c2-p3.png', 'image/png', () =>
      createGradientArtPng({
        width: 900,
        height: 1300,
        text: 'THE ELDER SPOKE',
      }),
    ),

    // Fantasy Quest Chapter 1
    createLazyAsset('/images/fq-c1-p1.png', 'image/png', () =>
      createLoneAPng({
        width: 800,
        height: 1100,
        includeDialogue: true,
        dialogueText: 'CAST THE ARCANE SHIELD!',
      }),
    ),
    createLazyAsset('/images/fq-c1-p2.png', 'image/png', () =>
      createSfxPng({
        width: 800,
        height: 1100,
        sfxTexts: ['STEP', 'BOOM', 'SWISH'],
        includeDialogue: true,
        dialogueText: 'WATCH OUT!',
      }),
    ),
    createLazyAsset('/images/fq-c1-p3.png', 'image/png', () =>
      createGradientArtPng({
        width: 800,
        height: 1200,
        topColor: [20, 62, 54, 255],
        bottomColor: [112, 168, 128, 255],
        text: 'ANCIENT FOREST SPIRIT',
      }),
    ),

    // Edge Cases Chapter 1
    createLazyAsset('/images/edge-tall-webtoon.png', 'image/png', () =>
      createTallWebtoonPng({ width: 800, height: 3600 }),
    ),
    createLazyAsset('/images/edge-wide-low.png', 'image/png', () =>
      createSolidBubblePng({
        width: 600,
        height: 450,
        text: 'WIDE HORIZON PANEL',
        textScale: 2,
      }),
    ),
    createLazyAsset('/images/edge-hi-res-wide.png', 'image/png', () =>
      createSolidBubblePng({
        width: 1600,
        height: 1200,
        text: 'WIDE HORIZON PANEL',
        textScale: 4,
      }),
    ),
    createLazyAsset('/images/edge-lone-a-only.png', 'image/png', () =>
      createLoneAPng({
        width: 800,
        height: 900,
        includeDialogue: false,
      }),
    ),

    // Extra Tier 2 boundary assets
    createLazyAsset('/images/tall-1600x5000.png', 'image/png', () =>
      createTallWebtoonPng({ width: 1600, height: 5000 }),
    ),
    createLazyAsset('/images/broken.png', 'image/png', () => createInvalidImageBuffer()),
  ];

  const assets = new Map(assetEntries.map((entry) => [entry.path, entry]));

  const mpCh1Panels = [
    { index: 0, kind: 'img', src: `${imgBase}/images/mp-c1-p1.png`, width: 1400, height: 1800 },
    { index: 1, kind: 'img', src: `${imgBase}/images/mp-c1-p2.png`, width: 800, height: 1200 },
    { index: 2, kind: 'canvas', id: 'mp-c1-canvas-3', src: null, width: 800, height: 1000 },
    { index: 3, kind: 'img', src: `${imgBase}/images/mp-c1-p4.png`, width: 800, height: 1200 },
  ];

  const mpCh1Html = renderHtmlShell({
    title: 'Martial Peak - Chapter 1',
    bodyContent: `
      <header class="toolbar">
        <img src="${imgBase}/images/ui-icon-32.png" width="32" height="32" alt="Menu Icon">
        <img src="${imgBase}/images/ui-btn-48.png" width="48" height="48" alt="Bookmark Button">
        <h1>Martial Peak Chapter 1</h1>
        <img class="tracker-pixel" src="${imgBase}/images/placeholder.gif" width="1" height="1" alt="">
      </header>
      <main class="reader-container">
        <img class="panel-item" src="${imgBase}/images/mp-c1-p1.png" alt="Page 1">
        <div class="below-fold-spacer"></div>
        <img class="panel-item" src="${imgBase}/images/placeholder.gif" data-src="${imgBase}/images/mp-c1-p2.png" alt="Page 2">
        <canvas class="panel-item" id="mp-c1-canvas-3" width="800" height="1000"></canvas>
        <img class="panel-item" data-lazy-src="${imgBase}/images/mp-c1-p4.png" alt="Page 4">
      </main>`,
    inlineScript: buildCanvasDrawScript('mp-c1-canvas-3', 'AZURE CLOUD SECT', 'OUTER PAVILION'),
  });

  const mpCh2Panels = [
    { index: 0, kind: 'img', src: `${imgBase}/images/mp-c2-p1.png`, width: 800, height: 1200 },
    { index: 1, kind: 'img', src: `${imgBase}/images/mp-c2-p2-hd.png`, width: 1200, height: 1600 },
    { index: 2, kind: 'img', src: `${imgBase}/images/mp-c2-p3.png`, width: 900, height: 1300 },
  ];

  const mpCh2Html = renderHtmlShell({
    title: 'Martial Peak - Chapter 2',
    bodyContent: `
      <header class="toolbar">
        <img src="${imgBase}/images/ui-icon-64.png" width="64" height="64" alt="Nav Icon">
        <h1>Martial Peak Chapter 2</h1>
      </header>
      <main class="reader-container">
        <img class="panel-item" data-original="${imgBase}/images/mp-c2-p1.png" alt="Page 1">
        <div class="below-fold-spacer"></div>
        <img class="panel-item" srcset="${imgBase}/images/mp-c2-p2-small.png 400w, ${imgBase}/images/mp-c2-p2-hd.png 1200w" src="${imgBase}/images/mp-c2-p2-small.png" alt="Page 2">
        <img class="panel-item" src="${imgBase}/images/mp-c2-p3.png" alt="Page 3">
      </main>`,
  });

  const fqCh1Panels = [
    { index: 0, kind: 'img', src: `${imgBase}/images/fq-c1-p1.png`, width: 800, height: 1100 },
    { index: 1, kind: 'img', src: `${imgBase}/images/fq-c1-p2.png`, width: 800, height: 1100 },
    { index: 2, kind: 'img', src: `${imgBase}/images/fq-c1-p3.png`, width: 800, height: 1200 },
    { index: 3, kind: 'canvas', id: 'fq-c1-canvas-4', src: null, width: 800, height: 1000 },
  ];

  const fqCh1Html = renderHtmlShell({
    title: 'Fantasy Quest - Chapter 1',
    bodyContent: `
      <header class="toolbar">
        <img src="${imgBase}/images/ui-icon-32.png" width="32" height="32" alt="Guild Icon">
        <h1>Fantasy Quest Chapter 1</h1>
      </header>
      <main class="reader-container">
        <img class="panel-item" src="${imgBase}/images/fq-c1-p1.png" alt="Page 1">
        <img class="panel-item" src="${imgBase}/images/fq-c1-p2.png" alt="Page 2">
        <div class="below-fold-spacer"></div>
        <img class="panel-item" src="${imgBase}/images/fq-c1-p3.png" alt="Page 3">
        <canvas class="panel-item" id="fq-c1-canvas-4" width="800" height="1000"></canvas>
      </main>`,
    inlineScript: buildCanvasDrawScript('fq-c1-canvas-4', 'ELVEN GUARD', 'HOLD THE GATE', {
      bg: '#e5efe8',
    }),
  });

  const edgeCh1Panels = [
    { index: 0, kind: 'img', src: `${imgBase}/images/edge-tall-webtoon.png`, width: 800, height: 3600 },
    { index: 1, kind: 'img', src: `${imgBase}/images/edge-hi-res-wide.png`, width: 1600, height: 1200 },
    { index: 2, kind: 'img', src: `${imgBase}/images/edge-lone-a-only.png`, width: 800, height: 900 },
  ];

  const edgeCh1Html = renderHtmlShell({
    title: 'Edge Cases - Chapter 1',
    bodyContent: `
      <header class="toolbar">
        <img src="${imgBase}/images/ui-btn-48.png" width="48" height="48" alt="Edge Icon">
        <h1>Edge Cases Chapter 1</h1>
      </header>
      <main class="reader-container">
        <img class="panel-item" data-url="${imgBase}/images/edge-tall-webtoon.png" alt="Tall Webtoon">
        <div class="below-fold-spacer"></div>
        <img class="panel-item" data-srcset="${imgBase}/images/edge-wide-low.png 600w, ${imgBase}/images/edge-hi-res-wide.png 1600w" alt="Wide Panel">
        <img class="panel-item" src="${imgBase}/images/edge-lone-a-only.png" alt="Lone A Panel">
      </main>`,
  });

  const pages = new Map([
    [
      '/series/martial-peak/chapter-1',
      {
        path: '/series/martial-peak/chapter-1',
        title: 'Martial Peak - Chapter 1',
        seriesPrefix: `${normBase}/series/martial-peak`,
        expectedPanelCount: mpCh1Panels.length,
        panels: mpCh1Panels,
        html: mpCh1Html,
      },
    ],
    [
      '/series/martial-peak/chapter-2',
      {
        path: '/series/martial-peak/chapter-2',
        title: 'Martial Peak - Chapter 2',
        seriesPrefix: `${normBase}/series/martial-peak`,
        expectedPanelCount: mpCh2Panels.length,
        panels: mpCh2Panels,
        html: mpCh2Html,
      },
    ],
    [
      '/series/fantasy-quest/chapter-1',
      {
        path: '/series/fantasy-quest/chapter-1',
        title: 'Fantasy Quest - Chapter 1',
        seriesPrefix: `${normBase}/series/fantasy-quest`,
        expectedPanelCount: fqCh1Panels.length,
        panels: fqCh1Panels,
        html: fqCh1Html,
      },
    ],
    [
      '/series/edge-cases/chapter-1',
      {
        path: '/series/edge-cases/chapter-1',
        title: 'Edge Cases - Chapter 1',
        seriesPrefix: `${normBase}/series/edge-cases`,
        expectedPanelCount: edgeCh1Panels.length,
        panels: edgeCh1Panels,
        html: edgeCh1Html,
      },
    ],
  ]);

  return { pages, assets };
}
