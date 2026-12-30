// feat/dm-custom-field-bands: checks the pure band helpers in tools/DM-Console.html.
// Run: node testing/scripts/test-cf-bands.mjs   (exit 1 on any failure)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../tools/DM-Console.html'), 'utf8');
function grab(startMarker, endMarker){
  const a = html.indexOf(startMarker); if(a < 0) throw new Error('missing '+startMarker);
  const b = html.indexOf(endMarker, a); if(b < 0) throw new Error('missing '+endMarker);
  return html.slice(a, b);
}
const esc = s => String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
// render-side helpers (CF_HEX .. just before the popover wiring)
const renderSrc = grab('  var CF_HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;\n  function cfBandFor', '  (function wireCfBandPopover');
// panel-side helpers (parse/format)
const panelSrc = grab('  var CF_HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;\n  function parseBandLines', '  function loadCustomFieldDefsIntoPanel');
const R = new Function('esc', renderSrc + '; return {cfBandFor, cfValueHTML, cfInk, cfCoerce};')(esc);
const P = new Function(panelSrc + '; return {parseBandLines, formatBandLines};')();
let failed = 0;
function eq(name, got, want){ const ok = JSON.stringify(got) === JSON.stringify(want); if(!ok){ failed++; console.log('FAIL', name, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)); } else console.log('ok  ', name); }

eq('coerce number', R.cfCoerce('num1', '12'), 12);
eq('coerce negative decimal', R.cfCoerce('num2', ' -3.5 '), -3.5);
eq('coerce real minus', R.cfCoerce('num1', '\u221235'), -35);
eq('coerce blank number stays blank', R.cfCoerce('num1', ''), '');
eq('coerce junk number is blank', R.cfCoerce('num1', 'abc'), '');
eq('coerce zero is 0 not blank', R.cfCoerce('num1', '0'), 0);
eq('coerce text untouched', R.cfCoerce('text1', '  hi 12 '), '  hi 12 ');
eq('old string value still bands', R.cfBandFor({ bands: [{ min: 0, label: 'z' }, { min: 10, label: 'y' }] }, '12').label, 'y');
const text = ['0 | Untouched | #7a8a7a | Nothing yet.', '10 | Tarnished | #b8860b | Disadvantage with unfamiliar animals | and more', '1 | Tainted | #8f9d4a | Minor', 'junk line', '30 | Corrupted | red | no valid colour'].join('\n');
const bands = P.parseBandLines(text);
eq('parse sorts by from', bands.map(b => b.min), [0, 1, 10, 30]);
eq('parse keeps | inside effect', bands[2].note, 'Disadvantage with unfamiliar animals | and more');
eq('parse drops bad colour', bands[3].color, '');
eq('parse drops junk line', bands.length, 4);
eq('round trip', P.parseBandLines(P.formatBandLines(bands)), bands);
const def = { label: 'Dark AP', bands };
eq('value 0 -> Untouched', R.cfBandFor(def, 0).label, 'Untouched');
eq('value -1 (below lowest) -> lowest band', R.cfBandFor(def, -1).label, 'Untouched');
eq('value "9" string -> Tainted', R.cfBandFor(def, '9').label, 'Tainted');
eq('value 10 -> Tarnished (edge)', R.cfBandFor(def, 10).label, 'Tarnished');
eq('value 29 -> Tarnished', R.cfBandFor(def, 29).label, 'Tarnished');
eq('value 500 -> top band', R.cfBandFor(def, 500).label, 'Corrupted');
eq('blank -> none', R.cfBandFor(def, ''), null);
eq('null -> none', R.cfBandFor(def, null), null);
eq('not a number -> none', R.cfBandFor(def, 'abc'), null);
eq('no bands -> none', R.cfBandFor({ label: 'x' }, 5), null);
eq('empty bands -> none', R.cfBandFor({ label: 'x', bands: [] }, 5), null);
const hostile = { label: 'X', bands: [{ min: 0, label: '<img src=x onerror=alert(1)>', color: 'red;background:url(x)', note: '"><script>' }] };
const out = R.cfValueHTML(hostile, 3);
eq('hostile label escaped', out.includes('<img'), false);
eq('hostile colour not used', out.includes('url(x)'), false);
eq('ink dark on light', R.cfInk('#ffffff'), '#1b1b1b');
eq('ink light on dark', R.cfInk('#222'), '#ffffff');

