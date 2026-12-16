import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  callCustomApi,
  DEFAULT_BASE_URLS,
  isCustomApiConfigured,
  isValidHttpUrl,
  normalizeMessages,
  redactSecrets,
  resolveEndpoint,
  stripThinkTags,
  validateCustomApiConfig,
} from '../sidecars/pet/lib/custom-api.mjs';

test('resolveEndpoint handles default, base, trailing-slash, and full URLs for all providers, and rejects bad URLs', () => {
  assert.equal(resolveEndpoint('openai', '', 'gpt-5.4-nano'), `${DEFAULT_BASE_URLS.openai}/chat/completions`);
  assert.equal(resolveEndpoint('openai', 'https://api.deepseek.com/', 'deepseek-flash'), 'https://api.deepseek.com/chat/completions');
  assert.equal(resolveEndpoint('openai', 'https://api.deepseek.com/v1/', 'deepseek-flash'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(resolveEndpoint('openai', 'http://127.0.0.1:11434/v1/chat/completions', 'llama3'), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(
    resolveEndpoint('openai', 'https://my-res.openai.azure.com/openai/deployments/gpt-5/chat/completions?api-version=2024-10-21', 'gpt-5'),
    'https://my-res.openai.azure.com/openai/deployments/gpt-5/chat/completions?api-version=2024-10-21',
  );

  assert.equal(resolveEndpoint('anthropic', '', 'claude-haiku-5-5'), 'https://api.anthropic.com/v1/messages');
  assert.equal(resolveEndpoint('anthropic', 'https://proxy.example.com', 'claude-haiku-5-5'), 'https://proxy.example.com/v1/messages');
  assert.equal(resolveEndpoint('anthropic', 'https://proxy.example.com/v1/', 'claude-haiku-5-5'), 'https://proxy.example.com/v1/messages');
  assert.equal(resolveEndpoint('anthropic', 'https://proxy.example.com/v1/messages', 'claude-haiku-5-5'), 'https://proxy.example.com/v1/messages');
  assert.equal(resolveEndpoint('anthropic', 'https://proxy.example.com/v1/messages?beta=true', 'claude-haiku-5-5'), 'https://proxy.example.com/v1/messages?beta=true');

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

  assert.equal(isValidHttpUrl('http://localhost:11434/v1'), true);
  assert.equal(isValidHttpUrl('localhost:11434/v1'), false);
  assert.equal(isValidHttpUrl('ftp://evil.local'), false);
  assert.throws(() => resolveEndpoint('openai', 'localhost:11434/v1', 'llama3'), /http:\/\/ or https:\/\//);
  assert.throws(() => resolveEndpoint('openai', 'ftp://evil.local', 'llama3'), /http:\/\/ or https:\/\//);
});

test('validateCustomApiConfig isolates providers, rejects bad URLs, and allows keyless valid custom URLs', () => {
  assert.equal(isCustomApiConfigured({ provider: 'antigravity', custom: { openai: { model: 'x', apiKey: 'k' } } }, {}), false);
  assert.equal(
    validateCustomApiConfig({ provider: 'openai', custom: { openai: { baseUrl: '', apiKey: '', model: 'gpt-5.4-nano' } } }, {}).reason,
    'missing_key',
  );
  assert.equal(
    isCustomApiConfigured({ provider: 'openai', custom: { openai: { baseUrl: '', apiKey: 'sk-test', model: 'gpt-5.4-nano' } } }, {}),
    true,
  );
  // Switching to anthropic does not reuse openai's saved key or model.
  assert.equal(
    validateCustomApiConfig({
      provider: 'anthropic',
      custom: {
        openai: { baseUrl: '', apiKey: 'sk-openai', model: 'gpt-5.4-nano' },
        anthropic: { baseUrl: '', apiKey: '', model: 'claude-haiku-5-5' },
      },
    }, {}).reason,
    'missing_key',
  );
  assert.equal(
    isCustomApiConfigured({ provider: 'gemini', custom: { gemini: { baseUrl: '', apiKey: '', model: 'gemini-3.5-flash-lite' } } }, { HAGEMI_API_KEY: 'env-key' }),
    true,
  );
  assert.equal(
    isCustomApiConfigured({ provider: 'openai', custom: { openai: { baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'qwen2.5' } } }, {}),
    true,
  );
  assert.equal(
    validateCustomApiConfig({ provider: 'openai', custom: { openai: { baseUrl: 'localhost:11434/v1', apiKey: 'sk-local', model: 'qwen2.5' } } }, {}).reason,
    'invalid_url',
  );
  assert.equal(
    validateCustomApiConfig({ provider: 'anthropic', custom: { anthropic: { baseUrl: 'https://proxy.local', apiKey: '', model: '   ' } } }, {}).reason,
    'missing_model',
  );
});

test('callCustomApi picks max_completion_tokens for OpenAI / GPT-5 and max_tokens for DeepSeek / local, with 400 fallback', async () => {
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
    apiKey: 'sk-123456',
    model: 'deepseek-flash',
    prompt: 'hello',
    fetchImpl,
  });
  assert.equal(seen[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer sk-123456');
  assert.equal(seen[0].body.model, 'deepseek-flash');
  assert.equal(seen[0].body.max_tokens, 1024);
  assert.equal(seen[0].body.max_completion_tokens, undefined);
  assert.deepEqual(seen[0].body.thinking, { type: 'disabled' });
  assert.deepEqual(seen[0].body.messages, [{ role: 'user', content: 'hello' }]);
  assert.deepEqual(result, { text: 'smug|Extremely clean, nya.', totalTokens: 42 });

  await callCustomApi({
    provider: 'openai',
    baseUrl: '',
    apiKey: 'sk-openai-1234',
    model: 'gpt-5.4-nano',
    prompt: 'hello',
    fetchImpl,
  });
  assert.equal(seen[1].body.thinking, undefined, 'non-DeepSeek OpenAI endpoints do not receive thinking field');
  assert.equal(seen[1].body.max_completion_tokens, 1024, 'GPT-5 / api.openai.com uses max_completion_tokens');
  assert.equal(seen[1].body.max_tokens, undefined);

  // Path containing deepseek.com on another host must not trigger DeepSeek-specific fields.
  await callCustomApi({
    provider: 'openai',
    baseUrl: 'https://proxy.example.com/deepseek.com/v1',
    apiKey: 'sk-proxy-1234',
    model: 'llama3',
    prompt: 'hello',
    fetchImpl,
  });
  assert.equal(seen[2].body.thinking, undefined, 'DeepSeek detection checks hostname, not path');

  // Truncated unclosed <think> tags are stripped completely rather than leaking chain-of-thought.
  assert.equal(stripThinkTags('<think>reasoning cut off by token cap...'), '');
  assert.equal(stripThinkTags('<think>done</think>\nsmug|Hi!'), 'smug|Hi!');

  // Relay rejecting max_tokens with 400 mentioning max_completion_tokens retries automatically.
  const retryBodies = [];
  const retryFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    retryBodies.push(body);
    if (body.max_tokens !== undefined) {
      return new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens' instead." } }), { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'happy|Retried!' } }] }), { status: 200 });
  };
  const retried = await callCustomApi({
    provider: 'openai',
    baseUrl: 'https://relay.example.com/v1',
    apiKey: 'sk-relay-1234',
    model: 'custom-reasoning-model',
    prompt: 'hello',
    fetchImpl: retryFetch,
  });
  assert.equal(retried.text, 'happy|Retried!');
  assert.equal(retryBodies.length, 2);
  assert.ok('max_tokens' in retryBodies[0]);
  assert.ok('max_completion_tokens' in retryBodies[1]);

  // Legacy relay rejecting max_completion_tokens without mentioning max_tokens retries with max_tokens.
  const reverseBodies = [];
  const reverseFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    reverseBodies.push(body);
    if (body.max_completion_tokens !== undefined) {
      return new Response(JSON.stringify({ error: { message: 'Unrecognized request argument: max_completion_tokens' } }), { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'happy|Fallback ok!' } }] }), { status: 200 });
  };
  const reversed = await callCustomApi({
    provider: 'openai',
    baseUrl: 'https://legacy-relay.example.com/v1',
    apiKey: 'sk-relay-1234',
    model: 'gpt-5.4-nano',
    prompt: 'hello',
    fetchImpl: reverseFetch,
  });
  assert.equal(reversed.text, 'happy|Fallback ok!');
  assert.equal(reverseBodies.length, 2);
  assert.ok('max_completion_tokens' in reverseBodies[0]);
  assert.ok('max_tokens' in reverseBodies[1]);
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
  const oai = await callCustomApi({ provider: 'openai', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-123456', model: 'deepseek-flash', system: 'sys', messages, maxTokens: 600, fetchImpl });
  assert.equal(oai.text, 'happy|Hi from DeepSeek!');
  assert.equal(oai.totalTokens, 15);
  assert.equal(seen[0].body.messages[0].role, 'system');
  assert.equal(seen[0].body.messages[2].role, 'assistant');
  assert.equal(seen[0].body.messages[3].content[1].image_url.url, 'data:image/jpeg;base64,SU1BR0U=');

  const ant = await callCustomApi({ provider: 'anthropic', baseUrl: '', apiKey: 'sk-ant-123', model: 'claude-haiku-5-5', system: 'sys', messages, maxTokens: 600, fetchImpl });
  assert.equal(ant.text, 'happy|Hi from Claude!');
  assert.equal(ant.totalTokens, 20);
  assert.equal(seen[1].body.system, 'sys');
  assert.equal(seen[1].body.messages[2].content[0].source.data, 'SU1BR0U=');

  const gem = await callCustomApi({ provider: 'gemini', baseUrl: '', apiKey: 'gem-k-123', model: 'gemini-3.5-flash-lite', system: 'sys', messages, maxTokens: 600, fetchImpl });
  assert.equal(gem.text, 'happy|Hi from Gemini!');
  assert.equal(gem.totalTokens, 25);
  assert.equal(seen[2].body.systemInstruction.parts[0].text, 'sys');
  assert.equal(seen[2].body.contents[2].parts[0].inlineData.data, 'SU1BR0U=');
});

test('normalizeMessages ensures conversations start with user and strictly alternate roles across providers', async () => {
  const seeded = [
    { role: 'model', text: '[Context]\nShipped it!' },
    { role: 'user', text: 'first try' },
    { role: 'user', text: 'second try after error' },
  ];
  const normalized = normalizeMessages(seeded);
  assert.deepEqual(normalized.map(m => m.role), ['user', 'assistant', 'user']);
  assert.equal(normalized[1].text, '[Context]\nShipped it!');
  assert.equal(normalized[2].text, 'first try\n\nsecond try after error');

  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push({ url, body: JSON.parse(init.body) });
    if (url.includes('chat/completions')) return new Response(JSON.stringify({ choices: [{ message: { content: 'happy|ok' } }] }), { status: 200 });
    if (url.includes('/messages')) return new Response(JSON.stringify({ content: [{ type: 'text', text: 'happy|ok' }] }), { status: 200 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'happy|ok' }] } }] }), { status: 200 });
  };
  await callCustomApi({ provider: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'gemma3', messages: seeded, fetchImpl });
  await callCustomApi({ provider: 'anthropic', baseUrl: '', apiKey: 'sk-ant-123', model: 'claude-haiku-5-5', messages: seeded, fetchImpl });
  await callCustomApi({ provider: 'gemini', baseUrl: '', apiKey: 'AIzaSyTestKey1234', model: 'gemini-2.5-flash', messages: seeded, fetchImpl });

  assert.deepEqual(bodies[0].body.messages.map(m => m.role), ['user', 'assistant', 'user']);
  assert.deepEqual(bodies[1].body.messages.map(m => m.role), ['user', 'assistant', 'user']);
  assert.deepEqual(bodies[2].body.contents.map(c => c.role), ['user', 'model', 'user']);
});

