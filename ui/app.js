import { h, toast, ask, plural } from './dom.js';
import { createEditor } from './editor.js';
import { nameFinder, words } from '../lib/text.js';

const { world, app } = window.ww;
const KINDS = { chapter: 'Chapters', entry: 'World', thread: 'Threads', note: 'Inbox' };
const EMPTY = {
  chapter: ['No chapters yet', 'Each chapter is its own file. Names from your world get underlined as you write.', 'New chapter'],
  entry: ['Nothing in your world yet', 'Add people, places, factions and rules. Everything starts as an idea until you call it canon.', 'New entry'],
  thread: ['No plot threads yet', 'A thread is something you’ve promised the reader, like a locked box. Mark which chapters touch it, and it gets flagged when it’s been quiet for ten.', 'New thread'],
  note: ['Inbox is empty', 'Press ⌥⌘N in any app to save an idea here, then sort it when you have time.', 'New note'],
};

let state = {}, ov = { items: [] }, tab = 'chapter', filter = '', showRetired = false;
let cur = null, editor = null, timer = null, saving = Promise.resolve(true), peek = null;
const byId = id => ov.items.find(i => i.id === id);
const chapterName = c => (c.number != null ? `${c.number}. ` : '') + c.title;
const day = t => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// Runs something from a click and shows what went wrong, if anything did.
const act = fn => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };

// ---- saving ----

function change(changes, now) {
  Object.assign(cur.pending, changes);
  mark('Saving…');
  clearTimeout(timer);
  if (now) return save();
  timer = setTimeout(save, 700);
}
function mark(text, bad) { const m = document.querySelector('#saved'); if (m) { m.textContent = text; m.className = bad ? 'warn' : 'dim'; } }

function save() {
  clearTimeout(timer);
  saving = saving.then(saveNow, saveNow);
  return saving;
}
async function saveNow() {
  const c = cur;
  if (!c) return true;
  if (editor && c.typed) { c.pending.body = editor.text(); c.typed = false; }
  if (!Object.keys(c.pending).length) return true;
  const changes = c.pending;
  c.pending = {};
  try {
    let r = await world('save', c.item.id, c.item.rev, changes);
    if (r.conflict) {
      const pick = await ask('This file changed in another app', 'Keep the version on this screen, or use the other one? Whichever you don’t pick stays in History.', [['Use the other one', 'theirs'], ['Keep this one', 'mine', true]]);
      if (!pick) { c.pending = { ...changes, ...c.pending }; mark('Not saved', true); return false; }
      const theirs = r.current;
      r = await world('save', c.item.id, theirs.rev, { ...changes, body: changes.body ?? theirs.body });
      if (r.conflict) throw new Error('The file is still changing. Try again in a moment.');
      if (pick === 'theirs') {
        const old = (await world('history', r.item.id)).find(v => v.body === theirs.body);
        if (old) r.item = await world('restore', r.item.id, old.version);
        c.pending = {}; c.typed = false;
        c.item = r.item;
        await refresh();
        if (cur === c) show(c.item);
        return true;
      }
    }
    c.item = r.item;
    if (c === cur) app('remember', c.item.id);
    if (r.keptAlias) toast(`“${r.keptAlias}” stays as another name, because it’s still used in your files.`);
    await refresh();
    if (cur === c) {
      if ('title' in changes || 'number' in changes || 'status' in changes || 'type' in changes || 'aliases' in changes) drawHead();
      if (!Object.keys(c.pending).length && !c.typed) mark('Saved');
    }
    return true;
  } catch (e) {
    c.pending = { ...changes, ...c.pending };
    mark(`Not saved: ${e.message}`, true);
    return false;
  }
}

// Leaving a page saves it first. If that fails, nothing is thrown away without asking.
async function leave() {
  if (await save()) return true;
  const pick = await ask('This page couldn’t be saved', 'Your text can go to the clipboard so you can paste it somewhere safe.', [['Stay here', 'stay', true], ['Copy the text and leave', 'copy']]);
  if (pick !== 'copy') return false;
  if (editor) await navigator.clipboard.writeText(editor.text());
  cur.pending = {}; cur.typed = false;
  return true;
}