// ---- down bands (feat/dm-console-custom-fields): negative scales ----
// Differential: the ORIGINAL cfBandFor (copied verbatim from before this change) must give the same band as the new one
// for every band set that has no down band, which is every campaign saved so far (the live Amble set is ascending).
function oldBandFor(def, v){
  if(!def || !Array.isArray(def.bands) || !def.bands.length || v==null || v==='') return null;
  var n = Number(v); if(!isFinite(n)) return null;
  var hit = def.bands[0];
  for(var i=0;i<def.bands.length;i++){ if(n >= Number(def.bands[i].min)) hit = def.bands[i]; }
  return hit;
}
const sets = [
  bands,
  P.parseBandLines('0 | Pure | #fff | a\n25 | Touched | #ccc | b\n50 | Dark | #333 | c\n100 | Lost | #000 | d'),
  P.parseBandLines('-60 | Deep\n-30 | Low\n0 | Mid\n30 | High'),   // negative mins written the OLD way, ascending
  P.parseBandLines('5 | Only'),
  [{ min: 10, label: 'unsorted hi' }, { min: 0, label: 'unsorted lo' }],   // unsorted array: old behaviour is array order
];
const vals = [];
for(let x = -120; x <= 220; x += 0.5) vals.push(x);
vals.push('7', '-3', ' 12 ', '', null, undefined, 'abc', NaN, Infinity, '1e2');
let diffs = 0, checked = 0;
for(const bs of sets) for(const v of vals){
  checked++;
  const a = oldBandFor({ label: 'x', bands: bs }, v), b = R.cfBandFor({ label: 'x', bands: bs }, v);
  if(JSON.stringify(a) !== JSON.stringify(b)){ diffs++; if(diffs < 5) console.log('DIFF', JSON.stringify(bs), v, a, b); }
}
eq('ascending sets: new cfBandFor identical to the old one (' + checked + ' cases)', diffs, 0);

const neg = P.parseBandLines(['<= -60 | Brutal | #5a0000 | worst', '<= -30 | Cruel | #8b0000 | bad', '<= 0 | Cold | #446 | meh', '10 | Warm | #b8860b | ok', '40 | Kind | #2a7 | good'].join('\n'));
eq('down lines parse with dir', neg.filter(b => b.dir === 'down').map(b => b.min), [-60, -30, 0]);
eq('up lines carry no dir', neg.filter(b => !b.dir).map(b => b.min), [10, 40]);
eq('round trip keeps down bands', P.parseBandLines(P.formatBandLines(neg)), neg);
const nd = { label: 'Standing', bands: neg };
eq('-35 -> Cruel (nearest threshold above)', R.cfBandFor(nd, -35).label, 'Cruel');
eq('-30 -> Cruel (edge)', R.cfBandFor(nd, -30).label, 'Cruel');
eq('-29.5 -> Cold', R.cfBandFor(nd, -29.5).label, 'Cold');
eq('-60 -> Brutal (edge)', R.cfBandFor(nd, -60).label, 'Brutal');
eq('-500 -> Brutal', R.cfBandFor(nd, -500).label, 'Brutal');
eq('0 -> Cold', R.cfBandFor(nd, 0).label, 'Cold');
eq('1 (between down and up) -> lowest up band', R.cfBandFor(nd, 1).label, 'Warm');
eq('15 -> Warm', R.cfBandFor(nd, 15).label, 'Warm');
eq('99 -> Kind', R.cfBandFor(nd, 99).label, 'Kind');
eq('only down bands, value above all -> none', R.cfBandFor({ label: 'x', bands: P.parseBandLines('<= -30 | Cruel') }, 5), null);
eq('unicode ≤ accepted', P.parseBandLines('\u2264 -30 | Cruel')[0].dir, 'down');

// ---- minus signs and unreadable lines ----
eq('U+2212 minus is read as -', P.parseBandLines('\u221230 | Low')[0].min, -30);
eq('en dash read as -', P.parseBandLines('\u201330 | Low')[0].min, -30);
eq('U+2212 after <= is read', P.parseBandLines('<= \u221230 | Cruel')[0].min, -30);
const sk = [];
const got = P.parseBandLines('10 | Ok\nabc | Bad\n\n  <= x | Worse\n20 | Fine', sk);
eq('good lines kept around bad ones', got.map(b => b.min), [10, 20]);
eq('bad lines reported, blanks not', sk, ['abc | Bad', '<= x | Worse']);
eq('no skipped array still works', P.parseBandLines('abc').length, 0);
const sk2 = []; P.parseBandLines(Array.from({ length: 22 }, (_, i) => i + ' | n' + i).join('\n'), sk2);
eq('lines past the 20 cap are reported', sk2.length, 2);
console.log(failed ? failed + ' FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
