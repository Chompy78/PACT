/* PACT — reliability e2e (fix/storage-import-sw-reliability).
 *   1. Storage full: Live Sheet and CharGen show a persistent, non-blocking "Could not save a local copy"
 *      banner with an Export now button; it clears on the next successful local save.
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

//SECTIONS

await browser.close(); server.close();
console.log(`\n[reliability] ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