test('callCustomApi attaches HTTP status and error code and redacts API keys from error messages', async () => {
  const secret = 'my-relay-secret-token-998877';
  const fetchImpl = async () => new Response(JSON.stringify({
    error: {
      code: 'invalid_api_key',
      message: `${'x'.repeat(160)} Incorrect API key provided: ${secret} and Bearer sk-proj-abcdef1234567890`,
    },
  }), { status: 401 });
  await assert.rejects(
    callCustomApi({ provider: 'openai', baseUrl: 'https://relay.example.com/v1', apiKey: secret, model: 'deepseek-flash', prompt: 'hi', fetchImpl }),
    error => {
      assert.equal(error.status, 401);
      assert.equal(error.code, 'invalid_api_key');
      assert.ok(!error.message.includes(secret), 'literal key must be stripped from error.message');
      assert.ok(!error.message.includes('my-relay-secret'), 'partial key prefix must not leak near truncation boundary');
      assert.ok(!error.detail.includes(secret), 'literal key must be stripped from error.detail');
      assert.ok(!error.message.includes('sk-proj-abcdef'), 'Bearer/sk key pattern must be stripped');
      return true;
    },
  );

  // Network/fetch errors that echo a key or query param are also redacted.
  const failingFetch = async () => { throw new Error(`connect failed for https://proxy.local/?key=${secret}`); };
  await assert.rejects(
    callCustomApi({ provider: 'gemini', baseUrl: 'https://proxy.local', apiKey: secret, model: 'gemini-2.5-flash', prompt: 'hi', fetchImpl: failingFetch }),
    error => !error.message.includes(secret) && error.message.includes('[redacted]'),
  );

  assert.equal(redactSecrets(`auth failed: ${secret}`, secret), 'auth failed: [redacted]');
  assert.equal(redactSecrets('skip_reason=skateboard token=sk-proj-1234567890', ''), 'skip_reason=skateboard token=[redacted]');
});
