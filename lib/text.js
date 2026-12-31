// Reading and searching Markdown files. No file access here.
import { parse, stringify } from 'yaml';

// A file is optional settings between two --- lines, then the text.
export function parseFile(raw) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!m) return { data: {}, body: raw };
  let data;
  try { data = parse(m[1]) ?? {}; } catch { return { data: {}, body: raw, broken: true }; }
  // Text can open with a --- divider, which isn't a settings block.
  if (typeof data !== 'object' || Array.isArray(data)) return { data: {}, body: raw };
  return { data, body: raw.slice(m[0].length).replace(/^\r?\n/, '') };
}

export const formatFile = (data, body) => `---\n${stringify(data, { lineWidth: 0 })}---\n\n${body}`;

export const words = text => (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const noSpaces = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

// Finds whole names, longest first. Capitals must match, so "Mark" doesn't find "mark".
// Chinese and Japanese don't put spaces around names, so those match anywhere.
export function nameFinder(names) {
  const list = [...new Set(names.map(n => n.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length) return null;
  return new RegExp(list.map(n => noSpaces.test(n) ? esc(n) : `(?<![\\p{L}\\p{N}])${esc(n)}(?![\\p{L}\\p{N}])`).join('|'), 'gu');
}

export function excerpt(text, at, length, around = 70) {
  let from = Math.max(0, at - around), to = Math.min(text.length, at + length + around);
  if (from > 0) { const s = text.indexOf(' ', from); if (s !== -1 && s < at) from = s + 1; }
  if (to < text.length) { const s = text.lastIndexOf(' ', to); if (s > at + length) to = s; }
  const clean = s => s.replace(/\s+/g, ' ');
  return {
    before: (from > 0 ? '…' : '') + clean(text.slice(from, at)),
    match: text.slice(at, at + length),
    after: clean(text.slice(at + length, to)) + (to < text.length ? '…' : ''),
  };
}

// The first real paragraph, for hover cards.
export const summary = body => {
  const p = body.split(/\n\s*\n/).map(s => s.trim()).find(s => s && !s.startsWith('#')) ?? '';
  const plain = p.replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\s+/g, ' ');
  return plain.length > 220 ? plain.slice(0, 219).trimEnd() + '…' : plain;
};
