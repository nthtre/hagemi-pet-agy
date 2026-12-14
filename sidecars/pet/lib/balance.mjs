// Optional third-party API / relay balance fetcher.
// Runs only when configured by the user; never returns or logs the API key.

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const finiteNumber = value => {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

export function normalizeBaseUrl(raw, { keepQuery = false } = {}) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const cleanPath = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${cleanPath}${keepQuery ? url.search : ''}`;
  } catch {
    return null;
  }
}

export function extractByPath(obj, path) {
  if (!obj || typeof path !== 'string') return undefined;
  const parts = path.split('.').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  let cur = obj;
  for (const part of parts) {
    if (FORBIDDEN_KEYS.has(part)) return undefined;
    if (cur === null || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(part)) return undefined;
      const idx = Number(part);
      if (idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
      cur = cur[part];
    }
  }
  return cur;
}

export function formatMoney(amount, currency = '$') {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '';
  return `${currency || ''}${num.toFixed(2)}`;
}

export function parseDeepSeekBalance(json, preferredCurrency = '') {
  const infos = json?.balance_infos;
  if (!Array.isArray(infos) || !infos.length) return null;
  const target = preferredCurrency === '$' ? 'USD' : preferredCurrency === '¥' ? 'CNY' : String(preferredCurrency || '').toUpperCase();
  const valid = infos.map(item => ({ item, amount: finiteNumber(item?.total_balance) })).filter(entry => entry.amount !== null);
  if (!valid.length) return null;
  const pick = (target && valid.find(e => String(e.item?.currency || '').toUpperCase() === target && e.amount > 0))
    || valid.find(e => String(e.item?.currency || '').toUpperCase() === 'CNY' && e.amount > 0)
    || valid.find(e => e.amount > 0)
    || valid.find(e => String(e.item?.currency || '').toUpperCase() === 'CNY')
    || valid[0];
  const rawCur = String(pick.item?.currency || '').toUpperCase();
  const currency = rawCur === 'CNY' ? '¥' : rawCur === 'USD' ? '$' : rawCur;
  return { amount: pick.amount, currency, isAvailable: json?.is_available !== false };
}

export function parseCreditGrants(json) {
  if (!json || typeof json !== 'object') return null;
  const avail = finiteNumber(json.total_available);
  if (avail !== null) return avail;
  const granted = finiteNumber(json.total_granted);
  const used = finiteNumber(json.total_used);
  if (granted !== null && used !== null) return granted - used;
  return null;
}

function joinApiPath(base, suffix) {
  if (base.endsWith('/v1') && suffix.startsWith('/v1/')) {
    return `${base}${suffix.slice(3)}`;
  }
  return `${base}${suffix}`;
}

function monthRange(now) {
  const d = new Date(now);
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const end = new Date(now + 86400000);
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  };
}

function safeErrorCode(err) {
  const msg = String(err?.message || err || '');
  if (err?.name === 'TimeoutError' || /timeout|aborted/i.test(msg)) return 'timeout';
  return 'network_error';
}

async function fetchJson(url, headers, fetchFn) {
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, status: res.status, error: `http_${res.status}`, json: null };
    try {
      const json = await res.json();
      return { ok: true, status: res.status, error: '', json };
    } catch {
      return { ok: false, status: res.status, error: 'parse_error', json: null };
    }
  } catch (err) {
    return { ok: false, status: 0, error: safeErrorCode(err), json: null };
  }
}

export async function fetchThirdPartyBalance(config = {}, { fetchFn = fetch, now = Date.now() } = {}) {
  const label = (typeof config.label === 'string' && config.label.trim()) ? config.label.trim() : 'API';
  const fallbackCurrency = typeof config.currency === 'string' ? config.currency : '¥';
  const provider = config.provider || 'auto';
  const baseUrl = normalizeBaseUrl(config.baseUrl, { keepQuery: false });
  const customUrl = normalizeBaseUrl(config.baseUrl, { keepQuery: true });
  if (!baseUrl || !customUrl) {
    return { ok: false, label, display: '', amount: null, currency: fallbackCurrency, detail: '', error: 'invalid_url', updatedAt: now };
  }

  const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  let effective = provider;
  if (effective === 'auto') {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === 'deepseek.com' || host.endsWith('.deepseek.com')) effective = 'deepseek';
    else if (typeof config.jsonPath === 'string' && config.jsonPath.trim()) effective = 'custom_json';
    else effective = 'auto_probe';
  }

  if (effective !== 'custom_json' && !apiKey) {
    return { ok: false, label, display: '', amount: null, currency: fallbackCurrency, detail: '', error: 'missing_key', updatedAt: now };
  }

  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const tryDeepSeek = async () => {
    const root = baseUrl.replace(/\/v1$/i, '');
    const res = await fetchJson(`${root}/user/balance`, headers, fetchFn);
    if (!res.ok) return { ok: false, error: res.error };
    const parsed = parseDeepSeekBalance(res.json, fallbackCurrency);
    if (!parsed) return { ok: false, error: 'parse_error' };
    const cur = parsed.currency || fallbackCurrency;
    return {
      ok: true,
      amount: parsed.amount,
      currency: cur,
      display: formatMoney(parsed.amount, cur),
      detail: 'DeepSeek',
    };
  };

  const tryOpenAiBilling = async () => {
    const grantsRes = await fetchJson(joinApiPath(baseUrl, '/v1/dashboard/billing/credit_grants'), headers, fetchFn);
    if (grantsRes.ok) {
      const amount = parseCreditGrants(grantsRes.json);
      if (amount !== null) {
        return {
          ok: true,
          amount,
          currency: fallbackCurrency || '$',
          display: formatMoney(amount, fallbackCurrency || '$'),
          detail: 'credit_grants',
        };
      }
    }
    const subRes = await fetchJson(joinApiPath(baseUrl, '/v1/dashboard/billing/subscription'), headers, fetchFn);
    if (!subRes.ok) return { ok: false, error: subRes.error || grantsRes.error, status: subRes.status };
    const limit = finiteNumber(subRes.json?.hard_limit_usd) ?? finiteNumber(subRes.json?.system_hard_limit_usd);
    if (limit === null) return { ok: false, error: 'parse_error' };
    const { startDate, endDate } = monthRange(now);
    const usageRes = await fetchJson(
      joinApiPath(baseUrl, `/v1/dashboard/billing/usage?start_date=${startDate}&end_date=${endDate}`),
      headers,
      fetchFn,
    );
    const usedCents = finiteNumber(usageRes.json?.total_usage);
    const usedUsd = usageRes.ok && usedCents !== null ? usedCents / 100 : 0;
    const amount = Math.max(0, limit - usedUsd);
    return {
      ok: true,
      amount,
      currency: fallbackCurrency || '$',
      display: formatMoney(amount, fallbackCurrency || '$'),
      detail: usageRes.ok ? `sub ${formatMoney(limit, fallbackCurrency || '$')}` : 'subscription',
    };
  };

  let result;
  if (effective === 'deepseek') {
    result = await tryDeepSeek();
  } else if (effective === 'custom_json') {
    const res = await fetchJson(customUrl, headers, fetchFn);
    if (!res.ok) {
      result = { ok: false, error: res.error };
    } else {
      const val = extractByPath(res.json, config.jsonPath);
      const amount = finiteNumber(val);
      if (amount === null) {
        result = { ok: false, error: 'parse_error' };
      } else {
        result = {
          ok: true,
          amount,
          currency: fallbackCurrency,
          display: formatMoney(amount, fallbackCurrency),
          detail: 'custom',
        };
      }
    }
  } else if (effective === 'openai_billing') {
    result = await tryOpenAiBilling();
  } else {
    result = await tryOpenAiBilling();
    if (!result.ok) {
      const ds = await tryDeepSeek();
      if (ds.ok) result = ds;
    }
  }

  if (result.ok) {
    return {
      ok: true,
      label,
      display: result.display,
      amount: result.amount,
      currency: result.currency,
      detail: result.detail || '',
      error: '',
      updatedAt: now,
    };
  }
  return {
    ok: false,
    label,
    display: '',
    amount: null,
    currency: fallbackCurrency,
    detail: '',
    error: result.error || 'parse_error',
    updatedAt: now,
  };
}
