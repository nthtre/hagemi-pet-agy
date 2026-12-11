// Direct HTTP clients for user-configured OpenAI-compatible, Anthropic, and Gemini APIs.
// Supports both single-prompt comments (brain.mjs) and multi-turn chat with optional screenshots (chat.mjs).
export const DEFAULT_BASE_URLS = Object.freeze({
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
});

export function resolveEndpoint(provider, baseUrl, model) {
  if (!Object.hasOwn(DEFAULT_BASE_URLS, provider)) throw new Error(`Unsupported AI provider: ${provider}`);
  const raw = (baseUrl || DEFAULT_BASE_URLS[provider] || '').trim().replace(/\/+$/, '');
  if (provider === 'openai') {
    return /\/chat\/completions$/i.test(raw) ? raw : `${raw}/chat/completions`;
  }
  if (provider === 'anthropic') {
    if (/\/messages$/i.test(raw)) return raw;
    return /\/v\d+$/i.test(raw) ? `${raw}/messages` : `${raw}/v1/messages`;
  }
  const cleanModel = encodeURIComponent(String(model || '').trim().replace(/^models\//i, ''));
  if (/:generateContent(?:$|\?)/i.test(raw)) return raw;
  if (/\/models$/i.test(raw)) return `${raw}/${cleanModel}:generateContent`;
  if (/\/v1(?:beta|alpha)?$/i.test(raw)) return `${raw}/models/${cleanModel}:generateContent`;
  return `${raw}/v1beta/models/${cleanModel}:generateContent`;
}

export function isCustomApiConfigured(ai, env = process.env) {
  if (!ai || !Object.hasOwn(DEFAULT_BASE_URLS, ai.provider)) return false;
  if (!ai.apiModel?.trim()) return false;
  if (ai.apiBaseUrl?.trim()) return true;
  return Boolean(ai.apiKey?.trim() || env.HAGEMI_API_KEY?.trim());
}

export function stripThinkTags(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function buildOpenAiMessages({ prompt, system, messages }) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  if (Array.isArray(messages) && messages.length) {
    for (const turn of messages) {
      const role = turn.role === 'model' || turn.role === 'assistant' ? 'assistant' : 'user';
      if (role === 'user' && turn.image) {
        const parts = [];
        if (turn.text) parts.push({ type: 'text', text: turn.text });
        parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${turn.image}` } });
        out.push({ role, content: parts });
      } else {
        out.push({ role, content: turn.text || '' });
      }
    }
  } else {
    out.push({ role: 'user', content: prompt || '' });
  }
  return out;
}

function buildAnthropicMessages({ prompt, messages }) {
  if (!Array.isArray(messages) || !messages.length) return [{ role: 'user', content: prompt || '' }];
  return messages.map(turn => {
    const role = turn.role === 'model' || turn.role === 'assistant' ? 'assistant' : 'user';
    if (role === 'user' && turn.image) {
      const parts = [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: turn.image } }];
      if (turn.text) parts.push({ type: 'text', text: turn.text });
      return { role, content: parts };
    }
    return { role, content: turn.text || '' };
  });
}

function buildGeminiContents({ prompt, messages }) {
  if (!Array.isArray(messages) || !messages.length) return [{ role: 'user', parts: [{ text: prompt || '' }] }];
  return messages.map(turn => {
    const role = turn.role === 'model' || turn.role === 'assistant' ? 'model' : 'user';
    const parts = [];
    if (role === 'user' && turn.image) parts.push({ inlineData: { mimeType: 'image/jpeg', data: turn.image } });
    if (turn.text || !parts.length) parts.push({ text: turn.text || '' });
    return { role, parts };
  });
}

function buildRequest(provider, url, key, model, { prompt, system, messages, maxTokens }) {
  if (provider === 'openai') {
    const deepseek = /deepseek\.com/i.test(url);
    return {
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: {
        model,
        messages: buildOpenAiMessages({ prompt, system, messages }),
        max_tokens: maxTokens,
        // DeepSeek V4.1 enables thinking mode at high effort by default, which can exhaust short max_tokens.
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
  maxTokens = 160, timeoutMs = 30000, fetchImpl = fetch, env = process.env,
}) {
  const key = (apiKey || env.HAGEMI_API_KEY || '').trim();
  const url = resolveEndpoint(provider, baseUrl, model);
  const { headers, body } = buildRequest(provider, url, key, model, { prompt, system, messages, maxTokens });
  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    const detail = rawText.replace(/\s+/g, ' ').trim().slice(0, 200);
    const error = new Error(`${provider} HTTP ${res.status}: ${detail}`);
    error.status = res.status;
    error.detail = detail;
    try {
      const parsed = JSON.parse(rawText);
      const code = parsed?.error?.code || parsed?.error?.type || parsed?.code;
      if (typeof code === 'string') error.code = code;
    } catch { /* Non-JSON error body. */ }
    throw error;
  }
  const data = await res.json();
  return parseProviderResponse(provider, data);
}
