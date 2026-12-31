#!/usr/bin/env node
/**
 * reliability-ci.mjs — gates for fix/storage-import-sw-reliability (js/sync.js, character-store.js).
 *
 * 1. A full or blocked localStorage must not stop the cloud push (lsSet used to throw before it) and
 *    saveCharacter must say so via `localFailed`.
 * 2. syncAll runs with limited concurrency and still counts successes and failures separately.
 * Reuses the stubbed-server idea of sync-concurrency-ci.mjs. Node built-ins only.
 * Run: node testing/scripts/reliability-ci.mjs   (expect 0 failed)
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dir = mkdtempSync(join(tmpdir(), 'pact-rel-'));
console.warn = () => {};   // sync.js logs each refused local write on purpose
let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? pass++ : fail++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`); };

writeFileSync(join(dir, 'world.js'), `
export const server = { rows: new Map(), clock: 0 };
// REAL ISO instants, deliberately. An earlier version of this harness used 'T1'/'T2' placeholders --
// Date.parse turns those into NaN, so isNewerInstant() always returned false, reconcile() always took
// its adopt branch, and a regression check passed for entirely the wrong reason. Server times sit
// slightly in the PAST so that a local edit stamped with nowIso() is genuinely newer, which is the
// real-world ordering reconcile() branches on.
const stamp = () => new Date(Date.now() - 10000 + (++server.clock)).toISOString();
export function seed(id, stats){ server.rows.set(id, { id, owner_id:'me', name:'X',
  kind:'chargen', stats, ap:0, campaign_id:null, updated_at:stamp() }); }
export function serverSpent(id){ const r = server.rows.get(id); return r ? r.stats.spent : null; }
export function makeLS(){ const m = new Map(); return {
  getItem:k=>m.has(k)?m.get(k):null, setItem:(k,v)=>m.set(k,String(v)), removeItem:k=>m.delete(k) }; }
export const supabase = { from(){
  const q = { _op:null, _payload:null, _eq:{} };
  q.update = p => { q._op='update'; q._payload=p; return q; };
  q.insert = p => { q._op='insert'; q._payload=p; return q; };
  q.delete = () => { q._op='delete'; return q; };
  q.select = () => { if(!q._op) q._op='select'; return q; };
  q.eq = (c,v) => { q._eq[c]=v; return q; };
  q.maybeSingle = async () => { if (server.onRead) await server.onRead(q._eq.id); const r = server.rows.get(q._eq.id); return { data: r?{...r}:null, error:null }; };
  q.then = (res,rej) => run().then(res,rej);
  async function run(){
    const id = q._eq.id;
    if (q._op === 'update') {
      const r = server.rows.get(id);
      if (!r) return { data: [], error:null };
      // THE GUARD: when a base was supplied it must still match the row's current updated_at.
      if (q._eq.updated_at != null && q._eq.updated_at !== r.updated_at) return { data: [], error:null };
      Object.assign(r, q._payload); r.updated_at = stamp();
      return { data:[{ id:r.id, updated_at:r.updated_at, ap:r.ap }], error:null };
    }
    if (q._op === 'insert') {
      const r = { ...q._payload, ap:0, campaign_id:null, updated_at:stamp() };
      server.rows.set(r.id, r); return { data:[{ id:r.id, updated_at:r.updated_at, ap:r.ap }], error:null };
    }
    if (q._op === 'delete') {
      // deleteRaceScenario() below flips this to simulate "this device's OWN delete request hasn't
      // confirmed yet" (replayDelete() catches the error and leaves the tombstone pending) while the
      // row is separately removed from server.rows directly -- modelling the real ambiguous window
      // where the delete has, in fact, already landed server-side.
      if (server.deleteShouldFail) return { data: null, error: { message: 'network hiccup (test)' } };
      server.rows.delete(id);
      return { data: null, error: null };
    }
    const r = server.rows.get(id); return { data: r?[{...r}]:[], error:null };
  }
  return q; } };
export function setDeleteShouldFail(v){ server.deleteShouldFail = v; }
// A one-shot hook fired from inside stub-auth.js's currentUser() -- lets a test inject "something else
// happened while this push was awaiting currentUser()" without needing real network latency. Cleared
// before the injected function runs so a nested currentUser() call (e.g. deleteCharacter()'s own) does
// not re-trigger it.
export const raceInjection = { pending: null };
export function armRaceDuringCurrentUser(fn){ raceInjection.pending = fn; }
`);
writeFileSync(join(dir, 'stub-auth.js'),
  `import { raceInjection } from './world.js';\n` +
  `export async function currentUser(){ if (raceInjection.pending) { const fn = raceInjection.pending; raceInjection.pending = null; await fn(); } return { id:'me' }; }\n`);
writeFileSync(join(dir, 'stub-cs.js'),   `export const isCloudCharId = id => typeof id === 'string' && id.includes('-');\n`);

/** Turn a real sync.js source into a self-contained "page" module with stubbed deps and its own
 *  localStorage. Each distinct filename is a separate module instance = a separate open page. */
