// History of her AI remarks: keeps each comment together with the scrubbed summary she saw, so
// the user can catch up on missed bubbles and continue chatting about any of them.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const MAX_REMARKS = 60;

const clip = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function sanitizeEntry(item, fallbackAt) {
  if (!item || typeof item !== 'object') return null;
  const text = clip(item.text, 400);
  if (!text) return null;
  const facts = Array.isArray(item.facts)
    ? item.facts.filter(line => typeof line === 'string').map(line => line.trim().slice(0, 1200)).filter(Boolean).slice(0, 20)
    : [];
  return {
    id: clip(item.id, 32) || randomUUID().slice(0, 8),
    at: Number.isFinite(Number(item.at)) ? Number(item.at) : fallbackAt,
    trigger: clip(item.trigger, 40),
    language: item.language === 'zhs' ? 'zhs' : 'en',
    situation: clip(item.situation, 160),
    facts,
    text,
    mood: clip(item.mood, 24) || null,
    model: clip(item.model, 80),
  };
}

const clone = item => ({ ...item, facts: [...item.facts] });

export class RemarkLog {
  constructor(file, { limit = MAX_REMARKS, now = Date.now } = {}) {
    this.file = file;
    this.limit = Math.max(1, Math.round(limit));
    this.now = now;
    this.items = [];
    if (file) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        if (Array.isArray(parsed)) {
          for (const raw of parsed.slice(-this.limit)) {
            const entry = sanitizeEntry(raw, now());
            if (entry) this.items.push(entry);
          }
        }
      } catch { /* First run or unreadable: start empty. */ }
    }
  }

  add(entry) {
    const clean = sanitizeEntry({ ...entry, id: entry?.id || randomUUID().slice(0, 8), at: entry?.at ?? this.now() }, this.now());
    if (!clean) return null;
    this.items.push(clean);
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
    this.save();
    return clone(clean);
  }

  get(id) {
    const target = String(id || '');
    const found = this.items.find(item => item.id === target);
    return found ? clone(found) : null;
  }

  list() {
    return this.items.slice().reverse().map(clone);
  }

  clear() {
    this.items = [];
    this.save();
    return [];
  }

  save() {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temporary = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(this.items));
      renameSync(temporary, this.file);
    } catch { /* History is a convenience; failing to save must not stop the pet. */ }
  }
}
