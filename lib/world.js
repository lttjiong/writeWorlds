// A world is a folder of Markdown files. This is the only code that touches them,
// and it doesn't need the app, so other tools can use it too.
//   chapters/  world/  threads/  inbox/      the writing
//   .writeworlds/history  .writeworlds/trash         old versions and deleted files
//   .writeworlds/ripples.json                    ripple checks in progress
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseFile, formatFile, words, nameFinder, excerpt, summary } from './text.js';

export const TYPES = ['Character', 'Place', 'Faction', 'Item', 'Rule', 'Event', 'Other'];
export const STATUSES = { chapter: ['draft', 'published', 'retired'], entry: ['idea', 'canon', 'retired'], thread: ['open', 'dropped'], note: [] };
const DIRS = { chapter: 'chapters', entry: 'world', thread: 'threads', note: 'inbox' };
const LISTS = ['aliases', 'plants', 'touches', 'pays'];
const STALE_AFTER = 10;
const SNAPSHOT_EVERY = 5 * 60e3;
const DAY = 864e5;

const revOf = raw => createHash('sha1').update(raw).digest('hex').slice(0, 16);
const stamp = (t = Date.now()) => new Date(t).toISOString().replace(/[:.]/g, '-').slice(0, 23);
const stampTime = s => Date.parse(s.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3}).*/, 'T$1:$2:$3.$4Z'));
const fileName = title => title.replace(/[/\\:*?"<>|#^[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80).trim() || 'Untitled';
const list = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(String).map(s => s.trim()).filter(Boolean);
const fail = message => { throw new Error(message); };

export class World {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.items = new Map();
    for (const d of Object.values(DIRS)) fs.mkdirSync(path.join(this.dir, d), { recursive: true });
    this.refresh();
    this.ripples = this.#json('ripples.json', {});
  }

  // ---- files ----

  #abs(...p) { return path.join(this.dir, ...p); }
  #own(...p) { return this.#abs('.writeworlds', ...p); }
  #json(name, fallback) {
    try { return JSON.parse(fs.readFileSync(this.#own(name), 'utf8')); } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      // Never lose the file just because it can't be read.
      fs.renameSync(this.#own(name), this.#own(`${name}.unreadable-${stamp()}`));
      return fallback;
    }
  }
  #write(file, text) {
    // Write to one side, then swap, so a crash never leaves half a file.
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
  }
  #saveRipples() { this.#write(this.#own('ripples.json'), JSON.stringify(this.ripples, null, 2)); }

  #get(id) { return this.items.get(id) ?? fail('That file isn’t there any more.'); }

  #load(id, kind, raw, stat) {
    const { data, body, broken } = parseFile(raw);
    let title = data.title == null ? '' : String(data.title).trim();
    let number = Number.isFinite(Number(data.number)) && data.number != null ? Number(data.number) : null;
    if (kind === 'note') title = body.trim().split('\n')[0].replace(/^#+\s*/, '').slice(0, 80) || 'Empty note';
    if (!title) {
      title = path.basename(id, '.md');
      const m = kind === 'chapter' && /^(\d+)[\s._-]+(.+)$/.exec(title);
      if (m) { number ??= Number(m[1]); title = m[2]; }
    }
    const allowed = STATUSES[kind];
    const item = { id, kind, title, number, body, raw, data, broken: !!broken, rev: revOf(raw), mtime: stat.mtimeMs, size: stat.size,
      status: allowed.includes(data.status) ? data.status : allowed[0], words: words(body) };
    if (kind === 'entry') item.type = String(data.type ?? 'Other');
    for (const k of LISTS) item[k] = list(data[k]);
    this.items.set(id, item);
    return item;
  }

  // Picks up changes made by other apps. Returns the ids that changed.
  refresh() {
    const seen = new Set(), changed = [];
    const walk = (rel, kind) => {
      let found;
      try { found = fs.readdirSync(this.#abs(rel), { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
      for (const f of found) {
        if (f.name.startsWith('.')) continue;
        const id = `${rel}/${f.name}`;
        if (f.isDirectory()) { walk(id, kind); continue; }
        if (!f.isFile() || !f.name.endsWith('.md')) continue;
        try {
          const stat = fs.statSync(this.#abs(id)), old = this.items.get(id);
          seen.add(id);
          if (old && old.mtime === stat.mtimeMs && old.size === stat.size) continue;
          const raw = fs.readFileSync(this.#abs(id), 'utf8');
          if (old?.raw === raw) { old.mtime = stat.mtimeMs; continue; }
          this.#load(id, kind, raw, stat).external = true;
          changed.push(id);
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
    };
    for (const [kind, d] of Object.entries(DIRS)) walk(d, kind);
    for (const id of [...this.items.keys()]) if (!seen.has(id)) { this.items.delete(id); changed.push(id); }
    return changed;
  }

  #snapshot(item, force) {
    const dir = this.#own('history', item.id);
    fs.mkdirSync(dir, { recursive: true });
    const old = fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort();
    const last = old.at(-1), now = Date.now();
    if (!force && last && now - stampTime(last) < SNAPSHOT_EVERY) return;
    fs.writeFileSync(path.join(dir, `${stamp(now)}.md`), item.raw);
    // After a week, keep only the last version of each day.
    old.forEach((f, i) => {
      if (now - stampTime(f) > 7 * DAY && old[i + 1]?.slice(0, 10) === f.slice(0, 10)) fs.rmSync(path.join(dir, f));
    });
  }

  #put(item, data, body, force) {
    const raw = formatFile(data, body);
    if (raw === item.raw) return item;
    if (item.broken) fail('The settings at the top of this file can’t be read. Fix them in another editor first, so nothing is lost.');
    // A big deletion always keeps the old version, however recent the last one is.
    this.#snapshot(item, force || item.external || body.length < item.body.length * 0.7);
    this.#write(this.#abs(item.id), raw);
    return this.#load(item.id, item.kind, raw, fs.statSync(this.#abs(item.id)));
  }

  #free(kind, dir, title, number, current) {
    const base = (kind === 'chapter' && number != null ? `${String(number).padStart(3, '0')} ` : '') + fileName(title);
    for (let i = 1; ; i++) {
      const id = `${dir}/${base}${i > 1 ? ` ${i}` : ''}.md`;
      // A Mac treats "Mara.md" and "mara.md" as one file.
      if (id.toLowerCase() === current?.toLowerCase() || !fs.existsSync(this.#abs(id))) return id;
    }
  }

  #move(item, id) {
    if (id === item.id) return item;
    fs.renameSync(this.#abs(item.id), this.#abs(id));
    const from = this.#own('history', item.id), to = this.#own('history', id);
    if (fs.existsSync(from) && !fs.existsSync(to)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); }
    this.items.delete(item.id);
    if (this.ripples[item.id]) { this.ripples[id] = this.ripples[item.id]; delete this.ripples[item.id]; }
    for (const r of Object.values(this.ripples)) r.left = r.left.map(x => x === item.id ? id : x);
    this.#saveRipples();
    return this.#load(id, item.kind, item.raw, fs.statSync(this.#abs(id)));
  }

  // ---- reading ----

  #public(item) {
    const { raw, data, body, mtime, size, external, ...rest } = item;
    return { ...rest, changed: mtime };
  }

  overview() {
    const all = [...this.items.values()];
    const chapters = all.filter(i => i.kind === 'chapter' && i.status !== 'retired');
    const now = Math.max(0, ...chapters.map(c => c.number ?? 0));
    return {
      name: path.basename(this.dir), dir: this.dir, types: [...new Set([...TYPES, ...all.filter(i => i.type).map(i => i.type)])],
      items: all.map(i => {
        const o = this.#public(i);
        if (i.kind === 'entry') o.summary = summary(i.body);
        if (i.kind === 'thread') Object.assign(o, this.#thread(i, chapters, now));
        const left = this.#rippleLeft(i);
        if (left.length) o.rippleLeft = left.length;
        return o;
      }),
    };
  }

  #thread(t, chapters, now) {
    const steps = [];
    for (const c of chapters) for (const [k, step] of [['plants', 'planted'], ['touches', 'touched'], ['pays', 'paid off']])
      if (c[k].includes(t.title)) steps.push({ id: c.id, title: c.title, number: c.number, step });
    steps.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    const last = steps.at(-1)?.number ?? null;
    const gap = last == null ? null : now - last;
    const state = t.status === 'dropped' ? 'dropped' : steps.some(s => s.step === 'paid off') ? 'paid off'
      : !steps.length ? 'not planted' : gap >= STALE_AFTER ? 'stale' : 'open';
    return { steps, last, gap, state };
  }

  read(id) {
    const i = this.#get(id);
    return { ...this.#public(i), body: i.body };
  }

  #names(i) { return i.kind === 'entry' ? [i.title, ...i.aliases] : i.kind === 'thread' ? [i.title] : []; }

  mentions(id) {
    const item = this.#get(id), find = nameFinder(this.#names(item));
    if (!find) return [];
    const left = new Set(this.#rippleLeft(item)), out = [];
    for (const s of this.items.values()) {
      if (s.id === id || s.status === 'retired') continue;
      const hits = [...s.body.matchAll(find)];
      if (!hits.length) continue;
      out.push({ id: s.id, kind: s.kind, title: s.title, number: s.number, status: s.status, type: s.type, count: hits.length,
        toCheck: left.has(s.id), excerpts: hits.slice(0, 3).map(h => excerpt(s.body, h.index, h[0].length)) });
    }
    const order = ['chapter', 'entry', 'thread', 'note'];
    return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (a.number ?? 0) - (b.number ?? 0) || a.title.localeCompare(b.title));
  }

  search(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (const i of this.items.values()) {
      const name = [i.title, ...i.aliases].find(n => n.toLowerCase().includes(q));
      const body = i.body.toLowerCase(), at = body.indexOf(q);
      if (!name && at === -1) continue;
      const score = (name ? (name.toLowerCase() === q ? 4 : name.toLowerCase().startsWith(q) ? 3 : 2) : 0) - (i.status === 'retired' ? 5 : 0);
      out.push({ ...this.#public(i), score, matched: name && name !== i.title ? name : null,
        // Lowercasing can change the length of a few letters, so check the position still fits.
        excerpt: at === -1 || body.length !== i.body.length ? null : excerpt(i.body, at, q.length, 50) });
    }
    return out.sort((a, b) => b.score - a.score || b.changed - a.changed).slice(0, 40);
  }

  // ---- changing ----

  create(kind, { title = 'Untitled', body = '', ...fields } = {}) {
    if (!DIRS[kind]) fail('Unknown kind of file.');
    const data = kind === 'note' ? { captured: new Date().toISOString() } : { title: String(title).trim() || 'Untitled' };
    if (kind === 'chapter') data.number = fields.number ?? Math.max(0, ...[...this.items.values()].filter(i => i.kind === 'chapter' && i.status !== 'retired').map(i => i.number ?? 0)) + 1;
    if (kind === 'entry') data.type = fields.type ?? 'Other';
    if (kind !== 'note') data.status = STATUSES[kind].includes(fields.status) ? fields.status : STATUSES[kind][0];
    const id = this.#free(kind, DIRS[kind], kind === 'note' ? stamp() : data.title, data.number);
    const raw = formatFile(data, body);
    this.#write(this.#abs(id), raw);
    this.#load(id, kind, raw, fs.statSync(this.#abs(id)));
    return this.read(id);
  }

  // `rev` is the version being replaced. If another app changed the file since, nothing is
  // written and the caller decides; saving again with the new rev keeps the other in history.
  save(id, rev, changes) {
    this.refresh();
    let item = this.#get(id);
    if (rev !== item.rev) return { conflict: true, current: this.read(id) };
    const data = { ...item.data }, before = item;
    let body = changes.body ?? item.body;
    if ('title' in changes) data.title = String(changes.title).trim() || item.title;
    if ('number' in changes) { if (Number.isFinite(changes.number)) data.number = changes.number; else delete data.number; }
    if ('status' in changes) data.status = STATUSES[item.kind].includes(changes.status) ? changes.status : fail('Unknown status.');
    if ('type' in changes && item.kind === 'entry') data.type = String(changes.type);
    for (const k of LISTS) if (k in changes) { const v = list(changes[k]); if (v.length) data[k] = [...new Set(v)]; else delete data[k]; }
    // Files made elsewhere may have no settings. Only add them when a setting changes.
    if (Object.keys(changes).length === 1 && 'body' in changes && !Object.keys(item.data).length && !item.broken) {
      if (body !== item.body) { this.#snapshot(item, item.external || body.length < item.body.length * 0.7); this.#write(this.#abs(id), body); item = this.#load(id, item.kind, body, fs.statSync(this.#abs(id))); }
      return { item: this.read(id) };
    }
    const renamed = 'title' in changes && data.title !== before.title;
    let keptAlias = null;
    if (renamed && item.kind === 'entry') {
      // Chapters may still use the old name, so keep finding them.
      const find = nameFinder([before.title]);
      if ([...this.items.values()].some(s => s.id !== id && s.body.replace(/\[\[[^\]]*\]\]/g, '').match(find))) {
        data.aliases = [...new Set([...list(data.aliases), before.title])];
        keptAlias = before.title;
      }
    }
    item = this.#put(item, data, body);
    if (item.kind !== 'note' && (renamed || item.number !== before.number)) {
      item = this.#move(item, this.#free(item.kind, path.posix.dirname(id), item.title, item.number, id));
    }
    if (renamed && item.kind !== 'chapter') this.#relink(item, before.title);
    if (item.kind === 'entry' && before.status === 'canon' && item.status !== 'canon') this.rippleStart(item.id);
    return { item: this.read(item.id), keptAlias };
  }

  #relink(item, old) {
    // Another entry may share the old name, and its links must stay as they are.
    if ([...this.items.values()].some(i => i.id !== item.id && i.kind !== 'chapter' && i.kind !== 'note' && i.title === old)) return;
    for (const s of [...this.items.values()]) {
      const body = s.body.split(`[[${old}]]`).join(`[[${item.title}]]`);
      const data = { ...s.data };
      let changed = body !== s.body;
      if (item.kind === 'thread' && s.kind === 'chapter') for (const k of ['plants', 'touches', 'pays'])
        if (s[k].includes(old)) { data[k] = s[k].map(t => t === old ? item.title : t); changed = true; }
      if (changed && !s.broken) this.#put(s, data, body);
    }
  }

  // Marks what a chapter does with a thread: 'plants', 'touches', 'pays' or null.
  setThread(chapterId, rev, title, step) {
    const c = this.#get(chapterId), changes = {};
    for (const k of ['plants', 'touches', 'pays']) changes[k] = c[k].filter(t => t !== title).concat(k === step ? [title] : []);
    return this.save(chapterId, rev, changes);
  }

  remove(id) {
    const item = this.#get(id), trash = `${stamp()} ${path.basename(id)}`;
    fs.mkdirSync(this.#own('trash'), { recursive: true });
    fs.renameSync(this.#abs(id), this.#own('trash', trash));
    this.items.delete(id);
    return { trash, id, title: item.title };
  }

  undoRemove(trash, id) {
    if (path.basename(trash) !== trash) fail('Unknown file.');
    const kind = Object.keys(DIRS).find(k => id.startsWith(`${DIRS[k]}/`)) ?? fail('Unknown file.');
    if (id.split('/').includes('..') || fs.existsSync(this.#abs(id))) fail('Another file has that name now. The deleted one is still in .writeworlds/trash.');
    fs.renameSync(this.#own('trash', trash), this.#abs(id));
    return this.#public(this.#load(id, kind, fs.readFileSync(this.#abs(id), 'utf8'), fs.statSync(this.#abs(id))));
  }

  // ---- inbox ----

  capture(text) { return text.trim() ? this.create('note', { body: text.trim() + '\n' }) : null; }

  // Turns a note into something: a new entry or thread, or text added to an existing file.
  fileNote(id, to) {
    const note = this.#get(id);
    if (note.kind !== 'note') fail('That isn’t an inbox note.');
    let result;
    if (to.id) {
      const t = this.#get(to.id);
      result = this.#put(t, { ...t.data }, `${t.body.trimEnd()}\n\n${note.body.trim()}\n`.trimStart(), true);
    } else {
      const text = note.body.trim(), first = text.split('\n')[0].trim();
      // A short first line is a title. A long one is the idea itself.
      const short = first.length <= 60;
      result = this.create(to.kind, { type: to.type, title: short ? first.replace(/^#+\s*/, '') : first.slice(0, 50).replace(/\s+\S*$/, ''), body: short ? text.slice(first.length).trim() + '\n' : text + '\n' });
    }
    return { item: this.read(result.id), ...this.remove(id), id: result.id };
  }

  // ---- ripple check ----

  #rippleLeft(item) {
    const r = this.ripples[item.id];
    if (!r) return [];
    // Editing the name out of a file settles it too.
    const find = nameFinder(this.#names(item));
    return r.left.filter(id => { const s = this.items.get(id); return s && s.status !== 'retired' && s.body.search(find) !== -1; });
  }

  rippleStart(id) {
    const left = this.mentions(id).map(m => m.id);
    if (left.length) this.ripples[id] = { started: new Date().toISOString(), left };
    else delete this.ripples[id];
    this.#saveRipples();
    return left.length;
  }

  rippleCheck(id, source, checked) {
    const r = this.ripples[id];
    if (!r) return 0;
    r.left = r.left.filter(x => x !== source).concat(checked ? [] : [source]);
    const left = this.#rippleLeft(this.#get(id)).length;
    // Finished checks stay until the next change, so a wrong tick can be undone.
    this.#saveRipples();
    return left;
  }

  // ---- history and backup ----

  history(id) {
    this.#get(id);
    const dir = this.#own('history', id);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort().reverse().map(f => {
      const { body } = parseFile(fs.readFileSync(path.join(dir, f), 'utf8'));
      return { version: f, at: stampTime(f), words: words(body), body };
    });
  }

  // Brings back the text of an old version. Name and settings stay as they are now.
  restore(id, version) {
    const item = this.#get(id);
    const v = this.history(id).find(h => h.version === version) ?? fail('That version isn’t there any more.');
    this.#put(item, { ...item.data }, v.body, true);
    return this.read(id);
  }

  // One dated copy a day, in a folder of your choice. Keeps the last 30.
  backup(target) {
    if (!this.items.size) return null;
    const rel = path.relative(this.dir, path.resolve(target));
    if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) fail('Choose a backup folder outside the world’s own folder.');
    const root = path.join(target, `${path.basename(this.dir)} backups`), now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const tmp = path.join(root, `.${today}.tmp`), dest = path.join(root, today);
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const d of Object.values(DIRS)) if (fs.existsSync(this.#abs(d))) fs.cpSync(this.#abs(d), path.join(tmp, d), { recursive: true });
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
    const days = fs.readdirSync(root).filter(f => /^\d{4}-\d\d-\d\d$/.test(f)).sort();
    for (const old of days.slice(0, -30)) fs.rmSync(path.join(root, old), { recursive: true });
    return dest;
  }
}
