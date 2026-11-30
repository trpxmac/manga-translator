import http from 'node:http';
import { buildChapterFixtures } from '../fixtures/chapters.mjs';
import { parsePngDimensions, parseJpegDimensions } from '../fixtures/pngBuilder.mjs';

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function extractTextFromParts(parts) {
  if (!Array.isArray(parts)) return '';
  return parts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .filter(Boolean)
    .join('\n');
}

function extractOpenAiContentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item?.type === 'text' && typeof item.text === 'string') return item.text;
      if (item?.type === 'input_text' && typeof item.text === 'string') return item.text;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function decodeImageMeta(mimeType, base64Data) {
  if (!base64Data) {
    return {
      imageMimeType: mimeType || null,
      imageWidth: null,
      imageHeight: null,
      imageByteLength: 0,
    };
  }
  const cleanB64 = String(base64Data).replace(/\s+/g, '');
  const buf = Buffer.from(cleanB64, 'base64');
  let imageWidth = null;
  let imageHeight = null;

  try {
    if (
      mimeType === 'image/png' ||
      (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    ) {
      const dims = parsePngDimensions(buf);
      imageWidth = dims.width;
      imageHeight = dims.height;
    } else if (
      mimeType === 'image/jpeg' ||
      mimeType === 'image/jpg' ||
      (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8)
    ) {
      const dims = parseJpegDimensions(buf);
      imageWidth = dims.width;
      imageHeight = dims.height;
    }
  } catch {
    imageWidth = null;
    imageHeight = null;
  }

  return {
    imageMimeType: mimeType || null,
    imageWidth,
    imageHeight,
    imageByteLength: buf.length,
  };
}

function parseProviderRequest(provider, reqUrl, headers, rawBody, body) {
  if (provider === 'gemini') {
    const pathname = reqUrl.pathname;
    const match = pathname.match(/^\/gemini\/v1beta\/models\/([^/:]+):generateContent$/);
    const model = match ? decodeURIComponent(match[1]) : null;
    const sysParts = body?.systemInstruction?.parts ?? body?.system_instruction?.parts ?? [];
    const systemPrompt = extractTextFromParts(sysParts);

    const userTexts = [];
    let inlineImage = null;
    for (const item of body?.contents ?? []) {
      for (const part of item?.parts ?? []) {
        if (typeof part?.text === 'string') {
          userTexts.push(part.text);
        }
        const imgData = part?.inlineData ?? part?.inline_data;
        if (imgData && !inlineImage) {
          inlineImage = {
            mimeType: imgData.mimeType ?? imgData.mime_type ?? null,
            data: imgData.data ?? null,
          };
        }
      }
    }

    const genCfg = body?.generationConfig ?? body?.generation_config ?? {};
    const responseFormat =
      genCfg.responseMimeType ??
      genCfg.response_mime_type ??
      genCfg.responseSchema ??
      genCfg.response_schema ??
      null;

    return {
      provider: 'gemini',
      method: 'POST',
      url: reqUrl.pathname + reqUrl.search,
      headers,
      model,
      systemPrompt,
      userPrompt: userTexts.join('\n'),
      hasResponseFormat: Boolean(responseFormat),
      responseFormat,
      ...decodeImageMeta(inlineImage?.mimeType, inlineImage?.data),
      rawBody,
      timestamp: new Date().toISOString(),
    };
  }

  if (provider === 'claude') {
    const model = body?.model ?? null;
    const systemPrompt =
      typeof body?.system === 'string'
        ? body.system
        : Array.isArray(body?.system)
          ? extractTextFromParts(body.system)
          : '';

    const userTexts = [];
    let claudeImage = null;
    for (const msg of body?.messages ?? []) {
      const text = extractOpenAiContentText(msg?.content);
      if (text) userTexts.push(text);
      if (Array.isArray(msg?.content)) {
        for (const block of msg.content) {
          if (block?.type === 'image' && block?.source?.type === 'base64' && !claudeImage) {
            claudeImage = {
              mimeType: block.source.media_type ?? null,
              data: block.source.data ?? null,
            };
          }
        }
      }
    }

    const responseFormat = body?.response_format ?? body?.output_format ?? null;

    return {
      provider: 'claude',
      method: 'POST',
      url: reqUrl.pathname + reqUrl.search,
      headers,
      model,
      systemPrompt,
      userPrompt: userTexts.join('\n'),
      hasResponseFormat: Boolean(responseFormat),
      responseFormat,
      ...decodeImageMeta(claudeImage?.mimeType, claudeImage?.data),
      rawBody,
      timestamp: new Date().toISOString(),
    };
  }

  // OpenAI-compatible
  const model = body?.model ?? null;
  const sysTexts = [];
  const userTexts = [];
  let openaiImage = null;

  for (const msg of body?.messages ?? []) {
    if (msg?.role === 'system' || msg?.role === 'developer') {
      const t = extractOpenAiContentText(msg.content);
      if (t) sysTexts.push(t);
    } else {
      const t = extractOpenAiContentText(msg?.content);
      if (t) userTexts.push(t);
    }

    if (Array.isArray(msg?.content)) {
      for (const item of msg.content) {
        if (item?.type === 'image_url' && !openaiImage) {
          const urlVal =
            typeof item.image_url === 'string' ? item.image_url : item.image_url?.url ?? '';
          const m = urlVal.match(/^data:([^;]+);base64,(.+)$/s);
          if (m) {
            openaiImage = { mimeType: m[1], data: m[2] };
          }
        }
      }
    }
  }

  const responseFormat = body?.response_format ?? null;

  return {
    provider: 'openai',
    method: 'POST',
    url: reqUrl.pathname + reqUrl.search,
    headers,
    model,
    systemPrompt: sysTexts.join('\n'),
    userPrompt: userTexts.join('\n'),
    hasResponseFormat: Boolean(responseFormat),
    responseFormat,
    ...decodeImageMeta(openaiImage?.mimeType, openaiImage?.data),
    rawBody,
    timestamp: new Date().toISOString(),
  };
}

function wrapProviderText(provider, model, text, counter) {
  if (provider === 'gemini') {
    return {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [{ text }],
          },
          finishReason: 'STOP',
        },
      ],
    };
  }
  if (provider === 'claude') {
    return {
      id: `msg_mock_${counter}`,
      type: 'message',
      role: 'assistant',
      model: model || 'claude-3-5-sonnet-mock',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
    };
  }
  return {
    id: `chatcmpl_mock_${counter}`,
    object: 'chat.completion',
    model: model || 'gpt-4o-mini-mock',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: text,
        },
        finish_reason: 'stop',
      },
    ],
  };
}