// ---- moving around ----

async function refresh() {
  ov = await world('overview');
  drawList();
  editor?.setNames(known());
  await drawPanel();
}
// Current entries come first, so a retired one never wins a shared name.
const known = () => ov.items.filter(i => i.kind === 'entry' && i.status !== 'retired' && i.id !== cur?.item.id);

const open = act(async id => {
  if (cur?.item.id === id) return;
  if (!await leave()) return;
  const item = await world('read', id);
  tab = item.kind;
  show(item);
  drawTabs(); drawList(); await drawPanel();
  app('remember', id);
});

function show(item) {
  editor?.destroy();
  editor = null;
  cur = item && { item, pending: {}, typed: false, unlocked: false, checking: false };
  peek = null;
  drawPage();
}

const create = act(async (kind, fields = {}) => {
  if (!state.open || !await leave()) return;
  cur = null;
  const item = await world('create', kind, kind === 'entry' ? { type: 'Character', ...fields } : fields);
  tab = kind; filter = ''; document.querySelector('#filter').value = '';
  show(item);
  drawTabs(); await refresh();
  app('remember', item.id);
  const title = document.querySelector('#title');
  if (title && !fields.title) { title.focus(); title.select(); } else editor.focus();
});

const remove = act(async () => {
  clearTimeout(timer);
  if (!await save()) return; // so Undo brings back the latest text
  const gone = await world('remove', cur.item.id);
  cur.pending = {}; cur.typed = false;
  show(null);
  await refresh();
  toast(`Deleted “${gone.title}”.`, 'Undo', act(async () => { const i = await world('undoRemove', gone.trash, gone.id); await refresh(); open(i.id); }));
});

// ---- sidebar ----

function drawFrame() {
  document.querySelector('#app').replaceChildren(
    h('aside', {},
      h('div', { class: 'top' }),
      h('button', { id: 'go', onclick: () => palette() }, 'Go to anything', h('kbd', {}, '⌘K')),
      h('nav', { id: 'tabs', 'aria-label': 'Sections' }),
      h('div', { class: 'row filter' }, h('input', { id: 'filter', type: 'search', placeholder: 'Filter', 'aria-label': 'Filter this list', oninput: e => { filter = e.target.value; drawList(); } }),
        h('button', { id: 'add', onclick: () => create(tab) })),
      h('div', { id: 'list' }), h('div', { id: 'foot' })),
    h('main', { id: 'page' }), h('section', { id: 'panel', 'aria-label': 'About this page' }));
  drawTabs();
}

function drawTabs() {
  const box = document.querySelector('#tabs');
  if (!box) return;
  const count = { note: ov.items.filter(i => i.kind === 'note').length, thread: ov.items.filter(i => i.state === 'stale').length, entry: ov.items.filter(i => i.rippleLeft).length };
  const say = { note: 'to sort', thread: 'gone quiet', entry: 'with changes to check' };
  box.replaceChildren(...Object.entries(KINDS).map(([k, label]) => h('button', { 'aria-current': k === tab && 'true', onclick: () => pickTab(k) }, label, count[k] ? h('span', { class: 'badge', title: `${count[k]} ${say[k]}` }, String(count[k])) : null)));
  document.querySelector('#add').textContent = EMPTY[tab][2];
}
function pickTab(k) { tab = k; filter = ''; document.querySelector('#filter').value = ''; drawTabs(); drawList(); if (!cur) drawPage(); }

function rowOf(i, main, sub, flag) {
  return h('button', { class: `item ${i.status === 'retired' || i.status === 'dropped' ? 'old' : ''}`, 'aria-current': cur?.item.id === i.id && 'page', onclick: () => open(i.id) },
    h('span', { class: 'name' }, main), sub && h('span', { class: 'sub' }, sub), flag && h('span', { class: 'sub warn' }, flag));
}

