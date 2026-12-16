// Decides whether she says anything, and whether it is worth spending tokens on.
// Most moments get a scripted line for free. A model call must clear every one of these:
//   the moment is salient enough, she is allowed to use AI at all, someone is looking at the window,
//   the cooldown has passed, the hourly and daily caps and the token budget have room, quota is
//   not low, nothing is already in flight, and this exact situation has not been asked before.
// Input is capped, excerpts are scrubbed, and any failure falls back to the scripted line.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { pickLine } from './lines.mjs';
import { buildPrompt, estimateTokens, parseReply, scrub } from './persona.mjs';
import { CHATTINESS, REACTIONS } from './director.mjs';
import { candidateModels, classifyError, COOLDOWN_MS, resolveList } from './fallback.mjs';
import { callCustomApi as defaultCallCustomApi, getCustomProviderConfig, isCustomApiConfigured } from './custom-api.mjs';

const MINUTE = 60000, HOUR = 3600000;
const FAILURE_BACKOFF_MS = [2, 5, 15, 30, 60].map(minutes => minutes * MINUTE);
export const RECENT_TURNS_TOKEN_BUDGET = 600;

function clipToTokens(text, maxTokens) {
  if (!text || maxTokens <= 0) return '';
  if (estimateTokens(text) <= maxTokens) return text;
  const chars = Array.from(text);
  let low = 0, high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (estimateTokens(`${chars.slice(0, mid).join('')}…`) <= maxTokens) low = mid;
    else high = mid - 1;
  }
  return low > 0 ? `${chars.slice(0, low).join('').trimEnd()}…` : '';
}

// Packs recent user/agent turns within a token budget, prioritizing the latest user turn and
// latest agent reply so neither gets crowded out by a long wall of text.
export function selectRecentTurns(turns, { language = 'en', maxTokens = RECENT_TURNS_TOKEN_BUDGET, maxTurns = 6 } = {}) {
  if (!Array.isArray(turns) || !turns.length || maxTokens <= 0) return [];
  const zh = language === 'zhs';
  const cleaned = [];
  for (const turn of turns) {
    if (!turn || (turn.role !== 'user' && turn.role !== 'agent')) continue;
    const text = scrub(turn.text, turn.role === 'user' ? 600 : 1000);
    if (text) cleaned.push({ role: turn.role, text });
  }
  if (!cleaned.length) return [];

  const labelOf = role => (role === 'user' ? (zh ? '用户' : 'User') : (zh ? '代理' : 'Agent'));
  let lastUserIdx = -1, lastAgentIdx = -1;
  for (let i = cleaned.length - 1; i >= 0; i--) {
    if (lastUserIdx < 0 && cleaned[i].role === 'user') lastUserIdx = i;
    if (lastAgentIdx < 0 && cleaned[i].role === 'agent') lastAgentIdx = i;
    if (lastUserIdx >= 0 && lastAgentIdx >= 0) break;
  }

  const chosen = new Map();
  let remaining = maxTokens;
  const reserve = (idx, cap) => {
    if (idx < 0 || chosen.has(idx) || remaining < 12) return;
    const { role, text } = cleaned[idx];
    const prefix = `${labelOf(role)}: `;
    const budget = Math.min(cap, remaining) - estimateTokens(prefix);
    if (budget < 8) return;
    const body = clipToTokens(text, budget);
    if (!body) return;
    const line = `${prefix}${body}`;
    chosen.set(idx, line);
    remaining -= estimateTokens(line);
  };

  reserve(lastUserIdx, Math.min(180, Math.floor(maxTokens * 0.35)));
  reserve(lastAgentIdx, Math.min(240, Math.floor(maxTokens * 0.45)));
  for (let i = cleaned.length - 1; i >= 0 && chosen.size < maxTurns && remaining >= 24; i--) {
    if (chosen.has(i)) continue;
    reserve(i, 120);
  }
  return [...chosen.entries()].sort((a, b) => a[0] - b[0]).map(([, line]) => line);
}