function makePage(src, name) {
  let s = src
    // feat/chargen-cloud-autosave-flush (Part A) added withKeepalive to this import; this harness has
    // no use for it (nothing here exercises the pagehide/keepalive flush path), so it's stubbed out
    // rather than routed anywhere real — dropping the export line too, or the module would try to
    // re-export a binding that was never imported.
    .replace("import { supabase, withKeepalive } from './supabase-client.js';", "import { supabase, makeLS } from './world.js';")
    .replace('export { withKeepalive };\n', '')
    .replace("import { currentUser } from './auth.js';", "import { currentUser } from './stub-auth.js';")
    .replace("import { isCloudCharId } from './character-store.js';", "import { isCloudCharId } from './stub-cs.js';")
    // Module-scoped bindings shadow the globals inside this module only — one storage per page, and
    // navigator.onLine is undefined under Node, which would otherwise make every call bail out early.
    .replace('const LS_PREFIX',
             'const localStorage = globalThis.__LS_FOR__();\nconst navigator = { onLine: true };\nconst LS_PREFIX');
  writeFileSync(join(dir, name), s);
  return name;
}

const liveSrc = readFileSync(join(REPO, 'js/sync.js'), 'utf8');
const world = await import(pathToFileURL(join(dir, 'world.js')).href);
async function openPage(file) {
  const ls = world.makeLS();
  globalThis.__LS_FOR__ = () => ls;
  return import(pathToFileURL(join(dir, file)).href);
}


console.log('\nreliability — storage failures and sync fan-out\n');

// --- 1. localStorage that refuses writes ------------------------------------------------------------
{
  world.server.rows.clear(); world.server.clock = 0;
  const ID = 'f1-aaaa-bbbb-cccc'; world.seed(ID, { spent: 1 });
  const ls = world.makeLS();
  const realSet = ls.setItem; let full = false;
  ls.setItem = (k, v) => { if (full) throw new Error('QuotaExceededError'); return realSet(k, v); };
  globalThis.__LS_FOR__ = () => ls;
  makePage(liveSrc, 'full.js');
  const A = await import(pathToFileURL(join(dir, 'full.js')).href);
  await A.loadCharacter(ID);
  full = true;
  let threw = null, r = null;
  try { r = await A.saveCharacter({ id: ID, name: 'X', kind: 'chargen', stats: { spent: 9 } }); } catch (e) { threw = e; }
  ok('a full localStorage does not make saveCharacter throw', threw === null);
  ok('  the cloud push still happened (server holds spent 9)', world.serverSpent(ID) === 9);
  ok('  the result reports synced:true', r && r.synced === true);
  ok('  and localFailed:true so the tool can warn', r && r.localFailed === true);
  full = false;
  const r2 = await A.saveCharacter({ id: ID, name: 'X', kind: 'chargen', stats: { spent: 10 } });
  ok('with room again, localFailed is false and the save succeeds', r2.synced === true && !r2.localFailed);
  full = true;
  let t2 = null; try { A.noteEdit(ID); } catch (e) { t2 = e; }
  ok('noteEdit on a full store does not throw either', t2 === null);
}

// --- 2. syncAll: limited concurrency, honest counts ----------------------------------------------
{
  world.server.rows.clear(); world.server.clock = 0;
  const ids = Array.from({ length: 10 }, (_, i) => 'sa' + i + '-aaaa-bbbb-cccc');
  ids.forEach(id => world.seed(id, { spent: 1 }));
  const ls = world.makeLS(); globalThis.__LS_FOR__ = () => ls;
  makePage(liveSrc, 'syncall.js');
  const A = await import(pathToFileURL(join(dir, 'syncall.js')).href);
  for (const id of ids) await A.loadCharacter(id);          // puts all ten in this device's index
  let inFlight = 0, peak = 0, calls = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  world.server.onRead = async () => { calls++; inFlight++; peak = Math.max(peak, inFlight); await sleep(20); inFlight--; };
  const r = await A.syncAll();
  ok('syncAll reconciles all 10 characters', r.synced === 10 && r.failed === 0, JSON.stringify({ synced: r.synced, failed: r.failed }));
  ok('  with limited concurrency: more than 1 at once, never more than 4 (peak ' + peak + ')', peak > 1 && peak <= 4);
  ok('  each character was read once', calls === 10);
  // errors are still counted, not hidden: make two of the reads fail
  let k = 0;
  world.server.onRead = async id => { if (id === ids[2] || id === ids[7]) throw new Error('network (test)'); };
  const r2 = await A.syncAll();
  ok('failed reconciles are skipped but counted (synced 8, failed 2)', r2.synced === 8 && r2.failed === 2 && r2.failedIds.includes(ids[2]) && r2.failedIds.includes(ids[7]), JSON.stringify({ synced: r2.synced, failed: r2.failed }));
  world.server.onRead = null;
  const r3 = await A.syncAll();
  ok('a later pass with the server healthy clears them (synced 10, failed 0)', r3.synced === 10 && r3.failed === 0);
}