function drawList() {
  const box = document.querySelector('#list');
  if (!box) return;
  drawTabs();
  const q = filter.trim().toLowerCase();
  const all = ov.items.filter(i => i.kind === tab), old = all.filter(i => i.status === 'retired' || i.status === 'dropped').length;
  const items = all.filter(i => (showRetired || (i.status !== 'retired' && i.status !== 'dropped') || i.id === cur?.item.id) && (!q || [i.title, ...i.aliases].some(n => n.toLowerCase().includes(q))));
  const group = (title, list, row) => list.length ? [h('h2', {}, title), ...list.map(row)] : [];
  const abc = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true });
  let rows = [], foot = '';
  if (tab === 'chapter') {
    const chapterRow = c => rowOf(c, chapterName(c), [plural(c.words, 'word'), c.status !== 'draft' && c.status].filter(Boolean).join(', '));
    rows = items.sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || abc(a, b)).map(chapterRow);
    const live = all.filter(c => c.status !== 'retired');
    if (live.length) foot = `${plural(live.reduce((n, c) => n + c.words, 0), 'word')} in ${plural(live.length, 'chapter')}`;
  } else if (tab === 'entry') {
    const entryRow = e => rowOf(e, e.title, e.status !== 'canon' && e.status, e.rippleLeft && `${e.rippleLeft} to check`);
    rows = ov.types.flatMap(t => group(t, items.filter(i => i.type === t).sort(abc), entryRow));
  } else if (tab === 'thread') {
    const threadRow = t => rowOf(t, t.title, t.gap == null ? null : t.state === 'paid off' ? `Paid off in chapter ${t.steps.findLast(s => s.step === 'paid off').number ?? '?'}` : `Last seen in chapter ${t.last}`, t.state === 'stale' && `Quiet for ${t.gap} chapters`);
    rows = [['Gone quiet', 'stale'], ['Open', 'open'], ['Not planted yet', 'not planted'], ['Paid off', 'paid off'], ['Dropped', 'dropped']]
      .flatMap(([title, s]) => group(title, items.filter(i => i.state === s).sort((a, b) => (b.gap ?? 0) - (a.gap ?? 0) || abc(a, b)), threadRow));
  } else rows = items.sort((a, b) => b.id.localeCompare(a.id)).map(n => rowOf(n, n.title, day(n.changed)));
  const top = box.scrollTop;
  box.replaceChildren(...(rows.length ? rows : [h('p', { class: 'dim pad' }, q ? 'Nothing matches.' : 'Nothing here yet.')]));
  box.scrollTop = top;
  document.querySelector('#foot').replaceChildren(...[
    old ? h('label', {}, h('input', { type: 'checkbox', checked: showRetired, onchange: e => { showRetired = e.target.checked; drawList(); } }), ` Show ${plural(old, tab === 'thread' ? 'dropped thread' : 'retired one')}`) : null,
    foot && h('p', {}, foot),
    state.backupProblem ? h('p', { class: 'warn' }, `Backup failed: ${state.backupProblem}`) : null,
    state.demo ? h('p', {}, 'This is the sample. ', h('button', { class: 'quiet', onclick: () => go('newWorld') }, 'Start your own'))
      : state.open && !state.backup ? h('p', {}, 'No backup yet. ', h('button', { class: 'quiet', onclick: () => go('chooseBackup') }, 'Choose a folder')) : null].filter(Boolean));
}

// ---- page ----

function drawPage() {
  const page = document.querySelector('#page');
  document.querySelector('#app').classList.toggle('nopanel', !cur);
  if (!cur) {
    const [title, text, button] = EMPTY[tab], none = !ov.items.some(i => i.kind === tab);
    page.replaceChildren(h('div', { class: 'drag' }), h('div', { class: 'empty' }, h('h1', {}, none ? title : 'Nothing open'), h('p', {}, none ? text : 'Pick something from the list, or press ⌘K to find it.'), h('button', { class: 'main', onclick: () => create(tab) }, button)));
    return;
  }
  const { item } = cur, box = h('div', { id: 'text', class: item.kind });
  page.replaceChildren(h('div', { class: 'drag' }), h('header', { id: 'head' }), box);
  drawHead();
  editor = createEditor({ parent: box, body: item.body, readOnly: locked(), links: item.kind !== 'chapter',
    hint: { chapter: 'Start writing. Type [[ to insert a name.', entry: 'What’s true about this? Type [[ to link something.', thread: 'What did you promise the reader, and how might it pay off?', note: 'What’s the idea?' }[item.kind],
    onOpen: open, onChange() { cur.typed = true; change({}); drawCount(); } });
  editor.setNames(known());
  drawCount();
}
const locked = () => cur.item.broken || (cur.item.status === 'published' && !cur.unlocked);
function drawCount() { const c = document.querySelector('#count'); if (c) c.textContent = plural(words(editor.text()), 'word'); }

