import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { World } from '../lib/world.js';
import { parseFile, nameFinder, words } from '../lib/text.js';

const make = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'writeworlds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, w: new World(path.join(dir, 'w')) };
};
const thread = (w, title) => w.overview().items.find(i => i.kind === 'thread' && i.title === title);

test('names match whole words and capitals, and Chinese without spaces', () => {
  const hits = (names, s) => [...s.matchAll(nameFinder(names))].map(m => m[0]);
  assert.deepEqual(hits(['Mara', 'Mara Quill'], 'Mara Quill met Mara. Maraschino, mara, Mara’s.'), ['Mara Quill', 'Mara', 'Mara']);
  assert.deepEqual(hits(['李明'], '她叫李明。李明说'), ['李明', '李明']);
  assert.deepEqual(hits(['Élan'], 'Élan, xÉlan'), ['Élan']);
});

test('settings are read, and a --- divider in the text is not settings', () => {
  assert.deepEqual(parseFile('---\ntitle: A\n---\n\nhi'), { data: { title: 'A' }, body: 'hi' });
  assert.equal(parseFile('---\nSome prose\n---\nmore').body, '---\nSome prose\n---\nmore');
  assert.equal(parseFile('---\na: [\n---\nx').broken, true);
  assert.equal(words('Mother-in-law’s cat, 2 times'), 4);
});

test('files round-trip, keep unknown settings, and survive a reopen', t => {
  const { w } = make(t);
  const e = w.create('entry', { title: 'Mara: Quill/2', type: 'Character', body: 'x\n' });
  assert.equal(e.id, 'world/Mara Quill 2.md');
  const f = path.join(w.dir, e.id);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('type:', 'cssclass: fancy\ntype:'));
  w.refresh();
  const r = w.save(e.id, w.read(e.id).rev, { body: 'new\n', aliases: ['Quill', ' ', 'Quill'] });
  assert.deepEqual(r.item.aliases, ['Quill']);
  assert.match(fs.readFileSync(f, 'utf8'), /cssclass: fancy/);
  assert.equal(new World(w.dir).read(e.id).body, 'new\n');
});

test('a change made in another app is never overwritten silently', t => {
  const { w } = make(t);
  const c = w.create('chapter', { title: 'One', body: 'first\n' });
  const f = path.join(w.dir, c.id);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('first', 'from elsewhere'));
  const r = w.save(c.id, c.rev, { body: 'mine\n' });
  assert.equal(r.conflict, true);
  assert.equal(r.current.body, 'from elsewhere\n');
  w.save(c.id, r.current.rev, { body: 'mine\n' });
  assert.equal(w.history(c.id)[0].body, 'from elsewhere\n');
});

test('a file with unreadable settings is left alone', t => {
  const { w } = make(t);
  const raw = '---\na: [\n---\nkeep me';
  fs.writeFileSync(path.join(w.dir, 'world/Bad.md'), raw);
  w.refresh();
  assert.throws(() => w.save('world/Bad.md', w.read('world/Bad.md').rev, { body: 'x' }), /can’t be read/);
  assert.equal(fs.readFileSync(path.join(w.dir, 'world/Bad.md'), 'utf8'), raw);
});

test('plain files from another editor work and gain no settings from typing', t => {
  const { w } = make(t);
  fs.writeFileSync(path.join(w.dir, 'chapters/07 The Ferry.md'), 'Rain.');
  w.refresh();
  const c = w.read('chapters/07 The Ferry.md');
  assert.deepEqual([c.number, c.title, c.status], [7, 'The Ferry', 'draft']);
  w.save(c.id, c.rev, { body: 'Rain fell.' });
  assert.equal(fs.readFileSync(path.join(w.dir, c.id), 'utf8'), 'Rain fell.');
});

test('threads: planted, touched, stale, paid, and unaffected by retired chapters', t => {
  const { w } = make(t);
  w.create('thread', { title: 'The locked box' });
  assert.equal(thread(w, 'The locked box').state, 'not planted');
  const one = w.create('chapter', { title: 'One' });
  w.setThread(one.id, one.rev, 'The locked box', 'plants');
  const later = w.create('chapter', { title: 'Later', number: 10 });
  assert.equal(thread(w, 'The locked box').state, 'open');
  const eleven = w.create('chapter', { title: 'Eleven' });
  assert.equal(eleven.number, 11);
  assert.deepEqual([thread(w, 'The locked box').state, thread(w, 'The locked box').gap], ['stale', 10]);
  let r = w.setThread(eleven.id, eleven.rev, 'The locked box', 'pays');
  assert.equal(thread(w, 'The locked box').state, 'paid off');
  r = w.save(eleven.id, r.item.rev, { status: 'retired' });
  assert.equal(thread(w, 'The locked box').state, 'open');
  assert.ok(later);
});

