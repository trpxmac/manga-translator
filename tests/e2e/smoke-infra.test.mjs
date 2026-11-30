import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  encodeRgbaPng,
  createSolidPng,
  createSolidBubblePng,
  createGradientArtPng,
  createTallWebtoonPng,
  createLoneAPng,
  createSfxPng,
  createMinimalGifBuffer,
  createInvalidImageBuffer,
  parsePngDimensions,
  parseJpegDimensions,
} from './fixtures/pngBuilder.mjs';
import { buildChapterFixtures } from './fixtures/chapters.mjs';
import { startMockServer } from './helpers/mockServer.mjs';
import {
  loadPlaywright,
  resolveChromiumExecutable,
  resolveSidePanelPath,
  launchExtensionContext,
} from './helpers/extensionRunner.mjs';
import { sampleBoxPerimeterAndInterior } from './helpers/canvasVerifier.mjs';
import {
  assertWuxiaRegister,
  assertNoStrayLetterTranslation,
  assertApiResizedJpeg,
  assertFullResolutionRender,
  assertThaiProgressFormat,
  assertHasThaiText,
  assertToneMarksIntact,
  assertZeroRepeatAiCalls,
} from './helpers/assertions.mjs';

function buildSyntheticJpegHeader({ width, height, sofMarker = 0xc0, withApp0 = true, withDqt = true }) {
  const parts = [Buffer.from([0xff, 0xd8])]; // SOI
  if (withApp0) {
    // APP0 JFIF (length 16)
    parts.push(
      Buffer.from([
        0xff, 0xe0, 0x00, 0x10,
        0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
        0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
      ]),
    );
  }
  if (withDqt) {
    // Minimal DQT segment (length 6)
    parts.push(Buffer.from([0xff, 0xdb, 0x00, 0x06, 0x00, 0x01, 0x02, 0x03]));
  }
  // SOFn segment: length = 11 (2 len + 1 precision + 2 H + 2 W + 1 comp + 3 comp spec)
  const sof = Buffer.alloc(13);
  sof[0] = 0xff;
  sof[1] = sofMarker;
  sof.writeUInt16BE(11, 2);
  sof[4] = 8; // 8-bit precision
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 1; // 1 component
  sof[10] = 1;
  sof[11] = 0x11;
  sof[12] = 0;
  parts.push(sof);
  parts.push(Buffer.from([0xff, 0xd9])); // EOI
  return Buffer.concat(parts);
}

function makeSolidBubbleBuffer(width, height, boxNorm, { clipTop = false } = {}) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 255;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = 255;
  }
  const x0 = Math.round((boxNorm[1] / 1000) * width);
  const y0 = Math.round((boxNorm[0] / 1000) * height);
  const x1 = Math.round((boxNorm[3] / 1000) * width);
  const y1 = Math.round((boxNorm[2] / 1000) * height);

  // Dark text ink inside the box (well clear of 1px border unless clipTop is true)
  const inkY0 = clipTop ? y0 : y0 + 16;
  const inkY1 = clipTop ? y0 + 12 : y1 - 16;
  for (let y = inkY0; y < inkY1; y++) {
    for (let x = x0 + 20; x < x1 - 20; x += 4) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 20;
      rgba[idx + 1] = 20;
      rgba[idx + 2] = 25;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function makeGradientBuffer(width, height, boxNorm, mode = 'smooth-clean') {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const top = [28, 42, 78];
  const bottom = [178, 122, 158];

  for (let y = 0; y < height; y++) {
    const t = y / Math.max(1, height - 1);
    const r = Math.round(top[0] * (1 - t) + bottom[0] * t);
    const g = Math.round(top[1] * (1 - t) + bottom[1] * t);
    const b = Math.round(top[2] * (1 - t) + bottom[2] * t);
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }

  const x0 = Math.round((boxNorm[1] / 1000) * width);
  const y0 = Math.round((boxNorm[0] / 1000) * height);
  const x1 = Math.round((boxNorm[3] / 1000) * width);
  const y1 = Math.round((boxNorm[2] / 1000) * height);

  if (mode === 'hard-flat-rect') {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 105;
        rgba[idx + 1] = 85;
        rgba[idx + 2] = 118;
        rgba[idx + 3] = 255;
      }
    }
  }

  // Draw bright crisp text inside the box (leaving >= 14px margin from border)
  for (let y = y0 + 16; y < y1 - 16; y++) {
    for (let x = x0 + 20; x < x1 - 20; x += 5) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 255;
      rgba[idx + 1] = 255;
      rgba[idx + 2] = 255;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function decodePngFilter0Rgba(pngBuf) {
  const { width, height } = parsePngDimensions(pngBuf);
  let off = 8;
  const idatChunks = [];
  while (off < pngBuf.length) {
    const len = pngBuf.readUInt32BE(off);
    const type = pngBuf.subarray(off + 4, off + 8).toString('ascii');
    if (type === 'IDAT') {
      idatChunks.push(pngBuf.subarray(off + 8, off + 8 + len));
    }
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const rowBytes = width * 4;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + rowBytes);
    assert.equal(raw[rowStart], 0, 'Expected PNG filter type 0');
    rgba.set(raw.subarray(rowStart + 1, rowStart + 1 + rowBytes), y * rowBytes);
  }
  return { width, height, rgba };
}