function drawHead() {
  const head = document.querySelector('#head'), { item } = cur, k = item.kind;
  const pick = (label, value, options, key) => h('select', { 'aria-label': label, disabled: item.broken, onchange: e => change({ [key]: e.target.value }, true) },
    options.map(o => { const el = h('option', { value: o }, o[0].toUpperCase() + o.slice(1)); el.selected = o === value; return el; }));
  const enter = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.target.blur(); if (e.target.id === 'title') editor.focus(); } };
  const active = document.activeElement?.id;
  head.replaceChildren(...[
    k === 'note' ? null : h('input', { id: 'title', value: item.title, disabled: item.broken, 'aria-label': 'Title', spellcheck: 'false', onkeydown: enter, onchange: e => change({ title: e.target.value }, true) }),
    h('div', { class: 'row meta' },
      k === 'chapter' && [h('label', {}, 'Chapter ', h('input', { id: 'number', type: 'number', min: '0', value: item.number ?? '', onkeydown: enter, onchange: e => change({ number: e.target.value === '' ? null : Number(e.target.value) }, true) })), pick('Status', item.status, ['draft', 'published', 'retired'], 'status')],
      k === 'entry' && [pick('Type', item.type, ov.types.includes(item.type) ? ov.types : [...ov.types, item.type], 'type'), pick('Status', item.status, ['idea', 'canon', 'retired'], 'status')],
      k === 'thread' && pick('Status', item.status, ['open', 'dropped'], 'status'),
      k === 'note' && [h('select', { 'aria-label': 'Turn into', onchange: e => fileNote(e.target.value) }, h('option', { value: '' }, 'Turn into…'), ov.types.map(t => h('option', { value: t }, t)), h('option', { value: 'thread' }, 'Plot thread')),
        h('button', { class: 'quiet', onclick: () => palette(act(async i => { if (await save()) await filed(await world('fileNote', cur.item.id, { id: i.id })); })) }, 'Add to something…')],
      h('span', { id: 'saved', class: 'dim' }), h('span', { class: 'gap' }), h('span', { id: 'count', class: 'dim' }),
      h('button', { class: 'quiet', onclick: showHistory }, 'History'), h('button', { class: 'quiet', onclick: remove }, 'Delete')),
    k === 'entry' && h('label', { class: 'aka' }, 'Also called ', h('input', { id: 'aka', value: item.aliases.join(', '), placeholder: 'other names, separated by commas', spellcheck: 'false', onkeydown: enter, onchange: e => change({ aliases: e.target.value.split(/[,，]/) }, true) })),
    item.broken && h('p', { class: 'note' }, 'The settings at the top of this file can’t be read, so it’s locked. Fix them in another editor.'),
    item.status === 'published' && !cur.unlocked && h('p', { class: 'note' }, 'Published, so readers may have seen it. ', h('button', { class: 'quiet', onclick: () => { cur.unlocked = true; editor.lock(false); drawHead(); editor.focus(); } }, 'Unlock to edit'))].filter(Boolean));
  if (active) document.getElementById(active)?.focus();
  if (editor) { editor.lock(locked()); drawCount(); }
}

const fileNote = act(async to => { if (to && await save()) await filed(await world('fileNote', cur.item.id, to === 'thread' ? { kind: 'thread' } : { kind: 'entry', type: to })); });
async function filed({ item }) {
  cur.pending = {}; cur.typed = false; cur = null;
  await refresh();
  await open(item.id);
}

