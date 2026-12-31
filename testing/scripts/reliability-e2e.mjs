/* PACT — reliability e2e (fix/storage-import-sw-reliability).
 *   1. Storage full: Live Sheet and CharGen show a persistent, non-blocking "Could not save a local copy"
 *      banner with an Export now button; it clears on the next successful local save.
 *   2. Live Sheet import: a nonsense file is refused with the live state untouched; a file older than the saved
 *      copy of the same character asks with a warning naming both event counts; a current file imports as before.
 *   3. Content-Security-Policy meta on the four tool pages: nothing the pages normally do is blocked (no
 *      securitypolicyviolation events, no CSP console errors), and the policy is really enforced (a request to a
 *      foreign host is blocked).
 *   (later sections are appended by the later commits on this branch)
 *
 *   NODE_PATH=<dir with playwright> node testing/scripts/reliability-e2e.mjs      (expect 0 failed)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { launchChromium } from './lib/launch-chromium.mjs';

const REPO = process.env.PACT_REPO || path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const PORT = Number(process.env.PACT_E2E_PORT) || 7994;
const MIME = { '.html':'text/html','.js':'text/javascript','.json':'application/json',
               '.css':'text/css','.webp':'image/webp','.png':'image/png','.svg':'image/svg+xml' };
const server = http.createServer((q, r) => {
  const rel = decodeURIComponent(q.url.split('?')[0]).replace(/^\/PACT\/?/, '') || 'index.html';
  fs.readFile(path.join(REPO, rel), (e, d) => {
    if (e) { r.writeHead(404); return r.end('not found'); }
    r.writeHead(200, { 'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    r.end(d);
  });
});
await new Promise(r => server.listen(PORT, r));
const base = `http://localhost:${PORT}/PACT`;
const LS_URL = `${base}/tools/PACT-Live-Char-Sheet.html`, CG_URL = `${base}/tools/PACT-CharGen-Webtool.html`;

let pass = 0, fail = 0;
const check = (n, ok, d = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ' — ' + d : ''}`); };
const section = t => console.log(`\n[reliability] == ${t} ==`);

const IDENT = { type: 'buy', cat: 'patch', cost: 0, label: 'Identity',
  payload: { patch: { species: 'Human', originClass: 'Rogue', hd: 3, stats: { STR: 10, DEX: 14, CON: 12, INT: 10, WIS: 12, CHA: 10 } } } };
const seqd = evs => evs.map((e, i) => ({ seq: i + 1, ...e }));
const BASE = [{ type: 'award', amount: 200, label: 'Award', noLock: true }, IDENT, { type: 'name', name: 'Tamsin' }];

const browser = await launchChromium();
async function lsPage(LOG, id = 'id-rel') {
  const ctx = await browser.newContext({ acceptDownloads: true });
  await ctx.addInitScript(({ env }) => {
    try { if (!sessionStorage.getItem('__seeded')) { sessionStorage.setItem('__seeded', '1'); localStorage.setItem('pactLiveSheet', JSON.stringify(env)); } } catch (e) {}
  }, { env: { schema: 'pact-character/1', name: 'Tamsin', id, LOG, SEQ: LOG.length + 1 } });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e)));
  page.on('dialog', d => d.accept());
  await page.goto(LS_URL, { waitUntil: 'load' });
  await page.waitForFunction(() => window.compute && document.querySelector('#sheet .shname'), { timeout: 25000 });
  await page.waitForTimeout(400);
  return { ctx, page, errs };
}
const FULL = () => { window.__realSet = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error('QuotaExceededError'); }; };
const UNFULL = () => { Storage.prototype.setItem = window.__realSet; };

section('1a. Live Sheet: storage full shows a banner, then clears');
{
  const { ctx, page, errs } = await lsPage(seqd(BASE));
  check('no banner before anything fails', (await page.$('#pactStorageWarn')) === null);
  await page.evaluate(FULL);
  await page.evaluate(() => save());
  check('banner appears when the local save fails', (await page.$('#pactStorageWarn')) !== null);
  const txt = await page.$eval('#pactStorageWarn', e => e.textContent);
  check('  banner says storage is full and offers Export now', /Could not save a local copy \(storage full\)/.test(txt) && /Export now/.test(txt), txt);
  check('  it does not block the page (not a dialog, sheet still there)', (await page.$('#sheet .shname')) !== null);
  await page.evaluate(() => save());
  check('  a second failing save does not stack banners', (await page.$$('#pactStorageWarn')).length === 1);
  const dl = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await page.evaluate(UNFULL);
  await page.click('#pactStorageWarnExport');
  const d = await dl;
  check('  Export now produces a file download', !!d);
  await page.evaluate(() => save());
  check('banner clears after a successful local save', (await page.$('#pactStorageWarn')) === null);
  check('no page errors', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

section('1b. CharGen: storage full shows the same banner (was silent)');
{
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e)));
  page.on('dialog', d => d.accept());
  await page.goto(CG_URL, { waitUntil: 'load' });
  await page.waitForFunction(() => typeof _cgAutosave === 'function' && window.compute, { timeout: 25000 });
  await page.waitForTimeout(500);
  await page.evaluate(FULL);
  await page.evaluate(() => _cgAutosave());
  check('banner appears when CharGen autosave cannot write', (await page.$('#pactStorageWarn')) !== null);
  await page.evaluate(UNFULL);
  await page.evaluate(() => _cgAutosave());
  check('banner clears after a successful autosave', (await page.$('#pactStorageWarn')) === null);
  check('no page errors', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

section('2. Live Sheet import: refuse nonsense, warn when older than the saved copy');
{
  const { ctx, page, errs } = await lsPage(seqd(BASE), 'id-imp');
  const dialogs = [];
  page.removeAllListeners('dialog');
  let answer = true;
  page.on('dialog', d => { dialogs.push({ type: d.type(), msg: d.message() }); answer ? d.accept() : d.dismiss(); });
  const feed = obj => page.evaluate(async txt => { importJSON(new File([txt], 'x.json', { type: 'application/json' })); await new Promise(r => setTimeout(r, 700)); }, typeof obj === 'string' ? obj : JSON.stringify(obj));
  const logLen = () => page.evaluate(() => LOG.length);
  const before = await logLen();

  await feed({ schema: 'pact-character/1', name: 'Bad', LOG: 'not-an-array', SEQ: 1 });
  check('a file whose LOG is not an array is refused with a message', dialogs.some(d => d.type === 'alert' && /cannot be imported/.test(d.msg)), JSON.stringify(dialogs));
  check('  and the live character is untouched', (await logLen()) === before);
  dialogs.length = 0;
  await feed('{"hello":"world"}');
  check('a JSON file with no LOG is refused', dialogs.some(d => d.type === 'alert'));
  check('  and the live character is untouched', (await logLen()) === before);
  dialogs.length = 0;
  await feed({ schema: 'pact-character/1', LOG: [{ amount: 3 }] });
  check('a LOG with a nonsense event is refused', dialogs.some(d => d.type === 'alert' && /not a valid event/.test(d.msg)));
  check('  and the live character is untouched', (await logLen()) === before);

  // the saved copy: stub peekCharacter to return a record whose log has 9 events for id-other
  await page.evaluate(() => { const real = window._syncBridge.peekCharacter; window.__peeked = []; window._syncBridge.peekCharacter = async id => { window.__peeked.push(id); return id === 'id-other' ? { id, stats: { LOG: Array.from({ length: 9 }, (_, i) => ({ type: 'x', seq: i + 1 })) } } : null; }; });
  dialogs.length = 0; answer = false;
  await feed({ schema: 'pact-character/1', name: 'Old', id: 'id-other', LOG: seqd(BASE), SEQ: 4 });
  const c = dialogs.find(d => d.type === 'confirm');
  check('an older file for an existing character asks first, naming both counts', !!c && /OLDER/.test(c.msg) && /file has 3/.test(c.msg) && /saved copy has 9/.test(c.msg), c && c.msg);
  check('  declining leaves the live character untouched', (await logLen()) === before);

  dialogs.length = 0; answer = true;
  await feed({ schema: 'pact-character/1', name: 'Old', id: 'id-other', LOG: seqd(BASE), SEQ: 4 });
  check('  accepting still imports it', dialogs.some(d => d.type === 'confirm') && (await page.evaluate(() => currentCharId())) === 'id-other');

  dialogs.length = 0;
  const longer = seqd([...BASE, { type: 'buy', cat: 'skill', cost: 1, payload: { v: 'Stealth' }, label: 'Skill: Stealth' }]);
  await page.evaluate(() => { window._syncBridge.peekCharacter = async () => ({ stats: { LOG: [{ type: 'x' }] } }); });
  await feed({ schema: 'pact-character/1', name: 'New', id: 'id-third', LOG: longer, SEQ: 5 });
  const c2 = dialogs.find(d => d.type === 'confirm');
  check('a file that is as new or newer shows only the usual confirm (no warning)', !!c2 && !/OLDER/.test(c2.msg), c2 && c2.msg);
  check('no page errors', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

section('3. Content-Security-Policy: pages work, policy is live');
{
  const pages = [['CharGen', CG_URL], ['Live Sheet', LS_URL], ['DM Console', `${base}/tools/DM-Console.html`], ['Characters', `${base}/tools/characters.html`]];
  for (const [label, url] of pages) {
    const ctx = await browser.newContext({ acceptDownloads: true });
    await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
    const page = await ctx.newPage();
    const errs = [], cons = [];
    page.on('pageerror', e => errs.push(String(e)));
    page.on('console', m => { if (/Content Security Policy|Refused to/i.test(m.text())) cons.push(m.text().slice(0, 160)); });
    page.on('dialog', d => d.accept());
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForTimeout(label === 'Characters' ? 1500 : 3500);
    const hasMeta = await page.evaluate(() => !!document.querySelector('meta[http-equiv="Content-Security-Policy"]'));
    check(label + ': CSP meta present', hasMeta);
    const body = await page.evaluate(() => document.body.innerText.trim().length);
    check(label + ': page rendered', body > 100, body + ' chars');
    // poke the paths most likely to trip a policy: blob export link, data: image, inline handler, Supabase host
    const poke = await page.evaluate(async () => {
      const out = {};
      try { const u = URL.createObjectURL(new Blob(['{}'], { type: 'application/json' })); const a = document.createElement('a'); a.href = u; a.download = 'x.json'; document.body.appendChild(a); a.click(); a.remove(); out.blob = 'ok'; } catch (e) { out.blob = String(e); }
      try { const i = new Image(); i.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='; await i.decode(); out.data = 'ok'; } catch (e) { out.data = String(e); }
      try { const d = document.createElement('div'); d.setAttribute('onclick', 'window.__inline=1'); document.body.appendChild(d); d.click(); out.inline = window.__inline === 1 ? 'ok' : 'blocked'; d.remove(); } catch (e) { out.inline = String(e); }
      try { await fetch('https://piuprrrnaotrtxucrtsb.supabase.co/rest/v1/', { mode: 'no-cors' }); out.supabase = 'allowed'; } catch (e) { out.supabase = 'network-only:' + (window.__csp.some(v => /supabase/.test(v)) ? 'CSP-BLOCKED' : 'no CSP block'); }
      try { await fetch('https://example.com/', { mode: 'no-cors' }); out.foreign = 'allowed'; } catch (e) { out.foreign = 'blocked'; }
      return out;
    });
    await page.waitForTimeout(500);
    const viol = await page.evaluate(() => window.__csp.slice());
    const supabaseBlocked = viol.some(v => /supabase/.test(v));
    check(label + ': blob export, data: image and inline handler work', poke.blob === 'ok' && poke.data === 'ok' && poke.inline === 'ok', JSON.stringify(poke));
    check(label + ': the project Supabase host is NOT blocked by the policy', !supabaseBlocked, JSON.stringify(viol));
    check(label + ': a foreign host IS blocked (policy is enforced)', poke.foreign === 'blocked' && viol.some(v => /connect-src/.test(v) && /example\.com/.test(v)), JSON.stringify(viol));
    const otherViol = viol.filter(v => !/example\.com/.test(v) && !/supabase/.test(v));
    check(label + ': no other policy violations while loading', otherViol.length === 0 && cons.filter(c => !/example\.com/.test(c)).length === 0, JSON.stringify(otherViol.concat(cons)));
    check(label + ': no page errors', errs.length === 0, errs.join(' | ').slice(0, 300));
    await ctx.close();
  }
}

//SECTIONS

await browser.close(); server.close();
console.log(`\n[reliability] ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
