// fix/dm-console-custom-fields: setCharacterCustomFields must merge, never replace. Fake supabase, no network.
// Run: node testing/scripts/test-cf-save-merge.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../js/dm.js'), 'utf8');
const a = src.indexOf('export async function setCharacterCustomFields');
const b = src.indexOf('/**', src.indexOf('export function mergeCustomFields'));
const body = src.slice(a, b).replace(/export /g, '');
let failed = 0;
const eq = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); if (!ok) { failed++; console.log('FAIL', n, JSON.stringify(g), JSON.stringify(w)); } else console.log('ok  ', n); };
function fake(stored, readErr) {
  const db = { row: stored, writes: [] };
  const supabase = { from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => readErr ? { data: null, error: new Error('read failed') } : { data: db.row == null ? null : { custom_fields: db.row }, error: null } }) }),
    upsert: async (r) => { db.writes.push(r); db.row = r.custom_fields; return { error: null }; },
  }) };
  return { db, supabase };
}
const mk = (supabase) => new Function('supabase', body + '; return {setCharacterCustomFields, mergeCustomFields};')(supabase);
let f = fake({ num1: 5, num2: -35, text1: 'old text', text2: 'hidden slot kept' });
let api = mk(f.supabase);
await api.setCharacterCustomFields('c1', { num1: 9, text1: 'new' });
eq('untouched slots survive', f.db.row, { num1: 9, num2: -35, text1: 'new', text2: 'hidden slot kept' });
f = fake(null); api = mk(f.supabase);
await api.setCharacterCustomFields('c1', { num1: 1 });
eq('no row yet', f.db.row, { num1: 1 });
f = fake({ num1: 5 }, true); api = mk(f.supabase);
let threw = false; try { await api.setCharacterCustomFields('c1', { num1: 1 }); } catch (e) { threw = true; }
eq('read failure stops the save, writes nothing', [threw, f.db.writes.length], [true, 0]);
eq('merge ignores junk existing', api.mergeCustomFields([1, 2], { a: 1 }), { a: 1 });
eq('merge with no values keeps all', api.mergeCustomFields({ a: 1 }, null), { a: 1 });
console.log(failed ? failed + ' FAILED' : 'all passed'); process.exit(failed ? 1 : 0);
