#!/usr/bin/env node
/**
 * PACT — DM Console custom-fields gate (feat dm-console custom fields: down bands, number values, card editor,
 * Session wrap-up table, summary strip). No Supabase needed: the save call is a stub that records what it was sent.
 * USAGE:  node testing/scripts/dm-console-customfields-e2e.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { launchChromium } from './lib/launch-chromium.mjs';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const PORT = Number(process.env.PACT_E2E_PORT) || 7977;
const MIME = { '.html':'text/html','.js':'text/javascript','.json':'application/json','.css':'text/css','.webp':'image/webp','.png':'image/png','.svg':'image/svg+xml' };
const server = http.createServer((req,res)=>{
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/PACT\/?/,'') || 'index.html';
  fs.readFile(path.join(REPO, rel), (e,d)=>{ if(e){ res.writeHead(404); return res.end('nf'); }
    res.writeHead(200,{'Content-Type':MIME[path.extname(rel)]||'application/octet-stream','Cache-Control':'no-store'}); res.end(d); });
});
await new Promise(r=>server.listen(PORT,r));
let pass=0, fail=0;
const check=(n,ok,d='')=>{ ok?pass++:fail++; console.log(`  ${ok?'PASS':'FAIL'}  ${n}${d?' — '+d:''}`); };

const browser = await launchChromium();
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.goto(`http://localhost:${PORT}/PACT/tools/DM-Console.html`, { waitUntil:'load' });
await page.waitForFunction(() => !!window._campBridge, { timeout: 15000 });

await page.evaluate(() => {
  window.__saves = [];
  window._campBridge.setCharacterCustomFields = async (cid, vals) => {
    window.__saves.push({ cid, vals: JSON.parse(JSON.stringify(vals)) });
    // behave like the real merge-safe save: the stored row keeps slots the caller did not send
    window.__stored = window.__stored || {};
    window.__stored[cid] = { ...(window.__stored[cid] || { text2: 'kept' }), ...vals };
    return window.__stored[cid];
  };
  const built = (id, name, cf, extra) => ({ id, name, ap: 0, owner_id: 'o-' + id, customFields: cf, stats: { SEQ: 2, LOG: [
    { type: 'buy', cat: 'create', cost: 0, seq: 1, noLock: true, payload: {} },
    { type: 'buy', cat: 'skill', cost: 2, seq: 2, payload: { v: 'Acrobatics' } } ] }, ...(extra||{}) });
  window.__rows = [
    built('p1', 'Player One', { num1: '5', num2: -35, text1: 'Marked' }),
    built('p2', 'Player Two', {}),
    built('n1', 'An NPC', { num1: 1 }, { isNpc: true }),
  ];
  window._dmCampaignApRules = { ignorePlayerAp: true, customFields: {
    num1: { label: 'Dark AP', type: 'number', visible: false, bands: [{ min: 0, label: 'Clean', color: '#2a7' }, { min: 10, label: 'Tainted', color: '#b8860b' }] },
    num2: { label: 'Grace', type: 'number', visible: false, bands: [{ min: -60, dir: 'down', label: 'Wretched', color: '#400' }, { min: -30, dir: 'down', label: 'Cruel', color: '#800' }, { min: 0, label: 'Neutral', color: '#888' }] },
    text1: { label: 'Corruption text', type: 'text', visible: false },
    text2: { label: 'Hidden', type: 'text', visible: false },
  } };
  const el = document.getElementById('campRoster');
  window._dmRenderCloudRoster(el, window.__rows);
});

// summary strip (b)
const sum = await page.evaluate(() => document.getElementById('summary').textContent);
check('summary says campaign characters, not "No characters imported yet."', /2 campaign characters/.test(sum) && !/No characters imported/.test(sum), sum);
const foot = await page.evaluate(() => document.querySelector('.footnote').textContent);
check('footer no longer says read-only', !/read-only/.test(foot), foot);

// card editor + chips
const c1 = await page.evaluate(() => {
  const card = document.querySelector('.card[data-id="p1"]');
  const chips = [...card.querySelectorAll('.stats .cfband')].map(e => e.textContent);
  const txt = card.querySelector('.cf-val-in[data-slot="text1"]');
  const num = card.querySelector('.cf-val-in[data-slot="num1"]');
  return { chips, txtTag: txt.tagName, txtRowIsBlock: getComputedStyle(txt.closest('.cfvalrow')).display, steppers: card.querySelectorAll('.cf-step').length, numVal: num.value };
});
check('Grace -35 shows the Cruel chip (down band) on the card strip', c1.chips.some(t => /Cruel/.test(t)), JSON.stringify(c1.chips));
check('old string "5" still reads as the Clean band', c1.chips.some(t => /Clean/.test(t)), JSON.stringify(c1.chips));
check('text slot is a textarea on its own line', c1.txtTag === 'TEXTAREA' && c1.txtRowIsBlock === 'block', JSON.stringify(c1));
check('number slots have − and + buttons (2 numbers x 2)', c1.steppers === 4, String(c1.steppers));

const c2 = await page.evaluate(async () => {
  const card = document.querySelector('.card[data-id="p1"]');
  const num = card.querySelector('.cf-val-in[data-slot="num1"]');
  card.querySelector('.cf-step[data-d="1"]').click();   // first number's +
  const afterStep = num.value;
  const status1 = card.querySelector('.cf-val-status').textContent;
  const btnDirty = card.querySelector('.cf-val-save').classList.contains('dirty');
  num.value = '12'; num.dispatchEvent(new Event('input', { bubbles: true }));
  card.querySelector('.cf-val-save').click();
  await new Promise(r => setTimeout(r, 100));
  const chips = [...document.querySelector('.card[data-id="p1"]').querySelectorAll('.stats .cfband')].map(e => e.textContent);
  return { afterStep, status1, btnDirty, saved: window.__saves[0], statusAfter: document.querySelector('.card[data-id="p1"] .cf-val-status').textContent, chips };
});
check('+ adds one', c2.afterStep === '6', c2.afterStep);
check('typing/stepping shows "Unsaved changes" and rings the Save button', c2.status1 === 'Unsaved changes' && c2.btnDirty);
check('number saved as a number, text as text', c2.saved && c2.saved.vals.num1 === 12 && typeof c2.saved.vals.num2 === 'number' && c2.saved.vals.text1 === 'Marked', JSON.stringify(c2.saved));
check('after the save the chips strip shows the new band (12 -> Tainted) without a reload', c2.chips.some(t => /Tainted/.test(t)), JSON.stringify(c2.chips));
check('status says Saved.', c2.statusAfter === 'Saved.', c2.statusAfter);
await page.waitForTimeout(4400);
const cleared = await page.evaluate(() => document.querySelector('.card[data-id="p1"] .cf-val-status').textContent);
check('"Saved." clears itself after a few seconds', cleared === '', JSON.stringify(cleared));

// wrap-up
await page.evaluate(() => { window.__saves.length = 0; document.getElementById('wrapBtn').click(); });
const w1 = await page.evaluate(() => {
  const m = document.getElementById('wuModal');
  return { rows: [...m.querySelectorAll('.wu-row')].map(r => r.getAttribute('data-cid')), head: [...m.querySelectorAll('.wu-hrow span')].map(e => e.textContent),
           hrowShown: getComputedStyle(m.querySelector('.wu-hrow')).display, saveAll: !!m.querySelector('.wu-saveall'),
           pills: [...m.querySelectorAll('.wu-row[data-cid="p1"] .wu-pill')].map(e => e.textContent) };
});
check('wrap-up lists the player characters only (NPC hidden)', w1.rows.join() === 'p1,p2', w1.rows.join());
check('columns are Character + each defined field', w1.head.join('|') === 'Character|Dark AP|Grace|Corruption text|Hidden', w1.head.join('|'));
check('live band pills are shown', w1.pills.some(t => /Tainted/.test(t)) && w1.pills.some(t => /Cruel/.test(t)), JSON.stringify(w1.pills));
const w2 = await page.evaluate(async () => {
  const m = document.getElementById('wuModal');
  const row = m.querySelector('.wu-row[data-cid="p2"]');
  row.querySelector('.wu-step[data-d="-1"]').click();   // Dark AP -> -1
  const g = row.querySelectorAll('.wu-in')[1]; g.value = '-31'; g.dispatchEvent(new Event('input', { bubbles: true }));
  const pillText = row.querySelectorAll('.wu-pill')[1].textContent;
  const dirtyRows = m.querySelectorAll('.wu-row.dirty').length, p1dirty = m.querySelector('.wu-row[data-cid="p1"]').classList.contains('dirty');
  m.querySelector('.wu-saveall').click();
  await new Promise(r => setTimeout(r, 150));
  return { pillText, dirtyRows, p1dirty, saves: window.__saves, status: m.querySelector('.wu-status').textContent, stillDirty: m.querySelectorAll('.wu-row.dirty').length };
});
check('editing a row marks only that row unsaved and updates its pill live', w2.dirtyRows === 1 && !w2.p1dirty && /Cruel/.test(w2.pillText), JSON.stringify(w2));
check('Save all sends only the changed row, numbers as numbers', w2.saves.length === 1 && w2.saves[0].cid === 'p2' && w2.saves[0].vals.num1 === -1 && w2.saves[0].vals.num2 === -31, JSON.stringify(w2.saves));
check('...then the row is clean again and it says All saved.', w2.stillDirty === 0 && w2.status === 'All saved.', w2.status);
await page.evaluate(() => document.querySelector('#wuModal .wu-close').click());
// NPC toggle
await page.evaluate(() => { document.getElementById('wrapBtn').click(); const c = document.querySelector('#wuModal .wu-npcs'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
const w3 = await page.evaluate(() => [...document.querySelectorAll('#wuModal .wu-row')].map(r => r.getAttribute('data-cid')).join());
check('Show NPCs adds them', w3 === 'p1,p2,n1', w3);
await page.evaluate(() => document.querySelector('#wuModal .wu-close').click());

// phone
await page.setViewportSize({ width: 390, height: 800 });
await page.evaluate(() => document.getElementById('wrapBtn').click());
const ph = await page.evaluate(() => {
  const m = document.getElementById('wuModal');
  const small = [...m.querySelectorAll('.wu-step, .wu-in, .wu-saveall, .wu-close')].map(e => e.getBoundingClientRect()).filter(r => r.width > 0).filter(r => r.height < 44 || r.width < 44 && !/INPUT|TEXTAREA/.test('')).length;
  const row = m.querySelector('.wu-row'); const cols = getComputedStyle(row).gridTemplateColumns.split(' ').length;
  const inner = m.querySelector('.wu-inner').getBoundingClientRect();
  return { headerShown: getComputedStyle(m.querySelector('.wu-hrow')).display, cols, minH: Math.min(...[...m.querySelectorAll('.wu-step, .wu-in, .wu-saveall')].map(e => e.getBoundingClientRect().height)), minStepW: Math.min(...[...m.querySelectorAll('.wu-step')].map(e => e.getBoundingClientRect().width)), fits: inner.width <= 391, labels: getComputedStyle(m.querySelector('.wu-lbl')).display };
});
check('on a phone the table stacks into one-column cards with labels', ph.headerShown === 'none' && ph.cols === 1 && ph.labels === 'block', JSON.stringify(ph));
check('tap targets are at least 44px', ph.minH >= 44 && ph.minStepW >= 44, JSON.stringify(ph));
check('it fits the phone width', ph.fits, JSON.stringify(ph));
await page.evaluate(() => document.querySelector('#wuModal .wu-close').click());

const fatal = errors.filter(e => !/Failed to load|net::|supabase|fetch/i.test(e));
check('no fatal page errors', fatal.length === 0, fatal.slice(0,3).join(' | '));
console.log(`\n[dm-console-customfields] ${fail? fail+' of '+(pass+fail)+' checks FAILED' : 'all '+pass+' checks passed'}`);
await browser.close(); server.close();
process.exit(fail?1:0);