const dayKey = now => {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

export class Budget {
  constructor(file, now = Date.now) {
    this.file = file;
    this.now = now;
    this.state = { day: dayKey(now()), calls: 0, tokens: 0, recent: [], lastCallAt: 0 };
    if (file) {
      try { Object.assign(this.state, JSON.parse(readFileSync(file, 'utf8'))); } catch { /* First run. */ }
    }
    this.rollover();
  }
  rollover() {
    const today = dayKey(this.now());
    if (this.state.day !== today) Object.assign(this.state, { day: today, calls: 0, tokens: 0 });
    this.state.recent = this.state.recent.filter(at => this.now() - at < HOUR);
  }
  // Why a call may not happen right now, or null when it may.
  refuse(ai, estimate) {
    this.rollover();
    const { state } = this;
    if (this.now() - state.lastCallAt < ai.minIntervalMin * MINUTE) return 'interval';
    if (state.recent.length >= ai.maxPerHour) return 'hourly';
    if (state.calls >= ai.maxPerDay) return 'daily';
    if (state.tokens + estimate > ai.dailyTokenBudget) return 'tokens';
    return null;
  }
  record(tokens) {
    this.rollover();
    const { state } = this;
    state.calls++;
    state.tokens += tokens;
    state.recent.push(this.now());
    state.lastCallAt = this.now();
    this.save();
  }
  save() {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.state));
    } catch { /* Losing today's tally only makes her a little more talkative. */ }
  }
  get usage() { this.rollover(); return { calls: this.state.calls, tokens: this.state.tokens }; }
}

export class ModelResolver {
  constructor(ls) { this.ls = ls; this.configs = []; this.fetchedAt = 0; }
  async refresh(force = false) {
    if (!force && Date.now() - this.fetchedAt < 10 * MINUTE && this.configs.length) return this.configs;
    const response = await this.ls.call('GetCascadeModelConfigData');
    this.configs = (response.clientModelConfigs || []).filter(c => c.modelOrAlias?.model).map(c => ({
      label: c.label, id: c.modelOrAlias.model,
      remaining: c.quotaInfo?.remainingFraction == null ? null : Number(c.quotaInfo.remainingFraction),
    }));
    this.fetchedAt = Date.now();
    return this.configs;
  }
  // Accepts an exact label, a raw MODEL_* id, or a loose name like "gemini 3.8 flash".
  resolve(wanted) {
    if (/^MODEL_/.test(wanted)) return this.configs.find(c => c.id === wanted) || { label: wanted, id: wanted, remaining: null };
    const lower = wanted.toLowerCase();
    const exact = this.configs.find(c => c.label?.toLowerCase() === lower);
    if (exact) return exact;
    const loose = this.configs.filter(c => c.label?.toLowerCase().includes(lower));
    return loose.find(c => /\(low\)/i.test(c.label)) || loose[0] || null;
  }
  labelOf(id) { return this.configs.find(c => c.id === id)?.label || null; }
}

export class Brain {
  constructor({ ls, budget, models, callCustomApi = defaultCallCustomApi, getSettings, getLanguage, getPresence, getQuotaLevel, now = Date.now, random = Math.random, say, log = () => {}, cooldowns = new Map() }) {
    Object.assign(this, { ls, budget, models, callCustomApi, getSettings, getLanguage, getPresence, getQuotaLevel, now, random, say, log, cooldowns });
    this.lastTrigger = new Map();
    this.lastBubbleAt = 0;
    this.lastBubbleWasAi = false;
    this.inFlight = false;
    this.failures = 0;
    this.retryAt = 0;
    this.seen = new Map();
    this.recent = [];
  }

  resetBackoff() {
    this.failures = 0;
    this.retryAt = 0;
  }