function buildScenarioPayload(scenarioName, entry) {
  const sysLower = (entry.systemPrompt || '').toLowerCase();
  const isWuxia =
    scenarioName === 'wuxia' ||
    (scenarioName === 'default' &&
      (sysLower.includes('กำลังภายใน') || sysLower.includes('wuxia') || sysLower.includes('murim')));
  const isFantasy =
    scenarioName === 'fantasy-sfx' ||
    (scenarioName === 'default' &&
      (sysLower.includes('แฟนตาซี') || sysLower.includes('fantasy')));

  if (scenarioName === 'lone-a-leak') {
    return {
      regions: [
        {
          box: [100, 80, 180, 160],
          type: 'dialogue',
          sourceText: 'A',
          thaiText: 'เอ',
          backgroundType: 'solid',
        },
        {
          box: [360, 140, 580, 860],
          type: 'dialogue',
          sourceText: 'WHO GOES THERE?',
          thaiText: 'เจ้าเป็นผู้ใดกัน!',
          backgroundType: 'solid',
          speaker: 'Guard',
        },
      ],
      glossaryUpdates: [],
    };
  }

  if (scenarioName === 'thai-tall-vowels') {
    return {
      regions: [
        {
          box: [180, 120, 680, 880],
          type: 'dialogue',
          sourceText: 'WELCOME TO THE TOWER',
          thaiText: 'ก็ที่ผู้พี่ข้าดื่มน้ำนี้เพื่อรู้ความจริงเถิด',
          backgroundType: 'solid',
          speaker: 'Elder',
        },
      ],
      glossaryUpdates: [],
    };
  }

  if (isWuxia) {
    return {
      regions: [
        {
          box: [100, 120, 320, 880],
          type: 'dialogue',
          sourceText: 'SENIOR BROTHER YANG KAI!',
          thaiText: 'ศิษย์พี่หยางไค! ข้ามารับท่านแล้ว ผู้อาวุโสกำลังรอเจ้าอยู่',
          backgroundType: 'solid',
          speaker: 'Disciple',
        },
      ],
      glossaryUpdates: [
        { source: 'Yang Kai', target: 'หยางไค', category: 'character' },
        { source: 'Azure Cloud Sect', target: 'สำนักเมฆคราม', category: 'sect' },
      ],
    };
  }

  if (isFantasy) {
    return {
      regions: [
        {
          box: [80, 80, 210, 920],
          type: 'sfx',
          sourceText: 'STEP',
          thaiText: 'ตึก',
          backgroundType: 'complex',
        },
        {
          box: [260, 80, 390, 920],
          type: 'sfx',
          sourceText: 'BOOM',
          thaiText: 'ตูม',
          backgroundType: 'complex',
        },
        {
          box: [680, 160, 880, 840],
          type: 'dialogue',
          sourceText: 'WATCH OUT!',
          thaiText: 'ระวังตัวด้วย! ร่ายโล่เวทมนตร์เร็วเข้า!',
          backgroundType: 'solid',
          speaker: 'Mage',
        },
      ],
      glossaryUpdates: [
        { source: 'Arcane Shield', target: 'โล่เวทมนตร์', category: 'skill' },
      ],
    };
  }

  return {
    regions: [
      {
        box: [100, 120, 320, 880],
        type: 'dialogue',
        sourceText: 'WAIT FOR ME!',
        thaiText: 'รอด้วยสิ! ฉันกำลังตามไปเดี๋ยวนี้เลย',
        backgroundType: 'solid',
        speaker: 'Hero',
      },
    ],
    glossaryUpdates: [],
  };
}

