import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callCustomApi, DEFAULT_BASE_URLS, isCustomApiConfigured, resolveEndpoint } from '../sidecars/pet/lib/custom-api.mjs';

test('resolveEndpoint handles default, base, trailing-slash, and full URLs for all providers', () => {
  assert.equal(resolveEndpoint('openai', '', 'gpt-5.4-nano'), `${DEFAULT_BASE_URLS.openai}/chat/completions`);
  assert.equal(resolveEndpoint('openai', 'https://api.deepseek.com/', 'deepseek-flash'), 'https://api.deepseek.com/chat/completions');
  assert.equal(resolveEndpoint('openai', 'https://api.deepseek.com/v1/', 'deepseek-flash'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(resolveEndpoint('openai', 'http://127.0.0.1:11434/v1/chat/completions', 'llama3'), 'http://127.0.0.1:11434/v1/chat/completions');

  assert.equal(resolveEndpoint('anthropic', '', 'claude-haiku-5-5'), 'https://api.anthropic.com/v1/messages');
  assert.equal(resolveEndpoint('anthropic', 'https://proxy.example.com', 'claude-haiku-5-5'), 'https://proxy.example.com/v1/messages');
  assert.equal(resolveEndpoint('anthropic', 'https://proxy.example.com/v1/', 'claude-haiku-5-5'), 'https://proxy.example.com/v1/messages');
  assert.equal(resolveEndpoint('anthropic', 'https://proxy.example.com/v1/messages', 'claude-haiku-5-5'), 'https://proxy.example.com/v1/messages');

  assert.equal(
    resolveEndpoint('gemini', '', 'gemini-3.5-flash-lite'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
  );
  assert.equal(
    resolveEndpoint('gemini', 'https://gemini-proxy.example.com/', 'models/gemini-3.8-flash'),
    'https://gemini-proxy.example.com/v1beta/models/gemini-3.8-flash:generateContent',
  );
  assert.equal(
    resolveEndpoint('gemini', 'https://gemini-proxy.example.com/v1', 'gemini-3.8-flash'),
    'https://gemini-proxy.example.com/v1/models/gemini-3.8-flash:generateContent',
  );
  assert.equal(
    resolveEndpoint('gemini', 'https://gemini-proxy.example.com/v1beta/models', 'gemini-3.8-flash'),
    'https://gemini-proxy.example.com/v1beta/models/gemini-3.8-flash:generateContent',
  );
  assert.equal(
    resolveEndpoint('gemini', 'https://gemini-proxy.example.com/custom:generateContent', 'gemini-3.8-flash'),
    'https://gemini-proxy.example.com/custom:generateContent',
  );
});

test('isCustomApiConfigured enforces model, default-endpoint key, and allows keyless custom URLs', () => {
  assert.equal(isCustomApiConfigured({ provider: 'antigravity', apiModel: 'x', apiKey: 'k' }, {}), false);
  assert.equal(isCustomApiConfigured({ provider: 'openai', apiBaseUrl: '', apiKey: '', apiModel: 'gpt-5.4-nano' }, {}), false);
  assert.equal(isCustomApiConfigured({ provider: 'openai', apiBaseUrl: '', apiKey: 'sk-test', apiModel: 'gpt-5.4-nano' }, {}), true);
  assert.equal(isCustomApiConfigured({ provider: 'gemini', apiBaseUrl: '', apiKey: '', apiModel: 'gemini-3.5-flash-lite' }, { HAGEMI_API_KEY: 'env-key' }), true);
  assert.equal(isCustomApiConfigured({ provider: 'openai', apiBaseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', apiModel: 'qwen2.5' }, {}), true);
  assert.equal(isCustomApiConfigured({ provider: 'anthropic', apiBaseUrl: 'https://proxy.local', apiKey: '', apiModel: '   ' }, {}), false);
});

test('callCustomApi formats OpenAI-compatible requests, disables DeepSeek default thinking, and strips think tags', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({
      choices: [{ message: { content: [{ type: 'text', text: '<think>secret</think>\nsmug|Extremely clean, nya.' }] } }],
      usage: { total_tokens: 42 },
    }), { status: 200 });
  };
  const result = await callCustomApi({
    provider: 'openai',
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'sk-123',
    model: 'deepseek-flash',
    prompt: 'hello',
    fetchImpl,
  });
  assert.equal(seen[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer sk-123');
  assert.equal(seen[0].body.model, 'deepseek-flash');
  assert.deepEqual(seen[0].body.thinking, { type: 'disabled' });
  assert.deepEqual(seen[0].body.messages, [{ role: 'user', content: 'hello' }]);
  assert.deepEqual(result, { text: 'smug|Extremely clean, nya.', totalTokens: 42 });

  await callCustomApi({
    provider: 'openai',
    baseUrl: '',
    apiKey: 'sk-openai',
    model: 'gpt-5.4-nano',
    prompt: 'hello',
    fetchImpl,
  });
  assert.equal(seen[1].body.thinking, undefined, 'non-DeepSeek OpenAI endpoints do not receive thinking field');
});

test('callCustomApi supports multi-turn messages, system prompt, and images across all providers', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (url.includes('chat/completions')) {
      return new Response(JSON.stringify({ choices: [{ message: { content: 'happy|Hi from DeepSeek!' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
    }
    if (url.includes('/messages')) {
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'happy|Hi from Claude!' }], usage: { input_tokens: 12, output_tokens: 8 } }), { status: 200 });
    }
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'happy|Hi from Gemini!' }] } }], usageMetadata: { totalTokenCount: 25 } }), { status: 200 });
  };
  const messages = [
    { role: 'user', text: 'first' },
    { role: 'model', text: 'reply' },
    { role: 'user', text: 'look', image: 'SU1BR0U=' },
  ];
  const oai = await callCustomApi({ provider: 'openai', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-1', model: 'deepseek-flash', system: 'sys', messages, maxTokens: 600, fetchImpl });
  assert.equal(oai.text, 'happy|Hi from DeepSeek!');
  assert.equal(oai.totalTokens, 15);
  assert.equal(seen[0].body.messages[0].role, 'system');
  assert.equal(seen[0].body.messages[2].role, 'assistant');
  assert.equal(seen[0].body.messages[3].content[1].image_url.url, 'data:image/jpeg;base64,SU1BR0U=');

  const ant = await callCustomApi({ provider: 'anthropic', baseUrl: '', apiKey: 'sk-ant', model: 'claude-haiku-5-5', system: 'sys', messages, maxTokens: 600, fetchImpl });
  assert.equal(ant.text, 'happy|Hi from Claude!');
  assert.equal(ant.totalTokens, 20);
  assert.equal(seen[1].body.system, 'sys');
  assert.equal(seen[1].body.messages[2].content[0].source.data, 'SU1BR0U=');

  const gem = await callCustomApi({ provider: 'gemini', baseUrl: '', apiKey: 'gem-k', model: 'gemini-3.5-flash-lite', system: 'sys', messages, maxTokens: 600, fetchImpl });
  assert.equal(gem.text, 'happy|Hi from Gemini!');
  assert.equal(gem.totalTokens, 25);
  assert.equal(seen[2].body.systemInstruction.parts[0].text, 'sys');
  assert.equal(seen[2].body.contents[2].parts[0].inlineData.data, 'SU1BR0U=');
});

test('callCustomApi attaches HTTP status and error code on failure', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ error: { code: 'invalid_api_key', message: 'bad key' } }), { status: 401 });
  await assert.rejects(
    callCustomApi({ provider: 'openai', baseUrl: 'https://api.deepseek.com', apiKey: 'bad', model: 'deepseek-flash', prompt: 'hi', fetchImpl }),
    error => error.status === 401 && error.code === 'invalid_api_key',
  );
});