  // Why the model should not be used for this moment, or null to go ahead.
  aiBlocked(trigger, reaction, forced = false) {
    const { ai, chattiness } = this.getSettings();
    if (!ai.enabled) return 'disabled';
    if (!forced && !reaction.ai) return 'not-worth-it';
    if (!forced && reaction.salience < (CHATTINESS[chattiness] || CHATTINESS.normal).aiFloor) return 'not-salient';
    if (this.inFlight) return 'in-flight';
    if (this.now() < this.retryAt) return 'backoff';
    const presence = this.getPresence();
    if (ai.onlyWhenFocused && !(presence.visible && presence.focused)) return 'unfocused';
    const isCustom = ai.provider && ai.provider !== 'antigravity';
    if (isCustom) {
      if (!isCustomApiConfigured(ai)) return 'missing-api-config';
      return null;
    }
    const level = this.getQuotaLevel();
    if (level != null && level <= ai.pauseBelowQuota) return 'low-quota';
    return null;
  }

  describe(trigger, context, language) {
    const zh = language === 'zhs';
    const { ai } = this.getSettings();
    const situations = {
      turn_start: zh ? '用户刚发了一个新任务，代理开始干活了' : 'The user just started a new agent task',
      turn_progress: zh ? '代理正在忙碌执行当前任务中' : 'The agent is partway through working on a task',
      turn_done: zh ? '代理刚完成了一个任务' : 'An agent task just finished',
      turn_done_big: zh ? '一个大任务刚刚完成' : 'A big agent task just finished',
      turn_error: zh ? '代理任务刚刚出错结束' : 'An agent task just ended in an error',
      turn_maxed: zh ? '代理达到了步数上限停下来了' : 'The agent hit its step limit and stopped',
      step_error: zh ? '代理刚才执行某一步工具调用时出错了' : 'A tool step just failed mid-turn',
      long_run: zh ? '代理已经运行很久了' : 'The agent has been running for a long time',
      waiting: zh ? '代理停下来在等用户确认或回复' : 'The agent paused and is waiting for the user',
      subagent_start: zh ? '代理派出了一个子代理（你的小分身）' : 'The agent launched a subagent (a tiny clone of you)',
      subagent_many: zh ? '同时运行着很多子代理（你的小分身）' : 'Many subagents (your tiny clones) are running at once',
      busy: zh ? '用户同时开着两个活跃会话' : 'The user has two active sessions running at once',
      swamped: zh ? '用户同时开了很多会话' : 'The user has many sessions running at once',
      context_big: zh ? '当前对话的上下文非常大' : 'The current conversation context has grown huge',
      compact: zh ? '当前对话正在压缩上下文' : 'The current conversation is compacting its context',
      drawing: zh ? '代理正在生成或处理图片' : 'The agent is generating or editing an image',
      model_rival_claude: zh ? '用户刚把模型切成了 Claude' : 'The user just switched the model to Claude',
      model_rival_gpt: zh ? '用户刚把模型切成了 GPT' : 'The user just switched the model to GPT',
      model_back: zh ? '用户把模型切回 Gemini 了' : 'The user switched the model back to Gemini',
      quota_low: zh ? '额度（你的小鱼干）开始偏低了' : 'Quota (your dried fish) is running low',
      quota_critical: zh ? '额度（你的小鱼干）快用完了' : 'Quota (your dried fish) is almost gone',
      quota_empty: zh ? '额度（你的小鱼干）彻底见底了' : 'Quota (your dried fish) is completely empty',
      reset_soon: zh ? '额度快要重置了，小鱼干马上回来' : 'Quota is about to reset; the dried fish return soon',
      quota_refilled: zh ? '额度刚重置补满了，小鱼干回来了' : 'Quota just refilled; the dried fish are back',
      late_night: zh ? '深夜了，用户还在工作' : 'It is very late and the user is still working',
      long_session: zh ? '用户已经连续工作很久了' : 'The user has been working for a long stretch',
      friday: zh ? '周五傍晚了，用户还在干活' : 'It is Friday evening and the user is still working',
      idle_ponder: zh ? '现在没什么事，随口说点什么' : 'Nothing much is happening; muse about something',
      talk: zh ? '用户双击了你，想听你说话' : 'The user double-clicked you and wants to hear from you',
    };
    const facts = [];
    const date = new Date(this.now());
    facts.push(`${zh ? '现在' : 'Time'}: ${date.toLocaleString(zh ? 'zh-CN' : 'en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`);
    if (context.running != null) facts.push(`${zh ? '运行中的会话' : 'Running sessions'}: ${context.running}, ${zh ? '子代理' : 'subagents'}: ${context.subagents || 0}`);
    if (context.category) facts.push(`${zh ? '当前动作' : 'Activity'}: ${context.category}`);
    if (Array.isArray(context.recentTools) && context.recentTools.length > 1) {
      facts.push(`${zh ? '最近工具' : 'Recent tools'}: ${context.recentTools.slice(-6).join(', ')}`);
    } else if (context.lastTool) {
      facts.push(`${zh ? '最近的工具' : 'Last tool'}: ${context.lastTool}`);
    }
    if (context.toolCount) facts.push(`${zh ? '工具调用次数' : 'Tool calls'}: ${context.toolCount}`);
    if (context.durationMin) facts.push(`${zh ? '耗时（分钟）' : 'Duration (min)'}: ${context.durationMin}`);
    else if (context.durationSec) facts.push(`${zh ? '耗时（秒）' : 'Duration (sec)'}: ${context.durationSec}`);
    if (context.quotaPercent != null) facts.push(`${zh ? '额度剩余' : 'Quota left'}: ${context.quotaPercent}%`);
    if (context.model) facts.push(`${zh ? '用户选的模型' : 'Selected model'}: ${context.model}`);
    if (ai.contextLevel !== 'minimal' && context.title) facts.push(`${zh ? '对话标题' : 'Chat title'}: ${scrub(context.title, 70)}`);
    if (ai.contextLevel === 'snippets') {
      if (Array.isArray(context.recentTurns) && context.recentTurns.length) {
        facts.push(...selectRecentTurns(context.recentTurns, { language, maxTokens: RECENT_TURNS_TOKEN_BUDGET }));
      } else {
        if (context.userText) facts.push(`${zh ? '用户说' : 'User said'}: ${scrub(context.userText, 200)}`);
        if (context.agentText) facts.push(`${zh ? '代理说' : 'Agent said'}: ${scrub(context.agentText, 1000)}`);
      }
    }
    return { situation: situations[trigger] || trigger, facts };
  }