const showHistory = act(async () => {
  if (!await save()) return;
  const id = cur.item.id, versions = await world('history', id), text = h('div', { class: 'old-text' });
  let picked = versions[0];
  const d = h('dialog', { class: 'wide', 'aria-label': 'History' }, h('h2', {}, 'History'));
  const list = h('div', { class: 'versions' });
  const draw = () => {
    list.replaceChildren(...versions.map(v => h('button', { class: 'item', 'aria-current': v === picked && 'true', onclick: () => { picked = v; draw(); } }, h('span', { class: 'name' }, day(v.at)), h('span', { class: 'sub' }, plural(v.words, 'word')))));
    text.textContent = picked?.body || 'This version was empty.';
  };
  if (versions.length) draw();
  d.append(versions.length ? h('div', { class: 'cols' }, list, text) : h('p', {}, 'No older versions yet. One is kept every few minutes while you edit.'),
    h('div', { class: 'row end' }, h('button', { onclick: () => d.close() }, 'Close'), versions.length ? h('button', { class: 'main', onclick: act(async () => {
      const item = await world('restore', id, picked.version);
      d.close(); show(item); await refresh();
      toast('Brought back. The text it replaced is in History too.');
    }) }, 'Bring back this version') : null));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
});

// ---- side panel ----

const quote = e => h('p', { class: 'quote' }, e.before, h('mark', {}, e.match), e.after);

async function drawPanel() {
  const panel = document.querySelector('#panel'), c = cur;
  if (!panel || !c) return;
  let parts;
  if (c.item.kind === 'chapter') parts = chapterPanel();
  else if (c.item.kind === 'note') parts = [h('h2', {}, 'Sort this idea'), h('p', { class: 'dim' }, 'Turn it into its own entry or thread, or add it to something you already have. A short first line becomes the title.')];
  else {
    const found = await world('mentions', c.item.id);
    if (cur !== c) return;
    parts = [...(c.item.kind === 'thread' ? threadSteps() : []), ...mentionList(found)];
  }
  const top = panel.scrollTop;
  panel.replaceChildren(h('div', { class: 'drag' }), ...parts.filter(Boolean));
  panel.scrollTop = top;
}

function chapterPanel() {
  const text = editor.text();
  const here = known().filter(e => { const f = nameFinder([e.title, ...e.aliases]); return f && text.search(f) !== -1; });
  const mine = t => cur.item.plants.includes(t.title) ? 'plants' : cur.item.touches.includes(t.title) ? 'touches' : cur.item.pays.includes(t.title) ? 'pays' : '';
  const threads = ov.items.filter(i => i.kind === 'thread' && (mine(i) || ['open', 'stale', 'not planted'].includes(i.state)))
    .sort((a, b) => !!mine(b) - !!mine(a) || (b.gap ?? -1) - (a.gap ?? -1));
  const setThread = act(async (t, step) => {
    if (!await save()) return drawPanel();
    const r = await world('setThread', cur.item.id, cur.item.rev, t.title, step || null);
    if (r.conflict) throw new Error('This file just changed in another app. Try again.');
    cur.item = r.item;
    await refresh();
  });
  return [
    h('h2', {}, 'In this chapter'),
    here.length ? h('ul', {}, here.map(e => h('li', {}, h('button', { class: 'item', 'aria-expanded': String(peek === e.id), onclick: () => { peek = peek === e.id ? null : e.id; drawPanel(); } }, h('span', { class: 'name' }, e.title), h('span', { class: 'sub' }, `${e.type}${e.status === 'idea' ? ', still an idea' : ''}`)),
      peek === e.id && h('div', { class: 'peek' }, h('p', {}, e.summary || 'Nothing written yet.'), h('button', { class: 'quiet', onclick: () => open(e.id) }, 'Open'))))) : h('p', { class: 'dim' }, 'Names from your world show up here as you use them.'),
    h('h2', {}, 'Plot threads'),
    threads.length ? h('ul', {}, threads.map(t => h('li', { class: 'thread' }, h('button', { class: 'item', onclick: () => open(t.id) }, h('span', { class: 'name' }, t.title), t.state === 'stale' && h('span', { class: 'sub warn' }, `Quiet for ${t.gap} chapters`)),
      h('select', { 'aria-label': `What this chapter does with “${t.title}”`, class: mine(t) ? 'set' : '', onchange: e => setThread(t, e.target.value) }, [['', 'Not here'], ['plants', 'Planted'], ['touches', 'Touched'], ['pays', 'Paid off']].map(([v, l]) => { const o = h('option', { value: v }, l); o.selected = v === mine(t); return o; }))))) : h('p', { class: 'dim' }, 'No open threads.'),
  ];
}

