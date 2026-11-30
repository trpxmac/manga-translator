import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PROVIDER_DEFAULT_MODELS,
  ProviderError,
  buildProviderRequest,
  callVisionProvider,
  parseProviderResponse,
  parseRetryDelayMs,
} from '../../src/ai/providers.js';

describe('M2 Multi-Provider Adapters (providers.js)', () => {
  it('builds Gemini, Claude, and OpenAI requests cleanly across default, /v1, /v1beta, and mockServer prefixes', () => {
    const gemDefault = buildProviderRequest({
      provider: 'gemini',
      settings: { apiKey: 'gem-key', model: 'gemini-2.5-flash' },
      base64Jpeg: 'data:image/jpeg;base64,AAAA',
      systemPrompt: 'SYS JSON',
      userPrompt: 'USR JSON',
    });
    assert.equal(
      gemDefault.url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    assert.equal(gemDefault.headers['x-goog-api-key'], 'gem-key');
    assert.equal(gemDefault.body.contents[0].parts[1].inlineData.data, 'AAAA');
    assert.equal(gemDefault.body.generationConfig.responseMimeType, 'application/json');

    const gemMock = buildProviderRequest({
      provider: 'gemini',
      settings: { baseUrl: 'http://127.0.0.1:9999/gemini/' },
      base64Jpeg: 'BBBB',
      systemPrompt: 'SYS',
      userPrompt: 'USR',
    });
    assert.equal(
      gemMock.url,
      'http://127.0.0.1:9999/gemini/v1beta/models/gemini-2.5-flash:generateContent',
    );

    const gemV1Beta = buildProviderRequest({
      provider: 'gemini',
      settings: { baseUrl: 'https://proxy.example.com/v1beta', model: 'gemini-2.5-pro' },
      base64Jpeg: 'CCCC',
      systemPrompt: 'SYS',
      userPrompt: 'USR',
    });
    assert.equal(
      gemV1Beta.url,
      'https://proxy.example.com/v1beta/models/gemini-2.5-pro:generateContent',
    );

    const claudeMock = buildProviderRequest({
      provider: 'claude',
      settings: { apiKey: 'sk-ant', baseUrl: 'http://127.0.0.1:9999/claude' },
      base64Jpeg: 'DDDD',
      systemPrompt: 'SYS',
      userPrompt: 'USR',
    });
    assert.equal(claudeMock.url, 'http://127.0.0.1:9999/claude/v1/messages');
    assert.equal(claudeMock.headers['x-api-key'], 'sk-ant');
    assert.equal(claudeMock.headers['anthropic-version'], '2023-06-01');
    assert.equal(claudeMock.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(claudeMock.body.model, PROVIDER_DEFAULT_MODELS.claude);
    assert.equal(claudeMock.body.messages[0].content[0].source.data, 'DDDD');

    const openaiV1 = buildProviderRequest({
      provider: 'openai',
      settings: { apiKey: 'sk-oai', baseUrl: 'https://openrouter.ai/api/v1/' },
      base64Jpeg: 'EEEE',
      systemPrompt: 'SYS JSON',
      userPrompt: 'USR JSON',
    });
    assert.equal(openaiV1.url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(openaiV1.headers.Authorization, 'Bearer sk-oai');
    assert.deepEqual(openaiV1.body.response_format, { type: 'json_object' });
    assert.equal(openaiV1.body.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,EEEE');

    const openaiMock = buildProviderRequest({
      provider: 'openai',
      settings: { baseUrl: 'http://127.0.0.1:9999/openai' },
      base64Jpeg: 'FFFF',
      systemPrompt: 'SYS',
      userPrompt: 'USR',
    });
    assert.equal(openaiMock.url, 'http://127.0.0.1:9999/openai/v1/chat/completions');
  });

  it('parses responses from Gemini, Claude, and OpenAI (including markdown fences) and flags blocked/invalid responses', () => {
    const gemParsed = parseProviderResponse('gemini', {
      candidates: [
        {
          content: {
            parts: [
              { text: '```json\n{"regions":[{"box":[10,10,100,100],"type":"dialogue","sourceText":"Hi","thaiText":"สวัสดี","backgroundType":"solid"}],"glossaryUpdates":[]}\n```' },
            ],
          },
        },
      ],
    });
    assert.equal(gemParsed.regions.length, 1);
    assert.equal(gemParsed.regions[0].thaiText, 'สวัสดี');

    const claudeParsed = parseProviderResponse('claude', {
      content: [
        { type: 'text', text: '{"regions":[{"box":[0,0,50,50],"type":"narration","sourceText":"Later","thaiText":"ต่อมา","backgroundType":"complex"}],"glossaryUpdates":[{"source":"X","target":"เอ็กซ์"}]}' },
      ],
    });
    assert.equal(claudeParsed.regions[0].type, 'narration');
    assert.equal(claudeParsed.glossaryUpdates[0].target, 'เอ็กซ์');

    const openaiParsed = parseProviderResponse('openai', {
      choices: [
        {
          message: {
            content: '[{"box":[10,10,60,60],"type":"dialogue","sourceText":"Hey","thaiText":"เฮ้","backgroundType":"solid"}]',
          },
        },
      ],
    });
    assert.equal(openaiParsed.regions[0].thaiText, 'เฮ้');
    assert.deepEqual(openaiParsed.glossaryUpdates, []);

    assert.throws(
      () => parseProviderResponse('gemini', { promptFeedback: { blockReason: 'SAFETY' } }),
      (err) => err instanceof ProviderError && err.code === 'CONTENT_BLOCKED',
    );
    assert.throws(
      () => parseProviderResponse('openai', { choices: [{ message: { content: 'not json' } }] }),
      (err) => err instanceof ProviderError && err.code === 'INVALID_RESPONSE',
    );
  });

  it('parses Gemini retryDelay and HTTP Retry-After headers', () => {
    assert.equal(parseRetryDelayMs('{"error":{"details":[{"retryDelay":"12.5s"}]}}', null), 12500);
    assert.equal(parseRetryDelayMs('Please retry in 4.2s.', null), 4200);
    assert.equal(parseRetryDelayMs('', new Headers({ 'Retry-After': '0' })), 0);
    assert.equal(parseRetryDelayMs('', new Headers({ 'Retry-After': '3' })), 3000);
    assert.equal(parseRetryDelayMs('{"retryDelay":"120s"}', null, { maxDelayMs: 60000 }), 60000);
  });

  it('retries OpenAI HTTP 400 response_format unsupported error once without response_format', async () => {
    const seenBodies = [];
    const fetchFn = async (_url, init) => {
      const body = JSON.parse(init.body);
      seenBodies.push(body);
      if (seenBodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: "Invalid parameter: 'response_format' is not supported" } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"regions":[{"box":[10,10,100,100],"type":"dialogue","sourceText":"Yo","thaiText":"โย่","backgroundType":"solid"}],"glossaryUpdates":[]}',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res = await callVisionProvider({
      provider: 'openai',
      settings: { apiKey: 'sk-test' },
      base64Jpeg: 'AAAA',
      systemPrompt: 'SYS JSON',
      userPrompt: 'USR JSON',
      fetchFn,
    });

    assert.equal(seenBodies.length, 2);
    assert.deepEqual(seenBodies[0].response_format, { type: 'json_object' });
    assert.equal('response_format' in seenBodies[1], false);
    assert.equal(res.regions[0].thaiText, 'โย่');
  });

  it('handles Gemini 429 retryDelay and aborts immediately when AbortSignal fires during wait', async () => {
    // 1. Successful retry after 429 with Retry-After: 0
    let calls = 0;
    const retryRes = await callVisionProvider({
      provider: 'gemini',
      settings: { apiKey: 'gem-key' },
      base64Jpeg: 'AAAA',
      systemPrompt: 'SYS',
      userPrompt: 'USR',
      fetchFn: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(
            JSON.stringify({ error: { details: [{ retryDelay: '0s' }] } }),
            { status: 429, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"regions":[],"glossaryUpdates":[]}' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    assert.equal(calls, 2);
    assert.deepEqual(retryRes.regions, []);

    // 2. Abort during long 429 retryDelay (30s) must reject immediately without waiting 30s
    const controller = new AbortController();
    const start = Date.now();
    let fetchCount = 0;
    const promise = callVisionProvider({
      provider: 'gemini',
      settings: { apiKey: 'gem-key' },
      base64Jpeg: 'AAAA',
      systemPrompt: 'SYS',
      userPrompt: 'USR',
      signal: controller.signal,
      fetchFn: async () => {
        fetchCount += 1;
        return new Response(
          JSON.stringify({ error: { details: [{ retryDelay: '30s' }] } }),
          { status: 429, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    setTimeout(() => controller.abort(), 30);

    await assert.rejects(promise, (err) => err && err.name === 'AbortError');
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 1000, `Abort during 429 retryDelay took too long: ${elapsed}ms`);
    assert.equal(fetchCount, 1);
  });

  it('throws structured ProviderError on missing API key (without baseUrl) and 401 auth errors', async () => {
    await assert.rejects(
      () =>
        callVisionProvider({
          provider: 'claude',
          settings: { apiKey: '' },
          base64Jpeg: 'AAAA',
        }),
      (err) => err instanceof ProviderError && err.code === 'MISSING_API_KEY',
    );

    await assert.rejects(
      () =>
        callVisionProvider({
          provider: 'openai',
          settings: { apiKey: 'bad-key' },
          base64Jpeg: 'AAAA',
          fetchFn: async () => new Response('Unauthorized', { status: 401 }),
        }),
      (err) => err instanceof ProviderError && err.code === 'AUTH_ERROR' && err.status === 401,
    );
  });
});
