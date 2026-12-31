const idea = document.querySelector('#idea'), hint = document.querySelector('#hint'), normal = hint.textContent;
window.ww.on(name => { if (name === 'shown') { hint.textContent = normal; idea.focus(); } });
idea.addEventListener('keydown', async e => {
  if (e.key === 'Escape') window.ww.app('closeCapture'); // unsent text stays for next time
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  try { await window.ww.world('capture', idea.value); idea.value = ''; window.ww.app('closeCapture'); } catch (err) { hint.textContent = err.message; }
});