export async function startMockServer({ port = 0, host = '127.0.0.1' } = {}) {
  const telemetry = {
    calls: [],
    imageRequests: [],
    pageRequests: [],
  };

  let scenario = { name: 'default', delayMs: 0 };
  let scenarioAttemptCount = 0;
  let responseCounter = 0;
  const queuedResponses = [];
  const activeTimers = new Set();

  let imageBehavior = {
    cors: false,
    statusMap: new Map(),
    delayMs: 0,
    overrideBuffers: new Map(),
  };

  let fixtures = null;
  const customPages = new Map();

  function waitWithAbortCleanup(res, delayMs) {
    if (!delayMs || delayMs <= 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        if (!settled) {
          settled = true;
          resolve(true);
        }
      }, delayMs);
      activeTimers.add(timer);

      res.on('close', () => {
        if (!res.writableEnded) {
          clearTimeout(timer);
          activeTimers.delete(timer);
          if (!settled) {
            settled = true;
            resolve(false);
          }
        }
      });
    });
  }

  function sendJson(res, status, data, extraHeaders = {}) {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    });
    res.end(typeof data === 'string' ? data : JSON.stringify(data));
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = reqUrl.pathname;

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': '*',
        });
        res.end();
        return;
      }

      // 1. HTML chapter routes
      if (req.method === 'GET' && (customPages.has(pathname) || fixtures.pages.has(pathname))) {
        const pageHtml = customPages.has(pathname)
          ? customPages.get(pathname)
          : fixtures.pages.get(pathname).html;
        telemetry.pageRequests.push({
          path: pathname,
          url: pathname + reqUrl.search,
          headers: req.headers,
          timestamp: new Date().toISOString(),
        });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(pageHtml);
        return;
      }

      // 2. Image asset routes (intentionally omit Access-Control-Allow-Origin unless configured)
      if (req.method === 'GET' && (fixtures.assets.has(pathname) || pathname.startsWith('/images/'))) {
        telemetry.imageRequests.push({
          path: pathname,
          url: pathname + reqUrl.search,
          headers: req.headers,
          timestamp: new Date().toISOString(),
        });

        if (imageBehavior.delayMs > 0) {
          const ok = await waitWithAbortCleanup(res, imageBehavior.delayMs);
          if (!ok) return;
        }

        const customStatus =
          imageBehavior.statusMap instanceof Map
            ? imageBehavior.statusMap.get(pathname)
            : imageBehavior.statusMap?.[pathname];
        const headers = {};
        if (imageBehavior.cors) {
          headers['Access-Control-Allow-Origin'] = '*';
        }

        if (customStatus && customStatus !== 200) {
          res.writeHead(customStatus, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
          res.end(`Mock image status ${customStatus}`);
          return;
        }

        const overrideBuf =
          imageBehavior.overrideBuffers instanceof Map
            ? imageBehavior.overrideBuffers.get(pathname)
            : imageBehavior.overrideBuffers?.[pathname];

        const asset = fixtures.assets.get(pathname);
        if (!asset && !overrideBuf) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
          res.end('Image not found');
          return;
        }

        const contentType =
          asset?.contentType ?? (pathname.endsWith('.gif') ? 'image/gif' : 'image/png');
        const body = overrideBuf ?? asset.buffer;
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': String(body.length),
          ...headers,
        });
        res.end(body);
        return;
      }

      // 3. Mock Vision AI endpoints
      let provider = null;
      if (req.method === 'POST' && /^\/gemini\/v1beta\/models\/[^/:]+:generateContent$/.test(pathname)) {
        provider = 'gemini';
      } else if (req.method === 'POST' && pathname === '/claude/v1/messages') {
        provider = 'claude';
      } else if (
        req.method === 'POST' &&
        (pathname === '/openai/v1/chat/completions' || pathname === '/openai/chat/completions')
      ) {
        provider = 'openai';
      }

      if (provider) {
        const rawBody = await readRequestBody(req);
        let body = {};
        try {
          body = rawBody ? JSON.parse(rawBody) : {};
        } catch {
          sendJson(res, 400, { error: { message: 'Invalid JSON request body' } });
          return;
        }

        const entry = parseProviderRequest(provider, reqUrl, req.headers, rawBody, body);
        telemetry.calls.push(entry);
        responseCounter += 1;

        // Check FIFO queue first
        const matchIdx = queuedResponses.findIndex(
          (q) =>
            (!q.provider || q.provider === provider) &&
            (typeof q.when !== 'function' || q.when(entry)),
        );

        if (matchIdx !== -1) {
          const spec = queuedResponses.splice(matchIdx, 1)[0];
          const delayMs = spec.delayMs ?? 0;
          if (delayMs > 0) {
            const ok = await waitWithAbortCleanup(res, delayMs);
            if (!ok) return;
          }

          const status = spec.status ?? 200;
          const extraHeaders = spec.headers ?? {};
          if (spec.rawResponse !== undefined) {
            sendJson(res, status, spec.rawResponse, extraHeaders);
            return;
          }
          if (status >= 400 && spec.payload !== undefined) {
            sendJson(res, status, spec.payload, extraHeaders);
            return;
          }

          const text =
            spec.text !== undefined
              ? spec.text
              : JSON.stringify(spec.payload ?? buildScenarioPayload(scenario.name, entry));
          sendJson(res, status, wrapProviderText(provider, entry.model, text, responseCounter), extraHeaders);
          return;
        }

        // Built-in scenario handling
        scenarioAttemptCount += 1;
        const delayMs = scenario.delayMs ?? (scenario.name === 'slow' ? 500 : 0);
        if (delayMs > 0) {
          const ok = await waitWithAbortCleanup(res, delayMs);
          if (!ok) return;
        }

        if (scenario.name === 'openai-400-response-format' && entry.hasResponseFormat) {
          sendJson(res, 400, {
            error: { message: "Invalid parameter: 'response_format' is not supported" },
          });
          return;
        }

        if (scenario.name === 'rate-limit-429' && scenarioAttemptCount === 1) {
          sendJson(
            res,
            429,
            { error: { message: 'Rate limit exceeded' } },
            { 'Retry-After': '0' },
          );
          return;
        }

        const payload = buildScenarioPayload(scenario.name, entry);
        let text = JSON.stringify(payload);
        if (scenario.name === 'markdown-fenced') {
          text = `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
        }

        sendJson(res, 200, wrapProviderText(provider, entry.model, text, responseCounter));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err) {
      if (!res.writableEnded && !res.destroyed) {
        sendJson(res, 500, { error: { message: err?.message || 'Internal mock server error' } });
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const baseUrl = `http://${host}:${actualPort}`;
  fixtures = buildChapterFixtures(baseUrl);

  return {
    baseUrl,
    port: actualPort,
    async close() {
      for (const timer of activeTimers) {
        clearTimeout(timer);
      }
      activeTimers.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
    resetTelemetry() {
      telemetry.calls = [];
      telemetry.imageRequests = [];
      telemetry.pageRequests = [];
      scenarioAttemptCount = 0;
    },
    getTelemetry() {
      let gemini = 0;
      let claude = 0;
      let openai = 0;
      for (const c of telemetry.calls) {
        if (c.provider === 'gemini') gemini += 1;
        else if (c.provider === 'claude') claude += 1;
        else if (c.provider === 'openai') openai += 1;
      }
      return {
        calls: [...telemetry.calls],
        imageRequests: [...telemetry.imageRequests],
        pageRequests: [...telemetry.pageRequests],
        counts: {
          gemini,
          claude,
          openai,
          totalAiCalls: telemetry.calls.length,
          imageRequests: telemetry.imageRequests.length,
          pageRequests: telemetry.pageRequests.length,
        },
      };
    },
    setScenario(scenarioNameOrOptions = 'default') {
      if (typeof scenarioNameOrOptions === 'string') {
        scenario = { name: scenarioNameOrOptions, delayMs: 0 };
      } else if (scenarioNameOrOptions && typeof scenarioNameOrOptions === 'object') {
        scenario = {
          name: scenarioNameOrOptions.name ?? 'default',
          delayMs: scenarioNameOrOptions.delayMs ?? 0,
        };
      } else {
        scenario = { name: 'default', delayMs: 0 };
      }
      scenarioAttemptCount = 0;
    },
    queueProviderResponse(specOrArray) {
      const items = Array.isArray(specOrArray) ? specOrArray : [specOrArray];
      for (const item of items) {
        if (item && typeof item === 'object') {
          queuedResponses.push(item);
        }
      }
    },
    setCustomPage(pathname, html) {
      customPages.set(String(pathname), String(html));
    },
    setImageBehavior(opts = {}) {
      if (!opts || typeof opts !== 'object') {
        imageBehavior = {
          cors: false,
          statusMap: new Map(),
          delayMs: 0,
          overrideBuffers: new Map(),
        };
        return;
      }
      if ('cors' in opts) imageBehavior.cors = Boolean(opts.cors);
      if ('delayMs' in opts) imageBehavior.delayMs = Number(opts.delayMs) || 0;
      if ('statusMap' in opts) {
        imageBehavior.statusMap =
          opts.statusMap instanceof Map
            ? opts.statusMap
            : new Map(Object.entries(opts.statusMap || {}));
      }
      if ('overrideBuffers' in opts) {
        imageBehavior.overrideBuffers =
          opts.overrideBuffers instanceof Map
            ? opts.overrideBuffers
            : new Map(Object.entries(opts.overrideBuffers || {}));
      }
    },
  };
}