// --- 3. recent-characters store: capped by total bytes, oldest first, current character kept ---------
{
  const mem = new Map();
  globalThis.localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)),
                              removeItem: k => mem.delete(k), get length() { return mem.size; } };
  const CS = await import(pathToFileURL(join(REPO, 'js/character-store.js')).href + '?cap');
  // a ~65 KB, 280-event log, like the one measured in the 2026-12-31 review (844 KB store before the cap)
  const mkLog = n => Array.from({ length: n }, (_, i) => ({ seq: i + 1, type: 'buy', cat: 'skill', cost: 1, label: 'Skill: ' + 'x'.repeat(200), payload: { v: 'S' + i }, ts: 1000 + i }));
  const rec = (id, n, t) => { CS.recordAutosave({ tool: 'livesheet', id, name: 'Char ' + id, rules: 'v', LOG: mkLog(n).map(e => ({ ...e, ts: e.ts + t })), SEQ: n + 1 }); CS.flushRecentAutosave(); };
  // five snapshots of the same big character, far enough apart in LOG size to each cut a ring slot
  for (let n = 100; n <= 280; n += 45) rec('big', n, 0);
  rec('other1', 280, 5000); rec('other2', 280, 9000); rec('big', 280, 20000);
  const raw = mem.get('pactRecentV1');
  ok(`store stays under the cap (${raw.length} <= ${CS.RECENT_MAX_BYTES})`, raw.length <= CS.RECENT_MAX_BYTES);
  const st = JSON.parse(raw);
  ok('the current character is still there and is newest', st.chars[0] && st.chars[0].id === 'big' && st.chars[0].LOG.length === 280);
  ok('  and its ring slot 0 is the same current state', st.saves[0] && st.saves[0].id === 'big' && st.saves[0].logLen === 280);
  ok('the oldest ring slot (100 events) was dropped, not the newest', !st.saves.some(x => x.logLen === 100) && st.saves.length < 8);
  // one character whose single copy is bigger than the cap alone: it must survive on its own
  mem.clear();
  const huge = CS.trimRecentToBytes({ chars: [{ id: 'h', LOG: mkLog(2000), name: 'h' }], saves: [{ id: 'h', LOG: mkLog(2000), name: 'h' }] }, 1000);
  ok('a single over-cap character is kept (chars[0]) rather than lost', huge.chars.length === 1 && huge.chars[0].id === 'h');
  // old behaviour for contrast: the same sequence without a cap would be far larger
  const uncapped = JSON.stringify({ chars: [1, 2, 3].map(() => ({ LOG: mkLog(280) })), saves: Array.from({ length: 10 }, () => ({ LOG: mkLog(280) })) }).length;
  ok(`  (for scale: 13 uncapped copies of a 280-event log would be ${Math.round(uncapped / 1000)} KB)`, uncapped > CS.RECENT_MAX_BYTES * 2);
  delete globalThis.localStorage;
}

// --- 4. import validation and the "older than the saved copy" comparison -------------------------------
{
  const CS = await import(pathToFileURL(join(REPO, 'js/character-store.js')).href + '?imp');
  const good = { schema: 'pact-character/1', name: 'T', LOG: [{ seq: 1, type: 'award', amount: 5 }], SEQ: 2, id: 'a-b' };
  ok('a normal envelope is accepted', CS.validateImportedCharacter(good).ok);
  ok('an old untagged file (no schema, no id) is accepted', CS.validateImportedCharacter({ LOG: [{ type: 'name', name: 'x' }] }).ok);
  const bad = (name, d) => { const r = CS.validateImportedCharacter(d); ok('refused: ' + name + (r.reason ? ' (' + r.reason + ')' : ''), r.ok === false && !!r.reason); };
  bad('null', null); bad('an array', []); bad('a string', 'hi');
  bad('LOG is not an array', { schema: 'pact-character/1', LOG: 'oops' });
  bad('no LOG at all', { schema: 'pact-character/1', name: 'x' });
  bad('an event without a type', { LOG: [{ amount: 1 }] });
  bad('an event that is a number', { LOG: [3] });
  bad('a different schema tag', { schema: 'something-else/1', LOG: [] });
  bad('SEQ is a string', { LOG: [], SEQ: 'x' });
  bad('id is an object', { LOG: [], id: {} });
  // every real event fixture shipped with the repo must still be accepted (no false refusals)
  const { readdirSync } = await import('node:fs');
  let fx = 0, refused = [];
  for (const sub of ['events', 'live-sheets']) {
    let files = []; try { files = readdirSync(join(REPO, 'testing/fixtures', sub)).filter(f => f.endsWith('.json')); } catch (e) {}
    for (const f of files) {
      let j; try { j = JSON.parse(readFileSync(join(REPO, 'testing/fixtures', sub, f), 'utf8')); } catch (e) { continue; }
      const d = j && j.LOG ? j : (j && Array.isArray(j.events) ? { LOG: j.events } : null);
      if (!d) continue; fx++;
      if (!CS.validateImportedCharacter(d).ok) refused.push(f);
    }
  }
  ok(`real fixtures with a LOG are all accepted (${fx} checked${refused.length ? ', refused: ' + refused.join(',') : ''})`, fx > 0 && refused.length === 0);
  const L = n => Array.from({ length: n }, (_, i) => ({ type: 'x', seq: i }));
  ok('file with fewer events than the saved copy -> warning naming both counts', /file has 3 .* saved copy has 5/.test(CS.importOlderThanCloudWarning(L(3), L(5)) || ''));
  ok('file with the same number of events -> no warning', CS.importOlderThanCloudWarning(L(5), L(5)) === null);
  ok('file with more events than the saved copy -> no warning', CS.importOlderThanCloudWarning(L(7), L(5)) === null);
  ok('no saved copy -> no warning', CS.importOlderThanCloudWarning(L(7), undefined) === null);
}

