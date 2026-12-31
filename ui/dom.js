// h('button', { class: 'main', onclick: fn }, 'Save'). Text is always plain text, never HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') || k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(3).filter(c => c != null && c !== false));
  return el;
}
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

let shown;
export function toast(text, action, run) {
  clearTimeout(shown);
  const box = document.querySelector('#toasts');
  box.replaceChildren(h('div', { class: 'toast' }, text, action && h('button', { class: 'quiet', onclick: () => { box.replaceChildren(); run(); } }, action)));
  shown = setTimeout(() => box.replaceChildren(), action ? 9000 : 5000);
}

// Resolves with the chosen button's value, or null for Esc.
export function ask(title, text, buttons) {
  return new Promise(done => {
    const d = h('dialog', { 'aria-label': title }, h('h2', {}, title), h('p', {}, text),
      h('div', { class: 'row end' }, buttons.map(([label, value, main]) => h('button', { class: main ? 'main' : '', onclick: () => { d.returnValue = value; d.close(value); } }, label))));
    d.addEventListener('close', () => { d.remove(); done(d.returnValue || null); });
    document.body.append(d);
    d.showModal();
  });
}
