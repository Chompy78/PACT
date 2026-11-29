#!/usr/bin/env node
/**
 * sync-keep-name-ci.mjs — the gate for js/sync.js's rule that a stand-in name never replaces a real one
 * (fix/keep-name-on-blank-save).
 *
 * WHY THIS EXISTS. Both tools save with `name: build.name || 'Character'`. A character whose history has
 * no name event (older campaign sheets) builds with a blank name, so the first save after opening it wrote
 * 'Character' over the real name already on the cloud record (an Amble player's sheet, 2026-11-27; three
 * older sheets show the same state). saveCharacter() now keeps the existing name when the incoming one is
 * blank or a stand-in.
 *
 * Same technique as sync-concurrency-ci.mjs: stub the server, give each simulated page its own
 * localStorage, run the real js/sync.js. The first scenario is DIFFERENTIAL: it also runs a deliberately
 * reverted copy and fails if the bug does NOT reproduce there, so it cannot pass vacuously.
 *
 * Run:  node testing/scripts/sync-keep-name-ci.mjs        (expect 0 failed; exits non-zero otherwise)
 * Uses only Node built-ins — no npm, no browser, no network.
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dir = mkdtempSync(join(tmpdir(), 'pact-sync-name-'));
let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? pass++ : fail++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`); };

// --- the stubbed world: one shared server, one localStorage per simulated page -------------------
// Extends sync-concurrency-ci.mjs's stub with a per-payload artificial delay (stats.__delayMs), the
// only addition needed here: proving the anti-regression guard requires two overlapping pushes that
// resolve OUT OF the order they started in, which needs a real, controllable timing gap.
writeFileSync(join(dir, 'world.js'), `
export const server = { rows: new Map(), clock: 0 };
const stamp = () => new Date(Date.now() - 10000 + (++server.clock)).toISOString();
export function seed(id, stats, name){ server.rows.set(id, { id, owner_id:'me', name:name||'X',
  kind:'chargen', stats, ap:0, campaign_id:null, updated_at:stamp() }); }
export function setServerUpdatedAt(id, iso){ const r = server.rows.get(id); if (r) r.updated_at = iso; }
export function makeLS(){ const m = new Map(); return {
  getItem:k=>m.has(k)?m.get(k):null, setItem:(k,v)=>m.set(k,String(v)), removeItem:k=>m.delete(k) }; }
export const supabase = { from(){
  const q = { _op:null, _payload:null, _eq:{}, _select:null };
  q.update = p => { q._op='update'; q._payload=p; return q; };
  q.insert = p => { q._op='insert'; q._payload=p; return q; };
  q.select = (cols) => { if(!q._op) q._op='select'; q._select = cols; return q; };
  q.eq = (c,v) => { q._eq[c]=v; return q; };
  q.maybeSingle = async () => {
    if (q._delayMs) await new Promise(r=>setTimeout(r, q._delayMs));
    const r = server.rows.get(q._eq.id);
    if (!r) return { data:null, error:null };
    // A checkFreshness()-shaped select ('id, updated_at') must not leak other columns — mirrors the
    // narrower select js/sync.js actually issues.
    if (q._select === 'id, updated_at') return { data: { id:r.id, updated_at:r.updated_at }, error:null };
    return { data: {...r}, error:null };
  };
  q.then = (res,rej) => run().then(res,rej);
  async function run(){
    const id = q._eq.id;
    const delayMs = q._payload && q._payload.stats && q._payload.stats.__delayMs;
    if (delayMs) await new Promise(r=>setTimeout(r, delayMs));
    if (q._op === 'update') {
      const r = server.rows.get(id);
      if (!r) return { data: [], error:null };
      if (q._eq.updated_at != null && q._eq.updated_at !== r.updated_at) return { data: [], error:null };
      Object.assign(r, q._payload); r.updated_at = stamp();
      return { data:[{ id:r.id, updated_at:r.updated_at, ap:r.ap }], error:null };
    }
    if (q._op === 'insert') {
      const r = { ...q._payload, ap:0, campaign_id:null, updated_at:stamp() };
      server.rows.set(r.id, r); return { data:[{ id:r.id, updated_at:r.updated_at, ap:r.ap }], error:null };
    }
    const r = server.rows.get(id); return { data: r?[{...r}]:[], error:null };
  }
  return q; } };
`);
// checkFreshness()'s select is a plain \`await\`, not a \`.then\` chain hop through run() — its own
// maybeSingle() handles the narrower 'id, updated_at' shape directly above.
let _authOK = true, _online = true;
writeFileSync(join(dir, 'stub-auth.js'),
  `export async function currentUser(){ return globalThis.__AUTH_OK__() ? { id:'me' } : null; }\n`);
writeFileSync(join(dir, 'stub-cs.js'), `export const isCloudCharId = id => typeof id === 'string' && id.includes('-');\n`);

/** Turn a real sync.js source into a self-contained "page" module with stubbed deps and its own
 *  localStorage/navigator, so multiple concurrent "pages" (and online/offline toggling) can coexist. */