// --- 5. recordAutosave is debounced, but no edit can be lost -----------------------------------------
{
  const mem = new Map(); let writes = 0;
  globalThis.localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => { if (k === 'pactRecentV1') writes++; mem.set(k, String(v)); },
                              removeItem: k => mem.delete(k) };
  const CS = await import(pathToFileURL(join(REPO, 'js/character-store.js')).href + '?deb');
  const LOGN = n => Array.from({ length: n }, (_, i) => ({ seq: i + 1, type: 'x', ts: 1000 + i }));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const entry = (id, n) => ({ tool: 'livesheet', id, name: 'N' + id, rules: 'v', LOG: LOGN(n), SEQ: n + 1 });
  const stored = () => { const r = mem.get('pactRecentV1'); return r ? JSON.parse(r) : null; };

  for (let i = 1; i <= 50; i++) CS.recordAutosave(entry('a', i));          // 50 rapid edits
  ok('50 rapid edits write nothing yet (debounced)', writes === 0, 'writes=' + writes);
  CS.flushRecentAutosave();
  ok('flush writes exactly once, with the LAST edit', writes === 1 && stored().chars[0].logLen === 50);
  CS.flushRecentAutosave();
  ok('a second flush with nothing waiting writes nothing', writes === 1);

  // trailing save: an edit followed by quiet is written by the timer alone (no flush call)
  mem.clear(); writes = 0;
  CS.recordAutosave(entry('b', 7));
  ok('a single edit is not written immediately', writes === 0);
  await sleep(CS.RECENT_DEBOUNCE_MS + 400);
  ok('  but the trailing timer writes it after the quiet period', writes === 1 && stored().chars[0].id === 'b' && stored().chars[0].logLen === 7);

  // switching character flushes the one that was waiting (it is not swallowed)
  mem.clear(); writes = 0;
  CS.recordAutosave(entry('c', 3));
  CS.recordAutosave(entry('d', 4));
  CS.flushRecentAutosave();
  const ids = (stored().chars || []).map(c => c.id);
  ok('switching characters keeps both (' + ids.join(',') + ')', ids.includes('c') && ids.includes('d'));

  // pagehide / visibilitychange flush: simulate a browser with window + document event targets
  mem.clear(); writes = 0;
  const handlers = {};
  globalThis.addEventListener = (n, f) => { handlers[n] = f; };
  globalThis.document = { visibilityState: 'visible', addEventListener: (n, f) => { handlers['doc:' + n] = f; } };
  const CS2 = await import(pathToFileURL(join(REPO, 'js/character-store.js')).href + '?deb2');
  CS2.recordAutosave(entry('e', 9));
  ok('hide handlers were registered', typeof handlers.pagehide === 'function' && typeof handlers['doc:visibilitychange'] === 'function');
  ok('nothing written before the page is hidden', writes === 0);
  globalThis.document.visibilityState = 'hidden'; handlers['doc:visibilitychange']();
  ok('going to the background flushes the waiting edit at once', writes === 1 && stored().chars[0].id === 'e');
  CS2.recordAutosave(entry('e', 10)); handlers.pagehide();
  ok('pagehide flushes the waiting edit at once', writes === 2 && stored().chars[0].logLen === 10);
  delete globalThis.addEventListener; delete globalThis.document; delete globalThis.localStorage;
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail ? '✗' : '✓'} ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
