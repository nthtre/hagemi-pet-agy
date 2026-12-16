// Direct HTTP clients for user-configured OpenAI-compatible, Anthropic, and Gemini APIs.
// Supports both single-prompt comments (brain.mjs) and multi-turn chat with optional screenshots (chat.mjs).
export const DEFAULT_BASE_URLS = Object.freeze({
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
});

export const CUSTOM_PROVIDERS = Object.freeze(Object.keys(DEFAULT_BASE_URLS));

export function isValidHttpUrl(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function getCustomProviderConfig(ai) {
  const provider = ai?.provider;
  if (!provider || !Object.hasOwn(DEFAULT_BASE_URLS, provider)) return null;
  const entry = ai?.custom?.[provider] || {};
  return {
    provider,
    baseUrl: typeof entry.baseUrl === 'string' ? entry.baseUrl.trim() : '',
    apiKey: typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '',
    model: typeof entry.model === 'string' ? entry.model.trim() : '',
  };
}

export function validateCustomApiConfig(ai, env = process.env) {
  const config = getCustomProviderConfig(ai);
  if (!config) return { ok: false, reason: 'not_custom', config: null };
  if (config.baseUrl && !isValidHttpUrl(config.baseUrl)) return { ok: false, reason: 'invalid_url', config };
  if (!config.model) return { ok: false, reason: 'missing_model', config };
  if (!config.baseUrl && !config.apiKey && !env.HAGEMI_API_KEY?.trim()) return { ok: false, reason: 'missing_key', config };
  return { ok: true, reason: null, config };
}

export function resolveEndpoint(provider, baseUrl, model) {
  if (!Object.hasOwn(DEFAULT_BASE_URLS, provider)) throw new Error(`Unsupported AI provider: ${provider}`);
  const customUrl = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (customUrl && !isValidHttpUrl(customUrl)) {
    throw new Error('Invalid API Base URL: must start with http:// or https://');
  }
  const raw = (customUrl || DEFAULT_BASE_URLS[provider]).replace(/\/+$/, '');
  if (provider === 'openai') {
    return /\/chat\/completions(?:$|\?)/i.test(raw) ? raw : `${raw}/chat/completions`;
  }
  if (provider === 'anthropic') {
    if (/\/messages(?:$|\?)/i.test(raw)) return raw;
    return /\/v\d+$/i.test(raw) ? `${raw}/messages` : `${raw}/v1/messages`;
  }
  const cleanModel = encodeURIComponent(String(model || '').trim().replace(/^models\//i, ''));
  if (/:generateContent(?:$|\?)/i.test(raw)) return raw;
  if (/\/models$/i.test(raw)) return `${raw}/${cleanModel}:generateContent`;
  if (/\/v1(?:beta|alpha)?$/i.test(raw)) return `${raw}/models/${cleanModel}:generateContent`;
  return `${raw}/v1beta/models/${cleanModel}:generateContent`;
}

export function isCustomApiConfigured(ai, env = process.env) {
  return validateCustomApiConfig(ai, env).ok;
}

export function stripThinkTags(text) {
  return String(text || '').replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
}

export function redactSecrets(text, secret = '') {
  let out = String(text || '');
  const key = String(secret || '').trim();
  if (key.length >= 6) {
    out = out.replaceAll(key, '[redacted]');
    const encoded = encodeURIComponent(key);
    if (encoded !== key) out = out.replaceAll(encoded, '[redacted]');
  }
  return out
    .replace(/(Bearer\s+)[^\s"',;}\])]+/gi, '$1[redacted]')
    .replace(/([?&](?:key|api_key|apikey)=)[^&\s"',;}\])]+/gi, '$1[redacted]')
    .replace(/\b(?:sk-|ghp_|gho_|xox[abps]-|AIza)[-_A-Za-z0-9.]{8,}\b/g, '[redacted]');
}

// Strict user/assistant alternation starting with a user turn, required by Anthropic, Gemini,
// and many local Jinja chat templates (for example after seeding a remark or trimming history).
export function normalizeMessages(messages) {
  if (!Array.isArray(messages) || !messages.length) return [];
  const merged = [];
  for (const turn of messages) {
    if (!turn) continue;
    const role = turn.role === 'model' || turn.role === 'assistant' ? 'assistant' : 'user';
    const text = typeof turn.text === 'string' ? turn.text : '';
    const image = role === 'user' && typeof turn.image === 'string' && turn.image ? turn.image : null;
    const prev = merged.at(-1);
    if (prev && prev.role === role) {
      if (text) prev.text = prev.text ? `${prev.text}\n\n${text}` : text;
      if (image) prev.image = image;
    } else {
      merged.push({ role, text, ...(image ? { image } : {}) });
    }
  }
  if (merged.length && merged[0].role === 'assistant') {
    merged.unshift({ role: 'user', text: '(continuing from your previous remark)' });
  }
  return merged;
}

export function usesMaxCompletionTokens(url, model) {
  const name = String(model || '').trim();
  if (/(?:^|\/)(?:gpt-5(?:$|[.-])|o[134](?:$|[.-]))/i.test(name)) return true;
  try {
    return new URL(url).hostname.toLowerCase() === 'api.openai.com';
  } catch {
    return false;
  }
}

function buildOpenAiMessages({ prompt, system, messages }) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  const normalized = normalizeMessages(messages);
  if (normalized.length) {
    for (const turn of normalized) {
      if (turn.role === 'user' && turn.image) {
        const parts = [];
        if (turn.text) parts.push({ type: 'text', text: turn.text });
        parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${turn.image}` } });
        out.push({ role: turn.role, content: parts });
      } else {
        out.push({ role: turn.role, content: turn.text || '' });
      }
    }
  } else {
    out.push({ role: 'user', content: prompt || '' });
  }
  return out;
}

function buildAnthropicMessages({ prompt, messages }) {
  const normalized = normalizeMessages(messages);
  if (!normalized.length) return [{ role: 'user', content: prompt || '' }];
  return normalized.map(turn => {
    if (turn.role === 'user' && turn.image) {
      const parts = [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: turn.image } }];
      if (turn.text) parts.push({ type: 'text', text: turn.text });
      return { role: turn.role, content: parts };
    }
    return { role: turn.role, content: turn.text || '' };
  });
}

function buildGeminiContents({ prompt, messages }) {
  const normalized = normalizeMessages(messages);
  if (!normalized.length) return [{ role: 'user', parts: [{ text: prompt || '' }] }];
  return normalized.map(turn => {
    const role = turn.role === 'assistant' ? 'model' : 'user';
    const parts = [];
    if (role === 'user' && turn.image) parts.push({ inlineData: { mimeType: 'image/jpeg', data: turn.image } });
    if (turn.text || !parts.length) parts.push({ text: turn.text || '' });
    return { role, parts };
  });
}

function isDeepSeekHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'deepseek.com' || host.endsWith('.deepseek.com');
  } catch {
    return false;
  }
}

function buildRequest(provider, url, key, model, { prompt, system, messages, maxTokens, tokenParam }) {
  if (provider === 'openai') {
    const deepseek = isDeepSeekHost(url);
    const limitKey = tokenParam || (usesMaxCompletionTokens(url, model) ? 'max_completion_tokens' : 'max_tokens');
    return {
      limitKey,
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: {
        model,
        messages: buildOpenAiMessages({ prompt, system, messages }),
        [limitKey]: maxTokens,
        // DeepSeek V4.1 enables thinking mode at high effort by default, which can exhaust short token caps.
        ...(deepseek ? { thinking: { type: 'disabled' } } : {}),
      },
    };
  }
  if (provider === 'anthropic') {
    return {
      headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) },
      body: { model, max_tokens: maxTokens, ...(system ? { system } : {}), messages: buildAnthropicMessages({ prompt, messages }) },
    };
  }
  return {
    headers: { 'Content-Type': 'application/json', ...(key ? { 'x-goog-api-key': key } : {}) },
    body: {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: buildGeminiContents({ prompt, messages }),
      generationConfig: { maxOutputTokens: maxTokens },
    },
  };
}

function parseProviderResponse(provider, data) {
  if (provider === 'openai') {
    const content = data?.choices?.[0]?.message?.content;
    const raw = Array.isArray(content)
      ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('')
      : typeof content === 'string' ? content : '';
    const totalTokens = Number(data?.usage?.total_tokens)
      || ((Number(data?.usage?.prompt_tokens) || 0) + (Number(data?.usage?.completion_tokens) || 0))
      || null;
    return { text: stripThinkTags(raw), totalTokens };
  }
  if (provider === 'anthropic') {
    const raw = (data?.content || [])
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('');
    const totalTokens = ((Number(data?.usage?.input_tokens) || 0) + (Number(data?.usage?.output_tokens) || 0)) || null;
    return { text: stripThinkTags(raw), totalTokens };
  }
  const raw = (data?.candidates?.[0]?.content?.parts || [])
    .filter(part => part && !part.thought && typeof part.text === 'string')
    .map(part => part.text)
    .join('');
  const totalTokens = Number(data?.usageMetadata?.totalTokenCount)
    || ((Number(data?.usageMetadata?.promptTokenCount) || 0) + (Number(data?.usageMetadata?.candidatesTokenCount) || 0))
    || null;
  return { text: stripThinkTags(raw), totalTokens };
}

export async function callCustomApi({
  provider, baseUrl, apiKey, model, prompt = '', system = '', messages = null,
  maxTokens = 1024, timeoutMs = 30000, fetchImpl = fetch, env = process.env,
}) {
  const key = (apiKey || env.HAGEMI_API_KEY || '').trim();
  const url = resolveEndpoint(provider, baseUrl, model);

  const sendOnce = async tokenParam => {
    const { headers, body, limitKey } = buildRequest(provider, url, key, model, { prompt, system, messages, maxTokens, tokenParam });
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const cleaned = new Error(redactSecrets(error?.message || String(error), key));
      if (error?.name) cleaned.name = error.name;
      if (error?.code) cleaned.code = error.code;
      throw cleaned;
    }
    return { res, limitKey };
  };

  let { res, limitKey } = await sendOnce();
  if (!res.ok) {
    let rawText = await res.text().catch(() => '');
    if (provider === 'openai' && res.status === 400) {
      let retryParam = null;
      if (limitKey === 'max_tokens' && /max_completion_tokens/i.test(rawText)) {
        retryParam = 'max_completion_tokens';
      } else if (
        limitKey === 'max_completion_tokens'
        && (/\bmax_tokens\b/i.test(rawText) || /max_completion_tokens/i.test(rawText))
        && !/use\s+[`'"]?max_completion_tokens/i.test(rawText)
      ) {
        retryParam = 'max_tokens';
      }
      if (retryParam) {
        ({ res } = await sendOnce(retryParam));
        if (!res.ok) rawText = await res.text().catch(() => '');
      }
    }
    if (!res.ok) {
      const safeRaw = redactSecrets(rawText, key);
      const detail = safeRaw.replace(/\s+/g, ' ').trim().slice(0, 200);
      const error = new Error(`${provider} HTTP ${res.status}: ${detail}`);
      error.status = res.status;
      error.detail = detail;
      try {
        const parsed = JSON.parse(rawText);
        const code = parsed?.error?.code || parsed?.error?.type || parsed?.code;
        if (typeof code === 'string') error.code = redactSecrets(code, key);
      } catch { /* Non-JSON error body. */ }
      throw error;
    }
  }
  const data = await res.json();
  return parseProviderResponse(provider, data);
}
