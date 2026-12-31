import { EditorState, StateField, StateEffect, Compartment } from '@codemirror/state';
import { EditorView, ViewPlugin, Decoration, MatchDecorator, keymap, hoverTooltip, placeholder, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { search, searchKeymap } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { nameFinder } from '../lib/text.js';
import { h } from './dom.js';

const look = HighlightStyle.define([
  { tag: tags.heading, class: 'md-heading' }, { tag: tags.strong, class: 'md-strong' }, { tag: tags.emphasis, class: 'md-em' },
  { tag: [tags.processingInstruction, tags.contentSeparator], class: 'md-mark' }, { tag: tags.quote, class: 'md-quote' },
]);

const setNames = StateEffect.define();
const names = StateField.define({
  create: () => ({ find: null, byName: new Map() }),
  update: (v, tr) => tr.effects.reduce((x, e) => e.is(setNames) ? e.value : x, v),
});

const underline = ViewPlugin.fromClass(class {
  constructor(view) { this.build(view); }
  build(view) {
    const { find } = view.state.field(names);
    this.matcher = find && new MatchDecorator({ regexp: find, decoration: Decoration.mark({ class: 'cm-name' }) });
    this.decorations = this.matcher ? this.matcher.createDeco(view) : Decoration.none;
  }
  update(u) {
    if (u.startState.field(names) !== u.state.field(names)) this.build(u.view);
    else if (this.matcher) this.decorations = this.matcher.updateDeco(u, this.decorations);
  }
}, { decorations: v => v.decorations });

function nameAt(view, pos) {
  const { find, byName } = view.state.field(names), line = view.state.doc.lineAt(pos);
  if (!find) return null;
  for (const m of line.text.matchAll(find)) {
    const from = line.from + m.index, to = from + m[0].length;
    if (pos >= from && pos <= to) return { from, to, item: byName.get(m[0]) };
  }
  return null;
}

// `links` keeps the [[ ]] around a chosen name. Chapters take the plain name, since readers see the text.
export function createEditor({ parent, body, readOnly, links, hint, onChange, onOpen }) {
  const lock = new Compartment();
  const locked = v => [EditorState.readOnly.of(v), EditorView.editable.of(!v)];
  const complete = ctx => {
    const m = ctx.matchBefore(/\[\[[^\]\n]*$/);
    if (!m) return null;
    const { byName } = ctx.state.field(names);
    return { from: m.from + 2, options: [...byName].map(([label, item]) => ({ label, detail: item.type ?? 'Thread',
      apply: (view, c, from, to) => {
        if (view.state.sliceDoc(to, to + 2) === ']]') to += 2;
        const insert = links ? `[[${label}]]` : label;
        view.dispatch({ changes: { from: m.from, to, insert }, selection: { anchor: m.from + insert.length } });
      } })) };
  };
  const view = new EditorView({ parent, state: EditorState.create({ doc: body, extensions: [
    names, underline, history(), drawSelection(), search({ top: true }), EditorView.lineWrapping, markdown(), syntaxHighlighting(look),
    autocompletion({ override: [complete], icons: false }), placeholder(hint), lock.of(locked(readOnly)),
    EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'on', 'aria-label': 'Text' }),
    keymap.of([...completionKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    hoverTooltip((v, pos) => {
      const n = nameAt(v, pos);
      if (!n?.item) return null;
      return { pos: n.from, end: n.to, above: true, create: () => ({ dom: h('div', { class: 'card' },
        h('b', {}, n.item.title), h('span', { class: 'dim' }, ` ${n.item.type ?? 'Thread'}, ${n.item.status}`),
        h('p', {}, n.item.summary || 'Nothing written yet.'), h('p', { class: 'dim small' }, '⌘-click to open')) }) };
    }, { hoverTime: 350 }),
    EditorView.domEventHandlers({ mousedown(e, v) {
      if (!e.metaKey && !e.ctrlKey) return false;
      const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }), n = pos != null && nameAt(v, pos);
      if (!n?.item) return false;
      onOpen(n.item.id);
      return true;
    } }),
    EditorView.updateListener.of(u => { if (u.docChanged) onChange(); }),
  ] }) });
  return {
    text: () => view.state.doc.toString(),
    setNames(items) {
      const byName = new Map();
      for (const i of items) for (const n of [i.title, ...i.aliases]) if (!byName.has(n)) byName.set(n, i);
      view.dispatch({ effects: setNames.of({ find: nameFinder([...byName.keys()]), byName }) });
    },
    lock: v => view.dispatch({ effects: lock.reconfigure(locked(v)) }),
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}