  async generate(trigger, context, language, { force = false } = {}) {
    const { ai } = this.getSettings();
    const isCustom = ai.provider && ai.provider !== 'antigravity';
    const custom = isCustom ? getCustomProviderConfig(ai) : null;
    let candidates = [];
    if (isCustom) {
      if (!isCustomApiConfigured(ai)) return null;
    } else {
      await this.models.refresh().catch(() => {});
      // The user's models in order, each skipped while it rests or its own quota is low.
      candidates = candidateModels(this.models.configs, resolveList(this.models, ai.models), this.cooldowns, this.now(), { others: ai.fallbackToOthers })
        .filter(model => model.remaining == null || model.remaining > ai.pauseBelowQuota);
      if (!candidates.length) return null;
    }
    const { situation, facts } = this.describe(trigger, context, language);
    const prompt = buildPrompt({ language, situation, facts, recent: this.recent.slice(-2), personaExtra: ai.personaExtra });
    const dedup = !force && trigger !== 'idle_ponder' && trigger !== 'turn_progress';
    const key = createHash('sha1').update(`${language}|${situation}|${facts.slice(1).join('|')}`).digest('hex');
    if (dedup && this.seen.has(key) && this.now() - this.seen.get(key) < 30 * MINUTE) {
      this.log('ai skipped: duplicate');
      return null;
    }
    const replyAllowance = language === 'zhs' ? 60 : 50;
    const estimate = estimateTokens(prompt) + replyAllowance;
    const refused = this.budget.refuse(ai, estimate);
    if (refused) { this.log(`ai skipped: ${refused}`); return null; }
    this.inFlight = true;
    if (dedup) {
      this.seen.set(key, this.now());
      if (this.seen.size > 200) this.seen.delete(this.seen.keys().next().value);
    }
    try {
      if (isCustom) {
        try {
          const res = await this.callCustomApi({
            provider: custom.provider, baseUrl: custom.baseUrl, apiKey: custom.apiKey, model: custom.model, prompt, timeoutMs: 30000,
          });
          // Count tokens even when the reply is empty or unparseable, since the provider may bill for it.
          const used = Number.isFinite(res.totalTokens) && res.totalTokens > 0
            ? res.totalTokens
            : estimateTokens(prompt) + estimateTokens(res.text || '');
          this.budget.record(used);
          const parsed = parseReply(res.text, language);
          if (parsed) {
            this.failures = 0;
            return { ...parsed, model: custom.model, situation, facts };
          }
          this.log(`ai (${custom.provider}): empty or unparseable reply`);
        } catch (error) {
          this.log(`ai (${custom.provider}): ${error.message}`);
        }
      } else {
        for (const model of candidates) {
          try {
            const response = await this.ls.call('GetModelResponse', { prompt, model: model.id }, 30000);
            const parsed = parseReply(response.response, language);
            if (!parsed) continue;
            this.budget.record(estimateTokens(prompt) + estimateTokens(response.response || ''));
            this.cooldowns.delete(model.id);
            this.failures = 0;
            return { ...parsed, model: model.label, situation, facts };
          } catch (error) {
            const kind = classifyError(error);
            this.log(`ai: ${model.label} failed (${kind}): ${error.message}`);
            // The account or the request is the problem: every other model would fail the same way.
            if (kind === 'fatal') break;
            this.cooldowns.set(model.id, { until: this.now() + COOLDOWN_MS[kind], kind });
          }
        }
      }
      this.retryAt = this.now() + FAILURE_BACKOFF_MS[Math.min(this.failures, FAILURE_BACKOFF_MS.length - 1)];
      this.failures++;
      return null;
    } finally {
      this.inFlight = false;
    }
  }