function threadSteps() {
  const t = byId(cur.item.id);
  return [h('h2', {}, 'Where it appears'), t?.steps.length ? h('ul', {}, t.steps.map(s => h('li', {}, h('button', { class: 'item', onclick: () => open(s.id) }, h('span', { class: 'name' }, chapterName(s)), h('span', { class: 'sub' }, s.step[0].toUpperCase() + s.step.slice(1)))))) : h('p', { class: 'dim' }, 'Not planted yet. Open a chapter and mark it there.'),
    t?.state === 'stale' && h('p', { class: 'warn' }, `Quiet for ${t.gap} chapters.`)];
}

function mentionList(found) {
  const id = cur.item.id, left = found.filter(m => m.toCheck).length;
  if (left) cur.checking = true;
  const start = act(async () => { if (!await save()) return; await world('rippleStart', id); cur.checking = true; await refresh(); });
  return [
    h('h2', {}, found.length ? `Mentioned in ${plural(found.length, 'place')}` : 'Mentioned in'),
    !found.length && h('p', { class: 'dim' }, 'Nothing mentions this yet.'),
    cur.checking && found.length ? h('p', { class: left ? 'warn' : 'dim' }, left ? `${left} left to check against your change.` : 'All checked.') : null,
    found.length && !left ? h('button', { onclick: start, title: 'Lists every mention so you can check each one still fits' }, 'I changed something here') : null,
    h('ul', {}, found.map(m => h('li', { class: m.toCheck ? 'todo' : '' },
      h('div', { class: 'row' }, cur.checking && h('input', { type: 'checkbox', checked: !m.toCheck, 'aria-label': `${m.title} still fits`, onchange: act(async e => { await world('rippleCheck', id, m.id, e.target.checked); await refresh(); }) }),
        h('button', { class: 'item', onclick: () => open(m.id) }, h('span', { class: 'name' }, m.kind === 'chapter' ? chapterName(m) : m.title), m.status === 'published' ? h('span', { class: 'sub warn' }, 'Published') : h('span', { class: 'sub' }, m.count > 1 ? `${m.count} times` : ''))),
      m.excerpts.slice(0, 2).map(quote)))),
  ].filter(Boolean);
}

// ---- go to anything ----

