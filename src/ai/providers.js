/**
 * Multi-provider Vision AI adapters for Gemini, Claude, and OpenAI-compatible
 * endpoints with pure request construction, response parsing, AbortSignal-safe
 * 429 retryDelay handling, and OpenAI response_format fallback retry.
 */

import {
  DEFAULT_SETTINGS,
  PROVIDERS,
  normalizeBaseUrl,
  normalizeProvider,
} from '../shared/constants.js';
import { extractJsonFromText } from './filters.js';

export const PROVIDER_DEFAULT_MODELS = Object.freeze({
  [PROVIDERS.GEMINI]: 'gemini-2.5-flash',
  [PROVIDERS.CLAUDE]: 'claude-sonnet-4-5',
  [PROVIDERS.OPENAI]: 'gpt-4o-mini',
});

export class ProviderError extends Error {
  constructor(
    message,
    {
      code = 'PROVIDER_ERROR',
      provider = '',
      status = 0,
      retryable = false,
      details = null,
    } = {},
  ) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
    this.details = details;
  }
}

export function createAbortError(message = 'The operation was aborted.') {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORTED'));
}

function resolveProviderOrThrow(provider, settings) {
  const raw = provider ?? settings?.provider;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_SETTINGS.provider;
  }
  const resolved = normalizeProvider(String(raw), '');
  if (!resolved) {
    throw new ProviderError(`Unsupported Vision AI provider: ${raw}`, {
      code: 'UNSUPPORTED_PROVIDER',
      provider: String(raw),
      retryable: false,
    });
  }
  return resolved;
}

function stripDataUrlPrefix(base64OrDataUrl) {
  return String(base64OrDataUrl ?? '')
    .trim()
    .replace(/^data:[^;]+;base64,/i, '');
}

/**
 * Pure request builder for Gemini (`generateContent`), Claude (`/v1/messages`),
 * and OpenAI-compatible (`/v1/chat/completions`) Vision APIs.
 */
export function buildProviderRequest({
  provider,
  settings = {},
  base64Jpeg = '',
  mimeType = 'image/jpeg',
  systemPrompt = '',
  userPrompt = '',
  useResponseFormat = true,
} = {}) {
  const resolvedProvider = resolveProviderOrThrow(provider, settings);
  const apiKey = typeof settings?.apiKey === 'string' ? settings.apiKey.trim() : '';
  const baseUrl = normalizeBaseUrl(settings?.baseUrl ?? '', '');
  const model =
    typeof settings?.model === 'string' && settings.model.trim()
      ? settings.model.trim()
      : PROVIDER_DEFAULT_MODELS[resolvedProvider];
  const resolvedMime =
    typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim() : 'image/jpeg';
  const cleanBase64 = stripDataUrlPrefix(base64Jpeg);
  const sysText = String(systemPrompt ?? '');
  const usrText = String(userPrompt ?? '');

  if (resolvedProvider === PROVIDERS.GEMINI) {
    let url;
    if (!baseUrl) {
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    } else if (/\/v1beta$/i.test(baseUrl)) {
      url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    } else {
      url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    }

    const headers = {
      'Content-Type': 'application/json',
      ...(apiKey ? { 'x-goog-api-key': apiKey } : {}),
    };

    const body = {
      ...(sysText ? { systemInstruction: { parts: [{ text: sysText }] } } : {}),
      contents: [
        {
          role: 'user',
          parts: [
            { text: usrText },
            { inlineData: { mimeType: resolvedMime, data: cleanBase64 } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    };

    return { url, headers, body };
  }

  if (resolvedProvider === PROVIDERS.CLAUDE) {
    let url;
    if (!baseUrl) {
      url = 'https://api.anthropic.com/v1/messages';
    } else if (/\/v1\/messages$/i.test(baseUrl)) {
      url = baseUrl;
    } else if (/\/v1$/i.test(baseUrl)) {
      url = `${baseUrl}/messages`;
    } else {
      url = `${baseUrl}/v1/messages`;
    }

    const headers = {
      'content-type': 'application/json',
      ...(apiKey ? { 'x-api-key': apiKey } : {}),
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };

    const body = {
      model,
      max_tokens: 4096,
      ...(sysText ? { system: sysText } : {}),
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: resolvedMime,
                data: cleanBase64,
              },
            },
            { type: 'text', text: usrText },
          ],
        },
      ],
    };

    return { url, headers, body };
  }

  // OpenAI & OpenAI-compatible endpoints
  let url;
  if (!baseUrl) {
    url = 'https://api.openai.com/v1/chat/completions';
  } else if (/\/chat\/completions$/i.test(baseUrl)) {
    url = baseUrl;
  } else if (/\/v1$/i.test(baseUrl)) {
    url = `${baseUrl}/chat/completions`;
  } else {
    url = `${baseUrl}/v1/chat/completions`;
  }

  const headers = {
    'Content-Type': 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };

  const body = {
    model,
    temperature: 0.2,
    messages: [
      ...(sysText ? [{ role: 'system', content: sysText }] : []),
      {
        role: 'user',
        content: [
          { type: 'text', text: usrText },
          {
            type: 'image_url',
            image_url: { url: `data:${resolvedMime};base64,${cleanBase64}` },
          },
        ],
      },
    ],
    ...(useResponseFormat ? { response_format: { type: 'json_object' } } : {}),
  };

  return { url, headers, body };
}

function extractOpenAiMessageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (typeof part?.text === 'string') return part.text;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Extracts raw model output from a provider JSON response and parses it into
 * `{ regions, glossaryUpdates, rawText }`.
 */
export function parseProviderResponse(provider, data) {
  const resolvedProvider = resolveProviderOrThrow(provider);
  let rawText = '';
  let directObject = null;

  if (resolvedProvider === PROVIDERS.GEMINI) {
    const blockReason = data?.promptFeedback?.blockReason;
    const candidate = data?.candidates?.[0];
    const parts = candidate?.content?.parts;
    if (Array.isArray(parts)) {
      rawText = parts
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .filter(Boolean)
        .join('\n');
    }

    if (!rawText && (blockReason || candidate?.finishReason === 'SAFETY')) {
      throw new ProviderError(
        `Gemini blocked response (${blockReason || candidate?.finishReason})`,
        {
          code: 'CONTENT_BLOCKED',
          provider: resolvedProvider,
          retryable: false,
          details: data,
        },
      );
    }
  } else if (resolvedProvider === PROVIDERS.CLAUDE) {
    const blocks = Array.isArray(data?.content) ? data.content : [];
    rawText = blocks
      .filter((b) => b?.type === 'text' && typeof b?.text === 'string')
      .map((b) => b.text)
      .join('\n');

    if (!rawText) {
      const toolBlock = blocks.find(
        (b) => b?.type === 'tool_use' && b?.input && typeof b.input === 'object',
      );
      if (toolBlock) {
        directObject = toolBlock.input;
        rawText = JSON.stringify(toolBlock.input);
      }
    }
  } else {
    const content = data?.choices?.[0]?.message?.content;
    rawText = extractOpenAiMessageText(content);
  }

  let parsed = directObject;
  if (!parsed) {
    if (!rawText || !rawText.trim()) {
      throw new ProviderError(`Empty response text from provider ${resolvedProvider}`, {
        code: 'INVALID_RESPONSE',
        provider: resolvedProvider,
        retryable: false,
        details: { data },
      });
    }
    try {
      parsed = extractJsonFromText(rawText);
    } catch (err) {
      throw new ProviderError(
        `Failed to parse JSON from ${resolvedProvider} response: ${err.message}`,
        {
          code: 'INVALID_RESPONSE',
          provider: resolvedProvider,
          retryable: false,
          details: { rawText },
        },
      );
    }
  }

  if (Array.isArray(parsed)) {
    return {
      regions: parsed,
      glossaryUpdates: [],
      rawText,
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new ProviderError(`Unexpected parsed JSON type from ${resolvedProvider}`, {
      code: 'INVALID_RESPONSE',
      provider: resolvedProvider,
      retryable: false,
      details: { rawText },
    });
  }

  return {
    regions: Array.isArray(parsed.regions) ? parsed.regions : [],
    glossaryUpdates: Array.isArray(parsed.glossaryUpdates) ? parsed.glossaryUpdates : [],
    rawText,
  };
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return null;
}

/**
 * Parses Gemini `retryDelay` JSON/prose fields or HTTP `Retry-After` headers
 * into milliseconds clamped to `[0, maxDelayMs]`.
 */
export function parseRetryDelayMs(
  errText = '',
  headers = null,
  { defaultDelayMs = 1500, maxDelayMs = 60000 } = {},
) {
  const text = String(errText ?? '');

  // 1. Gemini structured JSON field: "retryDelay": "12.5s"
  const jsonDelayMatch = text.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (jsonDelayMatch) {
    const ms = Math.round(Number(jsonDelayMatch[1]) * 1000);
    return Math.min(maxDelayMs, Math.max(0, ms));
  }

  // 2. Gemini prose: "Please retry in 8.4s"
  const proseDelayMatch = text.match(/retry in (\d+(?:\.\d+)?)s/i);
  if (proseDelayMatch) {
    const ms = Math.round(Number(proseDelayMatch[1]) * 1000);
    return Math.min(maxDelayMs, Math.max(0, ms));
  }

  // 3. HTTP Retry-After header (numeric seconds or HTTP date)
  const retryAfter = readHeader(headers, 'retry-after');
  if (retryAfter !== null && retryAfter !== undefined && String(retryAfter).trim() !== '') {
    const trimmed = String(retryAfter).trim();
    const numericSec = Number(trimmed);
    if (Number.isFinite(numericSec)) {
      return Math.min(maxDelayMs, Math.max(0, Math.round(numericSec * 1000)));
    }
    const targetDateMs = Date.parse(trimmed);
    if (Number.isFinite(targetDateMs)) {
      const deltaMs = targetDateMs - Date.now();
      return Math.min(maxDelayMs, Math.max(0, deltaMs));
    }
  }

  return Math.min(maxDelayMs, Math.max(0, defaultDelayMs));
}

function abortableDelay(delayMs, signal) {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (delayMs <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId);
      reject(createAbortError());
    };

    const timerId = setTimeout(() => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, delayMs);

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function readResponseTextSafe(res) {
  if (!res) return '';
  if (typeof res.text === 'function') {
    try {
      return await res.text();
    } catch {
      return '';
    }
  }
  if (typeof res.json === 'function') {
    try {
      return JSON.stringify(await res.json());
    } catch {
      return '';
    }
  }
  return '';
}

async function readResponseJsonSafe(res, provider) {
  if (typeof res.json === 'function') {
    try {
      return await res.json();
    } catch (err) {
      throw new ProviderError(`Invalid JSON body from ${provider}: ${err.message}`, {
        code: 'INVALID_RESPONSE',
        provider,
        status: res.status ?? 0,
        retryable: false,
      });
    }
  }
  const text = await readResponseTextSafe(res);
  return extractJsonFromText(text);
}

/**
 * Invokes the configured Vision AI provider over HTTP with AbortSignal support,
 * Gemini/HTTP 429 retryDelay handling, 5xx transient retries, and OpenAI 400
 * `response_format` fallback retry.
 */
export async function callVisionProvider({
  provider,
  settings = {},
  base64Jpeg = '',
  mimeType = 'image/jpeg',
  systemPrompt = '',
  userPrompt = '',
  signal,
  fetchFn = globalThis.fetch,
  maxRetries = 4,
  defaultRetryDelayMs = 1500,
  maxRetryDelayMs = 60000,
  waitFn,
} = {}) {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const resolvedProvider = resolveProviderOrThrow(provider, settings);
  const apiKey = typeof settings?.apiKey === 'string' ? settings.apiKey.trim() : '';
  const baseUrl = normalizeBaseUrl(settings?.baseUrl ?? '', '');

  if (!apiKey && !baseUrl) {
    throw new ProviderError(`API key is required for provider ${resolvedProvider}`, {
      code: 'MISSING_API_KEY',
      provider: resolvedProvider,
      retryable: false,
    });
  }

  if (typeof fetchFn !== 'function') {
    throw new ProviderError('No fetch implementation available', {
      code: 'NETWORK_ERROR',
      provider: resolvedProvider,
      retryable: false,
    });
  }

  const delay = waitFn ?? abortableDelay;
  let useResponseFormat = true;
  let usedOpenAiFallback = false;
  let attempt = 0;

  while (attempt <= maxRetries) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const { url, headers, body } = buildProviderRequest({
      provider: resolvedProvider,
      settings,
      base64Jpeg,
      mimeType,
      systemPrompt,
      userPrompt,
      useResponseFormat,
    });

    let res;
    try {
      res = await fetchFn(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        throw createAbortError(err?.message || 'The operation was aborted.');
      }
      if (attempt < maxRetries) {
        const waitMs = Math.min(defaultRetryDelayMs * (attempt + 1), maxRetryDelayMs);
        await delay(waitMs, signal);
        attempt += 1;
        continue;
      }
      throw new ProviderError(`Network error calling ${resolvedProvider}: ${err?.message || err}`, {
        code: 'NETWORK_ERROR',
        provider: resolvedProvider,
        retryable: true,
        details: err,
      });
    }

    if (signal?.aborted) {
      throw createAbortError();
    }

    if (res.ok) {
      const json = await readResponseJsonSafe(res, resolvedProvider);
      return parseProviderResponse(resolvedProvider, json);
    }

    const errText = await readResponseTextSafe(res);

    // OpenAI-compatible endpoints that reject `response_format: { type: 'json_object' }`
    if (
      resolvedProvider === PROVIDERS.OPENAI &&
      res.status === 400 &&
      useResponseFormat &&
      !usedOpenAiFallback &&
      /response_format|json_object/i.test(errText)
    ) {
      useResponseFormat = false;
      usedOpenAiFallback = true;
      continue;
    }

    const isRateLimit = res.status === 429;
    const isTransientServer = [502, 503, 504, 529].includes(res.status);

    if (isRateLimit || isTransientServer) {
      if (attempt < maxRetries) {
        const waitMs = isRateLimit
          ? parseRetryDelayMs(errText, res.headers, {
              defaultDelayMs: defaultRetryDelayMs,
              maxDelayMs: maxRetryDelayMs,
            })
          : Math.min(defaultRetryDelayMs * Math.pow(2, attempt), maxRetryDelayMs);
        await delay(waitMs, signal);
        attempt += 1;
        continue;
      }
      throw new ProviderError(
        `${resolvedProvider} failed with HTTP ${res.status}`,
        {
          code: isRateLimit ? 'RATE_LIMITED' : 'SERVER_ERROR',
          provider: resolvedProvider,
          status: res.status,
          retryable: true,
          details: errText,
        },
      );
    }

    const isAuth = res.status === 401 || res.status === 403;
    throw new ProviderError(
      `${resolvedProvider} returned HTTP ${res.status}: ${errText.slice(0, 200)}`,
      {
        code: isAuth ? 'AUTH_ERROR' : 'BAD_REQUEST',
        provider: resolvedProvider,
        status: res.status,
        retryable: false,
        details: errText,
      },
    );
  }

  throw new ProviderError(`Exhausted retries for ${resolvedProvider}`, {
    code: 'PROVIDER_ERROR',
    provider: resolvedProvider,
    retryable: false,
  });
}