function makePage(src, name) {
  const s = src
    .replace("import { supabase, withKeepalive } from './supabase-client.js';", "import { supabase } from './world.js';")
    .replace("import { currentUser } from './auth.js';", "import { currentUser } from './stub-auth.js';")
    .replace("import { isCloudCharId } from './character-store.js';", "import { isCloudCharId } from './stub-cs.js';")
    .replace('export { withKeepalive };', '')
    .replace('const LS_PREFIX',
             'const localStorage = globalThis.__LS_FOR__();\nconst navigator = { get onLine(){ return globalThis.__ONLINE__(); } };\nconst LS_PREFIX');
  writeFileSync(join(dir, name), s);
  return name;
}

const liveSrc = readFileSync(join(REPO, 'js/sync.js'), 'utf8');
const world = await import(pathToFileURL(join(dir, 'world.js')).href);

async function openPage(file) {
  const ls = world.makeLS();
  globalThis.__LS_FOR__ = () => ls;
  globalThis.__ONLINE__ = () => _online;
  globalThis.__AUTH_OK__ = () => _authOK;
  return import(pathToFileURL(join(dir, file)).href);
}


console.log('\nsync keep-name — a stand-in name never replaces a real one\n');
let n = 0;
const fresh = () => makePage(liveSrc, `p${++n}.js`);
const reverted = () => {
  const r = liveSrc.replace("_nameToKeep(name ?? prev?.name ?? 'New Character', prev?.name)", "(name ?? prev?.name ?? 'New Character')");
  if (r === liveSrc) throw new Error('could not build the reverted copy: sync.js changed shape');
  return makePage(r, `rev${++n}.js`);
};
const serverName = id => world.server.rows.get(id).name;
async function save(file, id, name, seed = 'Anders Pipeleaf') {
  world.server.rows.clear(); world.server.clock = 0; _online = true; _authOK = true;
  if (seed != null) world.seed(id, { spent: 1 }, seed);
  const A = await openPage(file);
  if (seed != null) await A.loadCharacter(id);
  await A.saveCharacter({ id, name, kind: 'livesheet', stats: { spent: 2 } });
  return serverName(id);
}

console.log('  the bug, and that the check can see it');
{
  const ID = 'keep-aaaa-0001';
  ok('REVERTED copy: save with the stand-in "Character" overwrites the real name (bug reproduces)', await save(reverted(), ID, 'Character') === 'Character');
  ok('REVERTED copy: save with a blank name overwrites it too', await save(reverted(), ID, '') === '');
  ok('live: save with "Character" keeps the real name', await save(fresh(), ID, 'Character') === 'Anders Pipeleaf');
  ok('live: save with a blank name keeps the real name', await save(fresh(), ID, '') === 'Anders Pipeleaf');
  ok('live: save with "  " keeps the real name', await save(fresh(), ID, '  ') === 'Anders Pipeleaf');
  ok('live: save with "New Character" keeps the real name', await save(fresh(), ID, 'New Character') === 'Anders Pipeleaf');
}
console.log('  a real name still wins');
{
  const ID = 'keep-aaaa-0002';
  ok('a new real name replaces the old one (rename works)', await save(fresh(), ID, 'Anders P.') === 'Anders P.');
  ok('the same real name saves unchanged', await save(fresh(), ID, 'Anders Pipeleaf') === 'Anders Pipeleaf');
}
console.log('  nothing to keep');
{
  const ID = 'keep-aaaa-0003';
  ok('a brand-new character saved as "Character" is stored as "Character" (nothing real to keep)', await save(fresh(), ID, 'Character', null) === 'Character');
  ok('a cloud record that is itself named "Character" can be renamed', await save(fresh(), ID, 'Wren', 'Character') === 'Wren');
  ok('a cloud record named "Character" stays that way on a blank save (no regression)', await save(fresh(), ID, '', 'Character') === '');
}
console.log('  survives a second save in the same page');
{
  const ID = 'keep-aaaa-0004';
  world.server.rows.clear(); world.server.clock = 0; _online = true; _authOK = true;
  world.seed(ID, { spent: 1 }, 'Anders Pipeleaf');
  const A = await openPage(fresh());
  await A.loadCharacter(ID);
  await A.saveCharacter({ id: ID, name: 'Character', kind: 'livesheet', stats: { spent: 2 } });
  await A.saveCharacter({ id: ID, name: 'Character', kind: 'livesheet', stats: { spent: 3 } });
  ok('two stand-in saves in a row still keep the real name', serverName(ID) === 'Anders Pipeleaf');
  ok('the stats still saved (the fix touches only the name)', world.server.rows.get(ID).stats.spent === 3);
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