function palette(choose) {
  if (!state.open || document.querySelector('dialog[open]')) return;
  let results = [], at = 0, asked = 0;
  const list = h('div', { class: 'results', role: 'listbox', id: 'results' });
  const input = h('input', { type: 'text', placeholder: choose ? 'Add it to which entry, thread or chapter?' : 'Search names and text', 'aria-label': 'Search', role: 'combobox', 'aria-controls': 'results', 'aria-expanded': 'true' });
  const d = h('dialog', { class: 'palette', 'aria-label': 'Go to anything' }, input, list);
  const run = i => { const r = results[i]; if (!r) return; d.close(); r.make ? create('entry', { title: r.make }) : (choose ?? (x => open(x.id)))(r); };
  const draw = () => {
    list.replaceChildren(...results.map((r, i) => h('button', { class: 'item', role: 'option', id: `r${i}`, 'aria-selected': String(i === at), tabindex: '-1', onclick: () => run(i) },
      r.make ? `Add “${r.make}” to your world` : [h('span', { class: 'name' }, r.kind === 'chapter' ? chapterName(r) : r.title), h('span', { class: 'sub' }, [r.type ?? { chapter: 'Chapter', thread: 'Thread', note: 'Inbox' }[r.kind], r.status === 'retired' && 'retired', r.matched && `also “${r.matched}”`].filter(Boolean).join(', ')), r.excerpt && quote(r.excerpt)])));
    input.setAttribute('aria-activedescendant', results.length ? `r${at}` : '');
    list.children[at]?.scrollIntoView({ block: 'nearest' });
  };
  const look = act(async () => {
    const mine = ++asked, q = input.value.trim();
    let found = q ? await world('search', q) : [...ov.items].sort((a, b) => b.changed - a.changed).slice(0, 8);
    if (mine !== asked) return;
    if (choose) found = found.filter(i => i.kind !== 'note' && !i.broken);
    results = !choose && q && !found.some(r => r.kind === 'entry' && r.title.toLowerCase() === q.toLowerCase()) ? [...found, { make: q }] : found;
    at = 0;
    draw();
  });
  input.oninput = look;
  input.onkeydown = e => {
    if (e.isComposing) return;
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move && results.length) { e.preventDefault(); at = (at + move + results.length) % results.length; draw(); }
    if (e.key === 'Enter') { e.preventDefault(); run(at); }
  };
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  document.body.append(d);
  d.showModal();
  look();
}

// ---- start ----

// Opening a different world saves the page first.
const go = act(async name => {
  if (cur && !await leave()) return;
  const before = ov.dir;
  state = await app(name);
  if (!state.open) return;
  const next = await world('overview');
  if (next.dir !== before || name === 'sample') { cur = null; editor?.destroy(); editor = null; await start(); } else { await refresh(); if (name === 'chooseBackup' && state.backup) toast('Backed up. This now happens every time you open or close WriteWorlds.'); }
});

function welcome() {
  document.querySelector('#app').className = 'welcome';
  document.querySelector('#app').replaceChildren(h('div', { class: 'drag' }), h('div', { class: 'hello' }, h('h1', {}, 'WriteWorlds'),
    state.missing ? h('p', { class: 'warn' }, `Can’t find your last world at ${state.missing}. If it’s on another disk, connect it and reopen the app.`)
      : h('p', {}, 'Write your chapters next to the world they happen in. Everything is saved as plain text files in a folder you choose.'),
    h('div', { class: 'row' }, h('button', { class: 'main', onclick: () => go('newWorld') }, 'New world'), h('button', { onclick: () => go('openFolder') }, 'Open a folder'), h('button', { class: 'quiet', onclick: () => go('sample') }, 'Look around a sample'))));
}

async function start() {
  state = await app('state');
  if (!state.open) return welcome();
  document.querySelector('#app').className = '';
  ov = await world('overview');
  document.title = ov.name;
  drawFrame();
  const last = byId(state.last) ?? ov.items.filter(i => i.kind === 'chapter' && i.status !== 'retired').sort((a, b) => (b.number ?? 0) - (a.number ?? 0))[0];
  cur = null;
  if (last) await open(last.id); else { tab = 'chapter'; drawTabs(); drawList(); drawPage(); }
}

window.ww.on(async (name, data) => {
  if (name === 'flush') { window.ww.flushed(cur ? await save() : true); return; }
  if (name === 'problem') toast(data);
  if (name === 'changed' && state.open) {
    await refresh().catch(e => toast(e.message));
    const now = cur && byId(cur.item.id);
    if (cur && now && now.rev !== cur.item.rev && !cur.typed && !Object.keys(cur.pending).length) { const c = cur, item = await world('read', c.item.id); if (cur === c && !c.typed) { show(item); drawPanel(); } }
  }
  if (name === 'menu') {
    if (['newWorld', 'openFolder', 'chooseBackup'].includes(data)) return go(data);
    if (!state.open || document.querySelector('dialog[open]')) return;
    if (data === 'search') palette();
    else if (data === 'focus') document.querySelector('#app').classList.toggle('focus');
    else if (data.startsWith('tab-')) pickTab(data.slice(4));
    else create(data);
  }
});
window.addEventListener('blur', () => { if (cur) save(); });
start().catch(e => toast(e.message));
