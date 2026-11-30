import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { chromium } from 'playwright';
import { parseSrcsetBestUrl, extractPanelsFromDocument } from '../../src/content/extractor.js';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createSolidPng(width, height, rgb = [240, 240, 240]) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
    }
  }

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const TINY_1X1_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

describe('M3 Extractor — Unit & Chromium Lazy-Load Extraction', () => {
  describe('parseSrcsetBestUrl', () => {
    it('picks highest width descriptor over lower width and x descriptors', () => {
      const url = parseSrcsetBestUrl(
        'https://cdn.site/p-400.jpg 400w, https://cdn.site/p-1200.jpg 1200w, https://cdn.site/p-800.jpg 800w',
      );
      assert.equal(url, 'https://cdn.site/p-1200.jpg');
    });

    it('picks highest density descriptor when only x descriptors are present', () => {
      const url = parseSrcsetBestUrl('https://cdn.site/a.png 1x, https://cdn.site/b.png 2.5x, https://cdn.site/c.png 2x');
      assert.equal(url, 'https://cdn.site/b.png');
    });

    it('preserves commas inside data: URIs and CDN parameter paths', () => {
      const data1x = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const data2x = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNkYPhfz8DAwMDAwAABAAX/AQYAAAAASUVORK5CYII=';
      assert.equal(parseSrcsetBestUrl(`${data1x} 1x, ${data2x} 2x`), data2x);

      const cdnUrl = parseSrcsetBestUrl(
        '/cdn-cgi/image/w=800,q=80/page1.png 800w, /cdn-cgi/image/w=1600,q=85/page1.png 1600w',
        { baseUrl: 'https://manga.example.com/ch1' },
      );
      assert.equal(cdnUrl, 'https://manga.example.com/cdn-cgi/image/w=1600,q=85/page1.png');
    });

    it('skips placeholder candidates inside srcset and returns null when none are valid', () => {
      assert.equal(
        parseSrcsetBestUrl('/assets/placeholder.gif 1600w, /panels/real-800.jpg 800w', {
          baseUrl: 'https://site.test/ch1',
        }),
        'https://site.test/panels/real-800.jpg',
      );
      assert.equal(parseSrcsetBestUrl('data:image/svg+xml,<svg></svg> 2x, /img/loading.gif 1x'), null);
    });
  });

  describe('extractPanelsFromDocument (Node Mock DOM & Self-Containment)', () => {
    it('resolves lazy-load priority, filters placeholders/icons, preserves unloaded & 1x1-placeholder lazy images, and handles tainted canvas', () => {
      function makeEl(tagName, attrs = {}, props = {}) {
        return {
          tagName,
          getAttribute(name) {
            return Object.hasOwn(attrs, name) ? attrs[name] : null;
          },
          ...props,
        };
      }

      const elements = [
        // 1. UI icon loaded 32x32 -> skip
        makeEl('IMG', { src: 'https://site.test/ui/icon.png' }, { naturalWidth: 32, naturalHeight: 32, currentSrc: 'https://site.test/ui/icon.png' }),
        // 2. Placeholder src + data-src with naturalWidth === 1 -> MUST KEEP!
        makeEl('IMG', { src: 'https://site.test/placeholder.gif', 'data-src': 'https://site.test/p1.png', alt: 'P1' }, { naturalWidth: 1, naturalHeight: 1, currentSrc: 'https://site.test/placeholder.gif' }),
        // 3. Unloaded data-lazy-src (naturalWidth === 0) -> MUST KEEP!
        makeEl('IMG', { 'data-lazy-src': '/ch1/p2.png', alt: 'P2' }, { naturalWidth: 0, naturalHeight: 0 }),
        // 4. data-original with placeholder in data-src -> data-original wins
        makeEl('IMG', { 'data-src': '/assets/loading.gif', 'data-original': '/ch1/p3.png' }, { naturalWidth: 0, naturalHeight: 0 }),
        // 5. data-url
        makeEl('IMG', { 'data-url': '/ch1/p4.png' }, { naturalWidth: 0, naturalHeight: 0 }),
        // 6. data-echo
        makeEl('IMG', { 'data-echo': '/ch1/p5.png' }, { naturalWidth: 0, naturalHeight: 0 }),
        // 7. data-srcset beats srcset and src
        makeEl('IMG', { 'data-srcset': '/ch1/p6-low.png 500w, /ch1/p6-hd.png 1400w', src: '/ch1/p6-low.png' }, { naturalWidth: 500, naturalHeight: 700, currentSrc: 'https://site.test/ch1/p6-low.png' }),
        // 8. Thin horizontal webtoon strip 800x100 -> KEEP
        makeEl('IMG', { src: 'https://site.test/ch1/strip.png' }, { naturalWidth: 800, naturalHeight: 100, currentSrc: 'https://site.test/ch1/strip.png' }),
        // 8b. Responsive percentage width="100%" height="100%" on unloaded lazy panel -> MUST KEEP!
        makeEl('IMG', { 'data-src': '/ch1/responsive.png', width: '100%', height: '100%' }, { naturalWidth: 0, naturalHeight: 0 }),
        // 9. Explicit width="48" height="48" unloaded -> skip
        makeEl('IMG', { 'data-src': '/ch1/badge.png', width: '48', height: '48' }, { naturalWidth: 0, naturalHeight: 0 }),
        // 10. Placeholders -> skip
        makeEl('IMG', { src: 'data:image/svg+xml,<svg/>' }, { naturalWidth: 500, naturalHeight: 500 }),
        makeEl('IMG', { src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }, { naturalWidth: 500, naturalHeight: 500 }),
        makeEl('IMG', { src: 'https://site.test/favicon.ico' }, { naturalWidth: 0, naturalHeight: 0 }),
        // 11. Duplicate of p1 -> skip
        makeEl('IMG', { 'data-src': 'https://site.test/p1.png' }, { naturalWidth: 0, naturalHeight: 0 }),
        // 12. Valid canvas
        makeEl('CANVAS', { id: 'c1' }, { width: 800, height: 1000, toDataURL: () => 'data:image/png;base64,VALIDCANVAS' }),
        // 13. Zero-size canvas -> skip
        makeEl('CANVAS', { id: 'c0' }, { width: 0, height: 0, toDataURL: () => 'data:image/png;base64,ZERO' }),
        // 14. Tiny canvas -> skip
        makeEl('CANVAS', { id: 'cTiny' }, { width: 64, height: 64, toDataURL: () => 'data:image/png;base64,TINY' }),
        // 15. Tainted canvas -> caught gracefully
        makeEl('CANVAS', { id: 'cTaint' }, { width: 800, height: 1000, toDataURL: () => { throw new Error('SecurityError: Tainted'); } }),
      ];

      const mockDoc = {
        baseURI: 'https://site.test/manga/ch1',
        querySelectorAll(selector) {
          assert.equal(selector, 'img, canvas');
          return elements;
        },
      };

      // Also verify self-containment via Function serialization (mimicking chrome.scripting.executeScript)
      const serializedFn = new Function(`return (${extractPanelsFromDocument.toString()});`)();
      const panels = serializedFn(mockDoc);

      assert.deepEqual(
        panels.map((p) => ({ index: p.index, kind: p.kind, src: p.src })),
        [
          { index: 0, kind: 'img', src: 'https://site.test/p1.png' },
          { index: 1, kind: 'img', src: 'https://site.test/ch1/p2.png' },
          { index: 2, kind: 'img', src: 'https://site.test/ch1/p3.png' },
          { index: 3, kind: 'img', src: 'https://site.test/ch1/p4.png' },
          { index: 4, kind: 'img', src: 'https://site.test/ch1/p5.png' },
          { index: 5, kind: 'img', src: 'https://site.test/ch1/p6-hd.png' },
          { index: 6, kind: 'img', src: 'https://site.test/ch1/strip.png' },
          { index: 7, kind: 'img', src: 'https://site.test/ch1/responsive.png' },
          { index: 8, kind: 'canvas', src: 'data:image/png;base64,VALIDCANVAS' },
        ],
      );
      assert.equal(panels[8].dataUrl, 'data:image/png;base64,VALIDCANVAS');
      assert.equal(panels[8].width, 800);
      assert.equal(panels[8].height, 1000);
    });
  });

  describe('Headless Chromium (chromium-1243) Unscrolled Fixture Extraction', () => {
    let server;
    let browser;
    let baseUrl;

    after(async () => {
      if (browser) await browser.close();
      if (server) await new Promise((resolve) => server.close(resolve));
    });

    it('extracts above-fold, below-fold lazy attributes, srcset HD, and canvas in DOM order with scrollY === 0', async () => {
      const png32 = createSolidPng(32, 32, [100, 100, 100]);
      const pngPanel = createSolidPng(800, 1200, [245, 245, 245]);

      server = http.createServer((req, res) => {
        if (req.url === '/page') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html>
            <html>
              <head><title>Lazy Manga</title></head>
              <body>
                <header>
                  <img src="/ui-32.png" width="32" height="32" alt="Menu">
                  <img src="/placeholder.gif" width="1" height="1" alt="Tracker">
                  <img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'></svg>" alt="Vector">
                </header>
                <main>
                  <img class="panel" src="/p1.png" alt="Panel 1">
                  <div style="height: 3000px;">Spacer</div>
                  <img class="panel" src="/placeholder.gif" data-src="/p2-lazy.png" alt="Panel 2">
                  <img class="panel" data-lazy-src="/p3-lazy.png" alt="Panel 3">
                  <img class="panel" data-original="/p4-orig.png" alt="Panel 4">
                  <img class="panel" srcset="/p5-400.png 400w, /p5-1200.png 1200w" src="/p5-400.png" alt="Panel 5">
                  <img class="panel" data-src="/p1.png" alt="Duplicate Panel 1">
                  <canvas id="c-panel" width="800" height="1000"></canvas>
                </main>
                <script>
                  const c = document.getElementById('c-panel');
                  const ctx = c.getContext('2d');
                  ctx.fillStyle = '#ffffff';
                  ctx.fillRect(0, 0, 800, 1000);
                  ctx.fillStyle = '#111111';
                  ctx.fillRect(100, 100, 600, 200);
                </script>
              </body>
            </html>`);
          return;
        }
        if (req.url === '/ui-32.png') {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(png32);
          return;
        }
        if (req.url === '/placeholder.gif') {
          res.writeHead(200, { 'Content-Type': 'image/gif' });
          res.end(TINY_1X1_GIF);
          return;
        }
        if (req.url?.endsWith('.png')) {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(pngPanel);
          return;
        }
        res.writeHead(404);
        res.end('Not found');
      });

      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;

      const exePath = chromium.executablePath();
      assert.ok(exePath.includes('chromium-1243'), `Expected chromium-1243, got ${exePath}`);

      browser = await chromium.launch({ channel: 'chromium', headless: true });
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.goto(`${baseUrl}/page`, { waitUntil: 'load' });

      const result = await page.evaluate((fnStr) => {
        const fn = new Function(`return (${fnStr});`)();
        return {
          scrollY: window.scrollY,
          panels: fn(document),
        };
      }, extractPanelsFromDocument.toString());

      assert.equal(result.scrollY, 0);
      assert.equal(result.panels.length, 6);
      assert.deepEqual(
        result.panels.map((p) => p.kind),
        ['img', 'img', 'img', 'img', 'img', 'canvas'],
      );
      assert.deepEqual(
        result.panels.slice(0, 5).map((p) => p.src),
        [
          `${baseUrl}/p1.png`,
          `${baseUrl}/p2-lazy.png`,
          `${baseUrl}/p3-lazy.png`,
          `${baseUrl}/p4-orig.png`,
          `${baseUrl}/p5-1200.png`,
        ],
      );
      assert.ok(result.panels[5].dataUrl.startsWith('data:image/png;base64,'));
      assert.equal(result.panels[5].width, 800);
      assert.equal(result.panels[5].height, 1000);
    });
  });
});
