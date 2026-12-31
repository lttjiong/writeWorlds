// Drives the real app. APP=path tests a built one. On Linux: xvfb-run -a npm run test:app. SHOTS=folder also saves pictures.
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'writeworlds-app-'));
const args = ['.', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [])];
const launch = async () => {
  const el = await _electron.launch({ ...(process.env.APP ? { executablePath: process.env.APP, args: [] } : { args }), env: { ...process.env, WRITEWORLDS_DATA: data } });
  const page = await el.firstWindow();
  page.on('pageerror', e => { console.error('PAGE ERROR', e); process.exitCode = 1; });
  page.on('console', m => { if (m.type() === 'error') { console.error('CONSOLE', m.text()); process.exitCode = 1; } });
  page.setDefaultTimeout(8000);
  return { el, page };
};
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }); };
const menu = (el, label) => el.evaluate(({ Menu }, l) => { for (const m of Menu.getApplicationMenu().items) for (const i of m.submenu?.items ?? []) if (i.label === l) return i.click(); throw new Error(`No menu ${l}`); }, label);
const saved = page => page.waitForFunction(() => document.querySelector('#saved')?.textContent === 'Saved');
const step = s => console.log(`- ${s}`);
const body = '.cm-content';

let { el, page } = await launch();
try {
  await page.waitForTimeout(500);
  await shot(page, '1-welcome');
  await page.click('text=Look around a sample');
  await page.waitForSelector('#title');
  const dir = path.join(data, 'Sample world');
  assert.equal(await page.inputValue('#title'), 'The Lamp Goes Out');

  step('Threads');
  assert.match(await page.textContent('#panel'), /Quiet for 11 chapters/);
  await page.selectOption('select[aria-label*="ship with no name"]', 'touches');
  await page.waitForFunction(() => !document.querySelector('#panel').textContent.includes('Quiet for'));

  step('Writing saves by itself, and names light up');
  await page.click(body);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.type('\nOda waited. [[Gull');
  await page.waitForSelector('.cm-tooltip-autocomplete');
  await page.waitForTimeout(120); // the list ignores Enter for a moment after opening
  await page.keyboard.press('Enter');
  await page.keyboard.type(' was quiet.');
  await saved(page);
  assert.match(fs.readFileSync(path.join(dir, 'chapters/012 The Lamp Goes Out.md'), 'utf8'), /Oda waited\. Gull Point was quiet\./);
  assert.ok(await page.locator('.cm-name', { hasText: 'Gull Point' }).count());
  await page.click('#panel >> text=Oda Fenwick');
  await page.waitForSelector('.peek');

  step('Published chapters are locked until you say so');
  await page.click('#list >> text=The Ninth Night');
  await page.waitForSelector('text=readers may have seen it');
  assert.equal(await page.getAttribute(body, 'contenteditable'), 'false');
  await page.locator('.cm-name', { hasText: 'Oda Fenwick' }).hover();
  await page.waitForSelector('.card');
  await shot(page, '2-chapter');

  step('Entry');
  await page.click('#tabs >> text=World');
  await page.click('#list >> text=Brannoch');
  await page.waitForSelector('text=Mentioned in');
  await page.selectOption('select[aria-label=Status]', 'idea');
  await page.waitForSelector('text=left to check');
  await shot(page, '3-ripple');
  const boxes = page.locator('#panel input[type=checkbox]');
  for (let i = 0, n = await boxes.count(); i < n; i++) { await boxes.nth(i).click(); await page.waitForTimeout(80); }
  await page.waitForSelector('text=All checked.');

  step('Rename');
  await page.fill('#title', 'Brannoch Vale');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#aka').value === 'Brannoch');
  assert.match(fs.readFileSync(path.join(dir, 'world/Oda Fenwick.md'), 'utf8'), /\[\[Brannoch Vale\]\]/);

  step('Quick capture from its own window, then file the note');
  await menu(el, 'Capture an Idea');
  await page.waitForTimeout(500);
  const cap = el.windows().find(w => w.url().includes('capture'));
  await cap.fill('#idea', 'Bell tax\nEvery bell owes a coin.');
  await cap.press('#idea', 'Enter');
  await page.click('#tabs >> text=Inbox');
  await page.click('#list >> text=Bell tax');
  await page.selectOption('select[aria-label="Turn into"]', 'Rule');
  await page.waitForFunction(() => document.querySelector('#title')?.value === 'Bell tax');
  assert.ok(fs.existsSync(path.join(dir, 'world/Bell tax.md')));

  step('Another app edits the file');
  const bell = path.join(dir, 'world/Bell tax.md');
  fs.writeFileSync(bell, fs.readFileSync(bell, 'utf8').replace('owes a coin', 'owes two'));
  await page.waitForFunction(() => document.querySelector('.cm-content').textContent.includes('owes two'));
  await page.click(body);
  await page.keyboard.type('MINE ');
  fs.writeFileSync(bell, fs.readFileSync(bell, 'utf8').replace('owes two', 'owes three'));
  await page.click('dialog button:text("Use the other one")');
  await page.waitForFunction(() => document.querySelector('.cm-content').textContent .includes('owes three'));
  await page.click('#head >> text=History');
  await page.waitForSelector('.versions .item');
  assert.match(await page.textContent('.old-text'), /MINE/);
  await shot(page, '4-history');
  await page.click('dialog >> text=Close');

  step('Delete and undo');
  await page.click('#head >> text=Delete');
  await page.click('.toast >> text=Undo');
  await page.waitForFunction(() => document.querySelector('#title')?.value === 'Bell tax');

  step('Go to anything');
  await menu(el, 'Go to Anything');
  await page.keyboard.type('chair');
  await page.waitForSelector('.results mark');
  await shot(page, '5-search');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#title')?.value === 'Tolls');

  step('New chapter gets the next number, and typing just before quitting is kept');
  await menu(el, 'New Chapter');
  await page.waitForFunction(() => document.querySelector('#title')?.value === 'Untitled');
  await page.keyboard.type('Thirteen');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Last words.');
  await el.evaluate(({ app }) => { setTimeout(() => app.quit(), 0); });
  await el.waitForEvent('close');
  assert.match(fs.readFileSync(path.join(dir, 'chapters/013 Thirteen.md'), 'utf8'), /Last words\./);

  step('It reopens where you stopped');
  ({ el, page } = await launch());
  await page.waitForFunction(() => document.querySelector('#title')?.value === 'Thirteen');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.click('#tabs >> text=Threads');
  await page.click('#list >> text=ship with no name');
  await page.waitForSelector('text=Where it appears');
  assert.doesNotMatch(await page.textContent('#app'), /undefined|false|null|NaN/);
  await shot(page, '6-thread-dark');
  console.log('App test passed.');
} catch (e) {
  console.error(e); process.exitCode = 1;
  console.error('On screen:', await page.evaluate(() => JSON.stringify({ title: document.querySelector('#title')?.value, text: document.body.innerText.slice(0, 1500), focus: document.activeElement?.outerHTML.slice(0, 200) })).catch(String));
  await page.screenshot({ path: path.join(os.tmpdir(), 'writeworlds-failed.png'), timeout: 3000 }).catch(() => {});
} finally {
  const kill = setTimeout(() => el.process().kill('SIGKILL'), 5000);
  await el.close().catch(() => {});
  clearTimeout(kill);
  fs.rmSync(data, { recursive: true, force: true });
}
