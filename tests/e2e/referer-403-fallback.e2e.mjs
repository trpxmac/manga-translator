import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createLoneAPng } from './fixtures/pngBuilder.mjs';
import { launchExtensionContext } from './helpers/extensionRunner.mjs';
import { inspectRenderedPanel } from './helpers/canvasVerifier.mjs';

const PROJECT_ROOT = 'D:\\manga-translator';
const TEST_TIMEOUT_MS = 60000;

function listenServer(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeServer(server) {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => server.close(() => resolve()));
}

async function runReferer403Case({
  mode = 'chapter-referer',
  includeCorsOnImage = false,
} = {}) {
  const pngBuffer = createLoneAPng({
    width: 800,
    height: 1000,
    includeDialogue: true,
    dialogueText: 'REALITY QUEST CHAPTER 232',
  });

  const imageRequests = [];
  let chapterOrigin = '';
  let cdnBaseUrl = '';

  const cdnServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && reqUrl.pathname === '/cdn/panel-1.png') {
      const referer = req.headers.referer || '';
      const origin = req.headers.origin || '';
      const secFetchDest = req.headers['sec-fetch-dest'] || '';
      const secFetchMode = req.headers['sec-fetch-mode'] || '';
      const secFetchSite = req.headers['sec-fetch-site'] || '';
      const hasExtensionOrigin = origin.startsWith('chrome-extension://');

      const headers = {};
      if (includeCorsOnImage) {
        headers['Access-Control-Allow-Origin'] = '*';
      }
      if (mode === 'sec-fetch-dest-image' || mode === 'strict-img-fetch-metadata') {
        headers['Cache-Control'] = 'no-store';
      }

      let allowed = false;
      if (mode === 'chapter-referer') {
        allowed = Boolean(chapterOrigin) && referer.startsWith(chapterOrigin) && !hasExtensionOrigin;
      } else if (mode === 'no-referer') {
        allowed = referer === '' && origin === '';
      } else if (mode === 'image-origin-referer') {
        allowed = Boolean(cdnBaseUrl) && referer.startsWith(cdnBaseUrl) && !hasExtensionOrigin;
      } else if (mode === 'sec-fetch-dest-image') {
        allowed = secFetchDest === 'image' && !hasExtensionOrigin;
      } else if (mode === 'strict-img-fetch-metadata') {
        allowed =
          secFetchDest === 'image' &&
          secFetchMode === 'no-cors' &&
          secFetchSite === 'same-site' &&
          Boolean(chapterOrigin) &&
          referer.startsWith(chapterOrigin) &&
          !origin;
      }

      if (!allowed) {
        imageRequests.push({
          status: 403,
          referer,
          origin,
          secFetchDest,
          secFetchMode,
          secFetchSite,
        });
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
        res.end('Forbidden: hotlink/header check failed');
        return;
      }

      imageRequests.push({
        status: 200,
        referer,
        origin,
        secFetchDest,
        secFetchMode,
        secFetchSite,
      });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': String(pngBuffer.length),
        ...headers,
      });
      res.end(pngBuffer);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  cdnBaseUrl = await listenServer(cdnServer);

  const chapterServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && reqUrl.pathname === '/manga/reality-quest/chapter-232/') {
      const referrerMeta =
        mode === 'no-referer' ? '<meta name="referrer" content="no-referrer" />' : '';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
<head>
  <title>Reality Quest Chapter 232</title>
  ${referrerMeta}
</head>
<body>
  <main>
    <img src="${cdnBaseUrl}/cdn/panel-1.png" width="800" height="1000" alt="panel-1" />
  </main>
</body>
</html>`);
      return;
    }

    if (req.method === 'POST' && /^\/gemini\/v1beta\/models\/[^/:]+:generateContent$/.test(reqUrl.pathname)) {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const payload = {
          regions: [
            {
              box: [360, 140, 580, 860],
              type: 'dialogue',
              sourceText: 'REALITY QUEST CHAPTER 232',
              thaiText: 'เรียลลิตี้เควสต์ ตอนที่ 232',
              backgroundType: 'solid',
            },
          ],
          glossaryUpdates: [],
        };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify(payload) }],
                },
                finishReason: 'STOP',
              },
            ],
          }),
        );
      });
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  let ext = null;
  try {
    chapterOrigin = await listenServer(chapterServer);
    ext = await launchExtensionContext({ extensionDir: PROJECT_ROOT });

    const { sidePanelPage } = await ext.openChapterAndSidePanel(
      `${chapterOrigin}/manga/reality-quest/chapter-232/`,
    );

    await ext.configureSettings({
      provider: 'gemini',
      apiKey: 'test-403-key',
      baseUrl: `${chapterOrigin}/gemini`,
      model: 'gemini-2.5-flash',
      styleMode: 'general',
    });

    imageRequests.length = 0;
    await ext.triggerTranslate({ waitForIdle: true });

    const progress = await ext.getProgress();
    assert.equal(progress.current, 1);
    assert.equal(progress.total, 1);
    assert.equal(progress.percent, 100);

    const panel = await inspectRenderedPanel(sidePanelPage, '[data-panel-index="0"]');
    assert.equal(panel.found, true);
    assert.equal(panel.naturalWidth, 800);
    assert.equal(panel.naturalHeight, 1000);

    const cardText = await sidePanelPage.getAttribute('[data-panel-index="0"]', 'data-translated-text');
    assert.ok(cardText?.includes('เรียลลิตี้เควสต์'), `Expected translated Thai text, got: ${cardText}`);

    const succeeded = imageRequests.filter((r) => r.status === 200);
    assert.ok(succeeded.length >= 1, `Expected at least 1 200 OK CDN fetch, got ${JSON.stringify(imageRequests)}`);

    if (mode === 'chapter-referer') {
      assert.equal(imageRequests[0]?.status, 403, `Expected initial direct fetch to hit 403, got: ${JSON.stringify(imageRequests)}`);
      assert.ok(
        succeeded.some((r) => r.referer.startsWith(`${chapterOrigin}/manga/reality-quest/chapter-232`) && r.origin === ''),
        `Expected DNR Referer fetch with chapter URL and empty Origin, got: ${JSON.stringify(imageRequests)}`,
      );
    } else if (mode === 'no-referer') {
      assert.ok(
        succeeded.some((r) => r.referer === '' && r.origin === ''),
        `Expected no-referer fetch to succeed with empty Referer and Origin, got: ${JSON.stringify(imageRequests)}`,
      );
    } else if (mode === 'image-origin-referer') {
      assert.ok(
        succeeded.some((r) => r.referer.startsWith(cdnBaseUrl) && r.origin === ''),
        `Expected image-origin Referer fetch to succeed, got: ${JSON.stringify(imageRequests)}`,
      );
    } else if (mode === 'sec-fetch-dest-image') {
      assert.ok(
        succeeded.some((r) => r.secFetchDest === 'image'),
        `Expected Sec-Fetch-Dest: image probe to succeed, got: ${JSON.stringify(imageRequests)}`,
      );
    } else if (mode === 'strict-img-fetch-metadata') {
      assert.ok(
        succeeded.some(
          (r) =>
            r.secFetchDest === 'image' &&
            r.secFetchMode === 'no-cors' &&
            r.secFetchSite === 'same-site' &&
            r.referer.startsWith(chapterOrigin) &&
            r.origin === '',
        ),
        `Expected strict Fetch Metadata match, got: ${JSON.stringify(imageRequests)}`,
      );
    }
  } finally {
    await ext?.close().catch(() => {});
    await closeServer(chapterServer);
    await closeServer(cdnServer);
  }
}

describe('Hotlink / Referer-protected HTTP 403 Image Fallback', () => {
  it(
    'fetches and translates 403 Referer-protected CDN image (with CORS header)',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      await runReferer403Case({ mode: 'chapter-referer', includeCorsOnImage: true });
    },
  );

  it(
    'fetches and translates 403 Referer-protected CDN image (without CORS header)',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      await runReferer403Case({ mode: 'chapter-referer', includeCorsOnImage: false });
    },
  );

  it(
    'fetches and translates 403 no-referer aggregator CDN image (rejects any Referer/Origin)',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      await runReferer403Case({ mode: 'no-referer', includeCorsOnImage: false });
    },
  );

  it(
    'fetches and translates 403 image-origin-referer CDN image (requires image own origin as Referer)',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      await runReferer403Case({ mode: 'image-origin-referer', includeCorsOnImage: false });
    },
  );

  it(
    'fetches and translates 403 Sec-Fetch-Dest: image strict CDN image (no CORS header)',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      await runReferer403Case({ mode: 'sec-fetch-dest-image', includeCorsOnImage: false });
    },
  );

  it(
    'fetches and translates 403 strict Fetch Metadata CDN image (Sec-Fetch-Dest: image, Sec-Fetch-Mode: no-cors, Sec-Fetch-Site: same-site)',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      await runReferer403Case({ mode: 'strict-img-fetch-metadata', includeCorsOnImage: false });
    },
  );
});