describe('E2E-1 Infra Smoke Suite', () => {
  describe('1. pngBuilder.mjs', () => {
    it('encodes valid PNGs and parses exact dimensions for solid bubble, gradient, tall webtoon, lone A, and SFX', () => {
      const solidBuf = createSolidBubblePng({ width: 1400, height: 1800, text: 'SENIOR BROTHER YANG KAI!' });
      assert.equal(solidBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.deepEqual(parsePngDimensions(solidBuf), { width: 1400, height: 1800 });

      const gradA = createGradientArtPng({ width: 800, height: 1200, seed: 42 });
      const gradB = createGradientArtPng({ width: 800, height: 1200, seed: 42 });
      assert.deepEqual(parsePngDimensions(gradA), { width: 800, height: 1200 });
      assert.equal(Buffer.compare(gradA, gradB), 0);

      const tall = createTallWebtoonPng({ width: 800, height: 3600 });
      assert.deepEqual(parsePngDimensions(tall), { width: 800, height: 3600 });

      const loneA = createLoneAPng({ width: 800, height: 1000, includeDialogue: true });
      assert.deepEqual(parsePngDimensions(loneA), { width: 800, height: 1000 });

      const sfx = createSfxPng({ width: 800, height: 1000 });
      assert.deepEqual(parsePngDimensions(sfx), { width: 800, height: 1000 });

      const tiny = createSolidPng({ width: 32, height: 32, color: '#336699' });
      assert.deepEqual(parsePngDimensions(tiny), { width: 32, height: 32 });
    });

    it('creates valid 1x1 GIF and invalid image buffer, and rejects corrupted headers', () => {
      const gif = createMinimalGifBuffer();
      assert.equal(gif.subarray(0, 6).toString('ascii'), 'GIF89a');
      assert.equal(gif.length, 43);

      const bad = createInvalidImageBuffer();
      assert.throws(() => parsePngDimensions(bad));
      assert.throws(() => parseJpegDimensions(bad));
      assert.throws(() => encodeRgbaPng(10, 10, Buffer.alloc(10)));
    });

    it('parses baseline SOF0 and progressive SOF2 JPEG dimensions accurately', () => {
      const baseline = buildSyntheticJpegHeader({ width: 1000, height: 1286, sofMarker: 0xc0 });
      assert.deepEqual(parseJpegDimensions(baseline), { width: 1000, height: 1286 });

      const progressive = buildSyntheticJpegHeader({ width: 800, height: 3600, sofMarker: 0xc2 });
      assert.deepEqual(parseJpegDimensions(progressive), { width: 800, height: 3600 });

      // Truncated JPEG without SOF must throw
      assert.throws(() => parseJpegDimensions(Buffer.from([0xff, 0xd8, 0xff, 0xd9])));
    });

    it('handles odd 0xFF fill bytes after SOS before SOF2 marker (0xFF 0xFF 0xC2)', () => {
      const sof = Buffer.alloc(13);
      sof[0] = 0xff;
      sof[1] = 0xc2;
      sof.writeUInt16BE(11, 2);
      sof[4] = 8;
      sof.writeUInt16BE(1420, 5);
      sof.writeUInt16BE(980, 7);
      sof[9] = 1;
      sof[10] = 1;
      sof[11] = 0x11;
      sof[12] = 0;

      const jpegWithOddFill = Buffer.concat([
        Buffer.from([0xff, 0xd8]), // SOI
        Buffer.from([0xff, 0xda, 0x00, 0x04, 0x00, 0x00]), // SOS
        Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]), // entropy data + stuffed FF 00
        Buffer.from([0xff]), // odd fill 0xFF before SOF2 (creates 0xFF 0xFF 0xC2)
        sof,
        Buffer.from([0xff, 0xd9]), // EOI
      ]);

      assert.deepEqual(parseJpegDimensions(jpegWithOddFill), { width: 980, height: 1420 });
    });
  });

  describe('2. chapters.mjs', () => {
    it('builds all 4 chapter pages with expected lazy-load attributes, canvas panels, noise icons, and lazy assets', () => {
      const { pages, assets } = buildChapterFixtures('http://127.0.0.1:4321/');
      assert.equal(pages.size, 4);

      const mp1 = pages.get('/series/martial-peak/chapter-1');
      assert.ok(mp1);
      assert.equal(mp1.seriesPrefix, 'http://127.0.0.1:4321/series/martial-peak');
      assert.equal(mp1.expectedPanelCount, 4);
      assert.match(mp1.html, /data-src="http:\/\/127\.0\.0\.1:4321\/images\/mp-c1-p2\.png"/);
      assert.match(mp1.html, /data-lazy-src="http:\/\/127\.0\.0\.1:4321\/images\/mp-c1-p4\.png"/);
      assert.match(mp1.html, /<canvas[^>]+id="mp-c1-canvas-3"/);
      assert.match(mp1.html, /ui-icon-32\.png/);
      assert.match(mp1.html, /placeholder\.gif/);

      const mp2 = pages.get('/series/martial-peak/chapter-2');
      assert.ok(mp2);
      assert.equal(mp2.seriesPrefix, mp1.seriesPrefix);
      assert.equal(mp2.expectedPanelCount, 3);
      assert.match(mp2.html, /data-original="http:\/\/127\.0\.0\.1:4321\/images\/mp-c2-p1\.png"/);
      assert.match(mp2.html, /srcset="[^"]*mp-c2-p2-hd\.png 1200w"/);

      const fq1 = pages.get('/series/fantasy-quest/chapter-1');
      assert.ok(fq1);
      assert.equal(fq1.expectedPanelCount, 4);
      assert.match(fq1.html, /<canvas[^>]+id="fq-c1-canvas-4"/);

      const edge1 = pages.get('/series/edge-cases/chapter-1');
      assert.ok(edge1);
      assert.equal(edge1.expectedPanelCount, 3);
      assert.match(edge1.html, /data-url="http:\/\/127\.0\.0\.1:4321\/images\/edge-tall-webtoon\.png"/);
      assert.match(edge1.html, /data-srcset="[^"]*edge-hi-res-wide\.png 1600w"/);

      assert.ok(assets.has('/images/tall-1600x5000.png'));
      assert.ok(assets.has('/images/broken.png'));
      const brokenBuf = assets.get('/images/broken.png').buffer;
      assert.throws(() => parsePngDimensions(brokenBuf));
    });
  });

  describe('3. mockServer.mjs', () => {
    it('serves chapter HTML, non-CORS images by default, CORS when enabled, and records full telemetry across Gemini/Claude/OpenAI', async () => {
      const srv = await startMockServer();
      try {
        // HTML chapter check
        const htmlRes = await fetch(`${srv.baseUrl}/series/martial-peak/chapter-1`);
        assert.equal(htmlRes.status, 200);
        assert.match(htmlRes.headers.get('content-type'), /text\/html/);
        const htmlText = await htmlRes.text();
        assert.match(htmlText, /Martial Peak Chapter 1/);

        // Image non-CORS default check
        const imgRes = await fetch(`${srv.baseUrl}/images/mp-c1-p1.png`);
        assert.equal(imgRes.status, 200);
        assert.equal(imgRes.headers.get('access-control-allow-origin'), null);
        const imgBuf = Buffer.from(await imgRes.arrayBuffer());
        assert.deepEqual(parsePngDimensions(imgBuf), { width: 1400, height: 1800 });

        // Image CORS toggle & statusMap check
        srv.setImageBehavior({ cors: true, statusMap: { '/images/mp-c1-p4.png': 503 } });
        const corsImgRes = await fetch(`${srv.baseUrl}/images/mp-c1-p2.png`);
        assert.equal(corsImgRes.headers.get('access-control-allow-origin'), '*');
        const errImgRes = await fetch(`${srv.baseUrl}/images/mp-c1-p4.png`);
        assert.equal(errImgRes.status, 503);
        srv.setImageBehavior(null);

        const jpegB64 = buildSyntheticJpegHeader({ width: 1000, height: 1286 }).toString('base64');

        // Gemini call
        const gemRes = await fetch(
          `${srv.baseUrl}/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=test-gem-key`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: 'โหมดกำลังภายใน ใช้ ข้า เจ้า ท่าน ศิษย์พี่' }] },
              contents: [
                {
                  role: 'user',
                  parts: [
                    { text: 'Translate this panel' },
                    { inlineData: { mimeType: 'image/jpeg', data: jpegB64 } },
                  ],
                },
              ],
              generationConfig: { responseMimeType: 'application/json' },
            }),
          },
        );
        assert.equal(gemRes.status, 200);
        const gemJson = await gemRes.json();
        const gemParsed = JSON.parse(gemJson.candidates[0].content.parts[0].text);
        assertWuxiaRegister(gemParsed.regions[0].thaiText);

        // Claude call
        const claudeRes = await fetch(`${srv.baseUrl}/claude/v1/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': 'test-claude-key',
          },
          body: JSON.stringify({
            model: 'claude-3-5-sonnet-latest',
            system: 'โหมดแฟนตาซี',
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'Translate fantasy comic' },
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: 'image/jpeg', data: jpegB64 },
                  },
                ],
              },
            ],
          }),
        });
        assert.equal(claudeRes.status, 200);
        const claudeJson = await claudeRes.json();
        assert.equal(claudeJson.type, 'message');
        assert.ok(JSON.parse(claudeJson.content[0].text).regions.length >= 2);

        // OpenAI call
        const oaiRes = await fetch(`${srv.baseUrl}/openai/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-oai-key',
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: 'โหมดทั่วไป' },
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'Translate general comic' },
                  { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpegB64}` } },
                ],
              },
            ],
          }),
        });
        assert.equal(oaiRes.status, 200);
        const oaiJson = await oaiRes.json();
        assert.equal(oaiJson.object, 'chat.completion');

        const tel = srv.getTelemetry();
        assert.equal(tel.counts.gemini, 1);
        assert.equal(tel.counts.claude, 1);
        assert.equal(tel.counts.openai, 1);
        assert.equal(tel.counts.totalAiCalls, 3);
        assert.equal(tel.counts.pageRequests, 1);
        assert.equal(tel.counts.imageRequests, 3);

        for (const call of tel.calls) {
          assert.equal(call.imageMimeType, 'image/jpeg');
          assert.equal(call.imageWidth, 1000);
          assert.equal(call.imageHeight, 1286);
          assert.ok(call.imageByteLength > 0);
        }
        assert.equal(tel.calls[0].hasResponseFormat, true);
        assert.equal(tel.calls[1].hasResponseFormat, false);
        assert.equal(tel.calls[2].hasResponseFormat, true);

        srv.resetTelemetry();
        assert.equal(srv.getTelemetry().counts.totalAiCalls, 0);
      } finally {
        await srv.close();
      }
    });

    it('supports 400 response_format fallback, 429 retry, FIFO queue, and AbortController cleanup on slow responses', async () => {
      const srv = await startMockServer();
      try {
        // 1. OpenAI 400 response_format scenario
        srv.setScenario('openai-400-response-format');
        const badRes = await fetch(`${srv.baseUrl}/openai/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            response_format: { type: 'json_object' },
            messages: [{ role: 'user', content: 'hi' }],
          }),
        });
        assert.equal(badRes.status, 400);

        const retryRes = await fetch(`${srv.baseUrl}/openai/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            messages: [{ role: 'user', content: 'hi' }],
          }),
        });
        assert.equal(retryRes.status, 200);

        // 2. Rate-limit 429 scenario
        srv.setScenario('rate-limit-429');
        const r429 = await fetch(`${srv.baseUrl}/claude/v1/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'claude', messages: [{ role: 'user', content: 'hi' }] }),
        });
        assert.equal(r429.status, 429);
        assert.equal(r429.headers.get('retry-after'), '0');

        const r200 = await fetch(`${srv.baseUrl}/claude/v1/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'claude', messages: [{ role: 'user', content: 'hi' }] }),
        });
        assert.equal(r200.status, 200);

        // 3. FIFO queueProviderResponse
        srv.setScenario('default');
        srv.queueProviderResponse([
          {
            provider: 'gemini',
            payload: { regions: [{ box: [0, 0, 100, 100], type: 'dialogue', sourceText: 'FIRST', thaiText: 'หนึ่ง', backgroundType: 'solid' }], glossaryUpdates: [] },
          },
          {
            provider: 'gemini',
            payload: { regions: [{ box: [0, 0, 100, 100], type: 'dialogue', sourceText: 'SECOND', thaiText: 'สอง', backgroundType: 'solid' }], glossaryUpdates: [] },
          },
        ]);
        const q1 = await (await fetch(`${srv.baseUrl}/gemini/v1beta/models/g:generateContent`, {
          method: 'POST',
          body: JSON.stringify({ contents: [{ parts: [{ text: '1' }] }] }),
        })).json();
        const q2 = await (await fetch(`${srv.baseUrl}/gemini/v1beta/models/g:generateContent`, {
          method: 'POST',
          body: JSON.stringify({ contents: [{ parts: [{ text: '2' }] }] }),
        })).json();
        assert.equal(JSON.parse(q1.candidates[0].content.parts[0].text).regions[0].thaiText, 'หนึ่ง');
        assert.equal(JSON.parse(q2.candidates[0].content.parts[0].text).regions[0].thaiText, 'สอง');

        // 4. Slow response + AbortController safety
        srv.setScenario({ name: 'slow', delayMs: 2000 });
        const ac = new AbortController();
        setTimeout(() => ac.abort(), 50);
        await assert.rejects(
          fetch(`${srv.baseUrl}/openai/chat/completions`, {
            method: 'POST',
            signal: ac.signal,
            body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'abort me' }] }),
          }),
          (err) => err.name === 'AbortError',
        );
      } finally {
        await srv.close();
      }
    });
  });

  describe('4. canvasVerifier.mjs pixel math', () => {
    it('classifies uniform solid fill with text ink and zero border clipping', () => {
      const box = [200, 200, 600, 800];
      const rgba = makeSolidBubbleBuffer(200, 200, box, { clipTop: false });
      const res = sampleBoxPerimeterAndInterior(rgba, 200, 200, box);

      assert.equal(res.isUniformSolidFill, true);
      assert.equal(res.hasHardFlatRectangleArtifact, false);
      assert.equal(res.textInk.hasTextInk, true);
      assert.equal(res.clipping.hasBorderClipping, false);
    });

    it('classifies smooth gradient clean vs hard flat rectangle artifact', () => {
      const box = [200, 150, 700, 850];
      const smoothRgba = makeGradientBuffer(200, 200, box, 'smooth-clean');
      const smoothRes = sampleBoxPerimeterAndInterior(smoothRgba, 200, 200, box);

      assert.equal(smoothRes.hasSmoothGradientClean, true);
      assert.equal(smoothRes.hasHardFlatRectangleArtifact, false);
      assert.equal(smoothRes.isUniformSolidFill, false);
      assert.equal(smoothRes.textInk.hasTextInk, true);
      assert.equal(smoothRes.clipping.hasBorderClipping, false);

      const flatRgba = makeGradientBuffer(200, 200, box, 'hard-flat-rect');
      const flatRes = sampleBoxPerimeterAndInterior(flatRgba, 200, 200, box);

      assert.equal(flatRes.hasHardFlatRectangleArtifact, true);
      assert.equal(flatRes.hasSmoothGradientClean, false);
      assert.equal(flatRes.clipping.hasBorderClipping, false);
    });

    it('detects 1px border clipping and handles edge-touching boxes and invalid inputs', () => {
      const box = [200, 200, 600, 800];
      const clippedRgba = makeSolidBubbleBuffer(200, 200, box, { clipTop: true });
      const clippedRes = sampleBoxPerimeterAndInterior(clippedRgba, 200, 200, box);

      assert.ok(clippedRes.clipping.topEdgeInkCount > 0);
      assert.equal(clippedRes.clipping.hasBorderClipping, true);

      // Edge-touching box should not throw
      const edgeRes = sampleBoxPerimeterAndInterior(clippedRgba, 200, 200, [0, 0, 200, 200]);
      assert.equal(edgeRes.boxPixels.x0, 0);
      assert.equal(edgeRes.boxPixels.y0, 0);

      // Invalid input checks
      assert.throws(() => sampleBoxPerimeterAndInterior(new Uint8ClampedArray(10), 100, 100, box), RangeError);
      assert.throws(() => sampleBoxPerimeterAndInterior(clippedRgba, 0, 200, box), RangeError);
      assert.throws(() => sampleBoxPerimeterAndInterior(clippedRgba, 200, 200, [500, 100, 400, 200]), RangeError);
    });

    it('reports zero border clipping on decoded createGradientArtPng (halo+mist) and createSolidBubblePng fixtures', () => {
      const box = [250, 150, 450, 850];
      const gradientCases = [
        createGradientArtPng({ width: 800, height: 1200, text: 'THIS SWORD TECHNIQUE...' }),
        createGradientArtPng({ width: 900, height: 1300, text: 'THE ELDER SPOKE' }),
        createGradientArtPng({
          width: 800,
          height: 1200,
          topColor: [20, 62, 54, 255],
          bottomColor: [112, 168, 128, 255],
          text: 'ANCIENT FOREST SPIRIT',
        }),
      ];

      for (const pngBuf of gradientCases) {
        const { width, height, rgba } = decodePngFilter0Rgba(pngBuf);
        const res = sampleBoxPerimeterAndInterior(rgba, width, height, box);
        assert.equal(res.hasSmoothGradientClean, true);
        assert.equal(res.hasHardFlatRectangleArtifact, false);
        assert.equal(res.textInk.hasTextInk, true);
        assert.equal(res.clipping.hasBorderClipping, false);
      }

      const solidBuf = createSolidBubblePng({
        width: 1400,
        height: 1800,
        text: 'SENIOR BROTHER YANG KAI!',
        textScale: 4,
      });
      const solidDecoded = decodePngFilter0Rgba(solidBuf);
      const solidRes = sampleBoxPerimeterAndInterior(
        solidDecoded.rgba,
        solidDecoded.width,
        solidDecoded.height,
        [100, 120, 320, 880],
      );
      assert.equal(solidRes.isUniformSolidFill, true);
      assert.equal(solidRes.textInk.hasTextInk, true);
      assert.equal(solidRes.clipping.hasBorderClipping, false);

      // Genuine ink clipping on gradient art 1px border must still be caught
      const { width, height, rgba: clippedGrad } = decodePngFilter0Rgba(gradientCases[0]);
      const x0 = Math.round((box[1] / 1000) * width);
      const x1 = Math.round((box[3] / 1000) * width);
      const y0 = Math.round((box[0] / 1000) * height);
      for (let px = x0 + 40; px < x0 + 60 && px < x1; px++) {
        const idx = (y0 * width + px) * 4;
        clippedGrad[idx] = 255;
        clippedGrad[idx + 1] = 255;
        clippedGrad[idx + 2] = 255;
      }
      const clippedGradRes = sampleBoxPerimeterAndInterior(clippedGrad, width, height, box);
      assert.ok(clippedGradRes.clipping.topEdgeInkCount >= 20);
      assert.equal(clippedGradRes.clipping.hasBorderClipping, true);
    });
  });

  describe('5. assertions.mjs', () => {
    it('validates Wuxia register while allowing honorific compounds and rejecting modern polite forms', () => {
      assertWuxiaRegister('ศิษย์พี่หยางไค! ข้าคารวะท่านผู้อาวุโสและคุณชาย');
      assertWuxiaRegister('ข้าได้คะแนนสูงสุด');
      assertWuxiaRegister('ศิษย์พี่ผมขาวของข้าไม่เคยคะนอง');
      assert.throws(() => assertWuxiaRegister('สวัสดีครับ รอด้วยนะ'));
      assert.throws(() => assertWuxiaRegister('ข้ารอคุณอยู่ที่นี่'));
      assert.throws(() => assertWuxiaRegister('รอด้วยค่ะ'));
      assert.throws(() => assertWuxiaRegister('เจ้าเป็นอะไรคะ'));
      assert.throws(() => assertWuxiaRegister('เจ้าเป็นอะไรคะ?'));
      assert.throws(() => assertWuxiaRegister('ผมชื่อหยางไค ข้าขอคารวะ'));
      assert.throws(() => assertWuxiaRegister('ดิฉันขอตัวก่อนนะท่าน'));
    });

    it('rejects stray single-letter "A" / "เอ" translations without false positives on valid Thai words', () => {
      assertNoStrayLetterTranslation(['เกมนี้สนุกมาก', 'เธอไปไหนมา', 'ทำเองได้เลย']);
      assertNoStrayLetterTranslation([
        { sourceText: 'WAIT FOR ME', thaiText: 'รอข้าด้วย' },
      ]);
      assert.throws(() => assertNoStrayLetterTranslation('เอ'));
      assert.throws(() => assertNoStrayLetterTranslation('นี่คือ เอ ที่เหลือ'));
      assert.throws(() =>
        assertNoStrayLetterTranslation([{ sourceText: 'A', thaiText: 'เอ' }]),
      );
    });

    it('validates resized JPEG dimensions, full-res render, Thai progress, tone marks, and zero repeat AI calls', () => {
      assertApiResizedJpeg({
        width: 1000,
        height: 1286,
        mimeType: 'image/jpeg',
        origWidth: 1400,
        origHeight: 1800,
      });
      assert.throws(() =>
        assertApiResizedJpeg({
          width: 1400,
          height: 1800,
          mimeType: 'image/jpeg',
          origWidth: 1400,
          origHeight: 1800,
        }),
      );

      assertFullResolutionRender({ actualWidth: 1400, actualHeight: 1800, origWidth: 1400, origHeight: 1800 });
      assert.throws(() =>
        assertFullResolutionRender({ actualWidth: 1000, actualHeight: 1286, origWidth: 1400, origHeight: 1800 }),
      );

      const prog = assertThaiProgressFormat('38 / 157 รูป 24%', { current: 38, total: 157, percent: 24 });
      assert.deepEqual(prog, { current: 38, total: 157, percent: 24 });
      assert.throws(() => assertThaiProgressFormat('38 of 157 pages'));

      assertHasThaiText('แปลสำเร็จ');
      assertToneMarksIntact('ก็ที่ผู้พี่ข้าดื่มน้ำ', ['ก็', 'ที่', 'ผู้', 'พี่', 'ข้า', 'น้ำ']);
      assert.throws(() => assertToneMarksIntact('ก็ที่ผู้', ['น้ำ']));

      assertZeroRepeatAiCalls(4, 4);
      assert.throws(() => assertZeroRepeatAiCalls(4, 5));
    });
  });

  describe('6. extensionRunner.mjs', () => {
    it('exports loadPlaywright, resolveChromiumExecutable, resolveSidePanelPath, and launchExtensionContext', () => {
      assert.equal(typeof loadPlaywright, 'function');
      assert.equal(typeof resolveChromiumExecutable, 'function');
      assert.equal(typeof resolveSidePanelPath, 'function');
      assert.equal(typeof launchExtensionContext, 'function');

      assert.equal(resolveSidePanelPath('D:\\manga-translator'), 'src/sidepanel/sidepanel.html');
      assert.equal(
        resolveSidePanelPath('D:\\manga-translator', { sidePanelPath: '/custom/panel.html' }),
        'custom/panel.html',
      );
    });

    it('prefers highest-revision full chrome.exe and excludes chromium_headless_shell', () => {
      const mockLocalAppData = 'C:\\MockAppData\\Local';
      const expected1243 = path.join(
        mockLocalAppData,
        'ms-playwright',
        'chromium-1243',
        'chrome-win64',
        'chrome.exe',
      );
      const old1200 = path.join(
        mockLocalAppData,
        'ms-playwright',
        'chromium-1200',
        'chrome-win64',
        'chrome.exe',
      );
      const headlessExe = path.join(
        mockLocalAppData,
        'ms-playwright',
        'chromium_headless_shell-1243',
        'chrome-headless-shell-win64',
        'chrome-headless-shell.exe',
      );

      const resolved = resolveChromiumExecutable({
        localAppData: mockLocalAppData,
        platform: 'win32',
        env: {},
        readdirSync: () => [
          { name: 'chromium_headless_shell-1243' },
          { name: 'chromium-1200' },
          { name: 'chromium-1243' },
        ],
        existsSync: (p) => p === expected1243 || p === old1200 || p === headlessExe,
      });
      assert.equal(resolved, expected1243);

      // Returns null when only headless shell exists (even if playwrightChromium suggests headless shell)
      const onlyHeadless = resolveChromiumExecutable({
        localAppData: mockLocalAppData,
        platform: 'win32',
        env: {},
        readdirSync: () => [{ name: 'chromium_headless_shell-1243' }],
        existsSync: (p) => p === headlessExe,
        playwrightChromium: { executablePath: () => headlessExe },
      });
      assert.equal(onlyHeadless, null);

      // Real host check: if ms-playwright exists on this Windows host, ensure it never picks headless shell
      const hostResolved = resolveChromiumExecutable();
      if (process.env.LOCALAPPDATA && fs.existsSync(path.join(process.env.LOCALAPPDATA, 'ms-playwright'))) {
        assert.ok(hostResolved, 'Expected host ms-playwright Chromium executable to resolve');
        assert.doesNotMatch(hostResolved, /headless[-_]shell/i);
        assert.ok(fs.existsSync(hostResolved));
      }
    });

    it('provides clear error when Playwright is missing and validates manifest presence on launch', async () => {
      await assert.rejects(
        loadPlaywright({
          importFn: async () => {
            throw new Error('MODULE_NOT_FOUND');
          },
          envModulePath: '',
        }),
        /Playwright is not installed\. Run "npm install --save-dev playwright"/,
      );

      const fakePw = { chromium: { launchPersistentContext: async () => ({}) } };
      const loaded = await loadPlaywright({
        importFn: async (spec) => {
          if (spec === 'playwright') return fakePw;
          throw new Error('not found');
        },
      });
      assert.equal(loaded, fakePw);

      await assert.rejects(
        launchExtensionContext({ extensionDir: 'D:\\manga-translator\\nonexistent-ext-dir-xyz' }),
        /Extension directory does not exist/,
      );
    });

    it('openChapterAndSidePanel & reopenSidePanel resolve manifest side_panel URL, bring chapterPage to front, and timeout on stuck translate', async () => {
      const events = [];
      let translateDisabled = true;

      function createMockPage(name) {
        let closed = false;
        let currentUrl = 'about:blank';
        return {
          name,
          isClosed: () => closed,
          url: () => currentUrl,
          async goto(u) {
            currentUrl = u;
            events.push(`goto:${name}:${u}`);
          },
          async reload() {
            events.push(`reload:${name}`);
          },
          async close() {
            closed = true;
            events.push(`close:${name}`);
          },
          async bringToFront() {
            events.push(`bringToFront:${name}`);
          },
          async waitForSelector() {
            events.push(`waitReady:${name}`);
          },
          locator() {
            return {
              first() {
                return {
                  count: async () => 1,
                  click: async () => events.push(`click:${name}`),
                };
              },
            };
          },
          async evaluate(fn) {
            if (fn.toString().includes('stopInactive')) {
              return { done: !translateDisabled };
            }
            return null;
          },
        };
      }

      const pages = [];
      const mockPw = {
        chromium: {
          executablePath: () => '',
          async launchPersistentContext() {
            return {
              serviceWorkers: () => [
                { url: () => 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src/background/background.js' },
              ],
              pages: () => pages,
              async newPage() {
                const p = createMockPage(`p${pages.length}`);
                pages.push(p);
                return p;
              },
              async close() {},
            };
          },
        },
      };

      const ext = await launchExtensionContext({
        extensionDir: 'D:\\manga-translator',
        playwright: mockPw,
        userDataDir: 'D:\\manga-translator\\tests\\e2e\\.mock-profile-unused',
      });

      assert.equal(ext.sidePanelPath, 'src/sidepanel/sidepanel.html');
      assert.equal(
        ext.sidePanelUrl,
        'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src/sidepanel/sidepanel.html',
      );

      const { chapterPage, sidePanelPage } = await ext.openChapterAndSidePanel('http://127.0.0.1:9999/ch1');
      assert.equal(chapterPage.url(), 'http://127.0.0.1:9999/ch1');
      assert.equal(
        sidePanelPage.url(),
        'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src/sidepanel/sidepanel.html',
      );
      assert.equal(events[events.length - 1], `bringToFront:${chapterPage.name}`);

      await ext.reopenSidePanel();
      assert.equal(events[events.length - 1], `bringToFront:${chapterPage.name}`);

      await assert.rejects(
        ext.triggerTranslate({ waitForIdle: true, timeoutMs: 80 }),
        /Timed out waiting for translation to finish after 80ms/,
      );

      translateDisabled = false;
      await ext.triggerTranslate({ waitForIdle: true, timeoutMs: 300 });
    });
  });
});