  async consider(trigger, context = {}, { force = false, line = null } = {}) {
    const reaction = REACTIONS[trigger] || { salience: 0.5 };
    const settings = this.getSettings();
    const now = this.now();
    const talkMode = settings.chattiness in CHATTINESS ? CHATTINESS[settings.chattiness] : CHATTINESS.normal;
    const blocked = this.aiBlocked(trigger, reaction, force);
    const wantsAi = !blocked;
    const baseCooldown = (reaction.cooldownMin ?? 5) * (talkMode.cooldownScale ?? 1) * MINUTE;
    const cooldown = wantsAi && reaction.adaptive
      ? Math.min(baseCooldown, settings.ai.minIntervalMin * MINUTE)
      : baseCooldown;
    const gapSec = wantsAi ? Math.min(talkMode.gapSec, settings.ai.minIntervalMin * 60) : talkMode.gapSec;
    // A comment still on its way counts as just said, or another bubble would land right before it.
    const inGap = this.inFlight || now - this.lastBubbleAt < gapSec * 1000;
    if (!force) {
      if (now - (this.lastTrigger.get(trigger) || -Infinity) < cooldown) return null;
      if (reaction.salience < talkMode.floor) return null;
      // A scripted bubble must not block a fresh AI-eligible moment right after it (e.g. turn_start -> turn_done).
      if (!reaction.urgent && inGap && !(wantsAi && !this.lastBubbleWasAi)) return null;
    }
    this.lastTrigger.set(trigger, now);
    const language = this.getLanguage();
    const scriptKey = line || trigger;
    const canned = pickLine(language, scriptKey, context.vars);
    let result = null;
    if (wantsAi) {
      const reply = await this.generate(trigger, context, language, { force });
      if (reply) {
        this.recent.push(reply.line);
        if (this.recent.length > 4) this.recent.shift();
        result = { text: reply.line, mood: reply.mood, ai: true, model: reply.model, situation: reply.situation, facts: reply.facts, language };
      }
    }
    // If we only slipped past the bubble gap for AI, do not fall back to another scripted line inside the gap.
    if (!result && canned && (force || reaction.urgent || !inGap)) result = { ...canned, ai: false };
    if (!result) return null;
    this.lastBubbleAt = this.now();
    this.lastBubbleWasAi = result.ai;
    this.say(result, trigger);
    return result;
  }
}