test('renaming updates links, thread marks and history, and keeps a used old name', t => {
  const { w } = make(t);
  const a = w.create('entry', { title: 'Mara', body: 'v1\n' });
  w.create('entry', { title: 'Town', body: 'Home of [[Mara]].\n' });
  const c = w.create('chapter', { title: 'One', body: 'Mara ran.\n' });
  const saved = w.save(a.id, a.rev, { body: 'v2\n' });
  const r = w.save(a.id, saved.item.rev, { title: 'Tamsin' });
  assert.equal(r.item.id, 'world/Tamsin.md');
  assert.equal(r.keptAlias, 'Mara');
  assert.equal(w.read('world/Town.md').body, 'Home of [[Tamsin]].\n');
  assert.equal(w.read(c.id).body, 'Mara ran.\n');
  assert.ok(w.history('world/Tamsin.md').some(h => h.body === 'v1\n'));
  const th = w.create('thread', { title: 'Old' });
  w.setThread(c.id, w.read(c.id).rev, 'Old', 'plants');
  w.save(th.id, th.rev, { title: 'New' });
  assert.deepEqual(w.read(c.id).plants, ['New']);
  // Only the capitals change: same file on a Mac.
  const t2 = w.read('world/Tamsin.md');
  assert.equal(w.save(t2.id, t2.rev, { title: 'TAMSIN' }).item.id, 'world/TAMSIN.md');
});

test('two chapters can share a number, and renumbering renames the file', t => {
  const { w } = make(t);
  const a = w.create('chapter', { title: 'Start', number: 1 }), b = w.create('chapter', { title: 'Start', number: 1 });
  assert.notEqual(a.id, b.id);
  assert.equal(w.save(b.id, b.rev, { number: 2 }).item.id, 'chapters/002 Start.md');
});

test('ripple check lists every mention and empties as each is settled', t => {
  const { w } = make(t);
  const e = w.create('entry', { title: 'The Pact', aliases: [], status: 'canon' });
  const c = w.create('chapter', { title: 'One', body: 'They broke The Pact.\n' });
  const n = w.create('entry', { title: 'Law', body: 'See [[The Pact]].\n' });
  const old = w.create('chapter', { title: 'Old', body: 'The Pact', status: 'retired' });
  const left = () => w.overview().items.find(i => i.title === 'The Pact').rippleLeft ?? 0;
  assert.equal(left(), 0);
  const r = w.save(e.id, e.rev, { status: 'retired' }); // no longer canon, so a check starts
  assert.equal(left(), 2);
  assert.ok(!w.mentions(e.id).some(m => m.id === old.id));
  w.rippleCheck(e.id, n.id, true);
  assert.equal(new World(w.dir).overview().items.find(i => i.title === 'The Pact').rippleLeft, 1);
  w.save(c.id, w.read(c.id).rev, { body: 'They broke it.\n' });
  assert.equal(left(), 0);
  assert.ok(r);
});

test('inbox notes become entries or join existing ones, and can be undone', t => {
  const { w } = make(t);
  const n = w.capture('Salt priests\nThey bless ships.');
  assert.equal(w.capture('  '), null);
  const r = w.fileNote(n.id, { kind: 'entry', type: 'Faction' });
  assert.deepEqual([r.item.title, r.item.type, r.item.status, r.item.body], ['Salt priests', 'Faction', 'idea', 'They bless ships.\n']);
  const m = w.capture('They hate cats');
  w.fileNote(m.id, { id: r.item.id });
  assert.equal(w.read(r.item.id).body, 'They bless ships.\n\nThey hate cats\n');
  assert.equal(w.overview().items.filter(i => i.kind === 'note').length, 0);
  const gone = w.remove(r.item.id);
  w.undoRemove(gone.trash, gone.id);
  assert.equal(w.read(r.item.id).title, 'Salt priests');
  assert.throws(() => w.undoRemove('../x', 'world/x.md'));
});

test('history keeps the text before a big deletion, and restore is itself undoable', t => {
  const { w } = make(t);
  const c = w.create('chapter', { title: 'One', body: 'long '.repeat(50) });
  let r = w.save(c.id, c.rev, { body: 'long '.repeat(51) });
  r = w.save(c.id, r.item.rev, { body: '' });
  const v = w.history(c.id).find(h => h.words === 51);
  assert.ok(v);
  assert.equal(w.restore(c.id, v.version).words, 51);
});

test('backup copies the world, refreshes today, and refuses its own folder', t => {
  const { w, dir } = make(t);
  const c = w.create('chapter', { title: 'One', body: 'a' });
  w.backup(dir);
  w.save(c.id, c.rev, { body: 'b' });
  const dest = w.backup(dir);
  assert.equal(new World(dest).read(c.id).body, 'b');
  assert.throws(() => w.backup(path.join(w.dir, 'sub')), /outside/);
});

test('search puts names first and retired last', t => {
  const { w } = make(t);
  w.create('entry', { title: 'Old Ferry', status: 'retired' });
  w.create('chapter', { title: 'One', body: 'The ferry left.' });
  w.create('entry', { title: 'Ferry' });
  assert.deepEqual(w.search('ferry').map(r => r.title), ['Ferry', 'One', 'Old Ferry']);
});

test('ids can’t reach outside the world', t => {
  const { w } = make(t);
  assert.throws(() => w.read('../../etc/passwd'));
  assert.throws(() => w.remove('../x.md'));
});
