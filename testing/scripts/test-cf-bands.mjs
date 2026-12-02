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
const R = new Function('esc', renderSrc + '; return {cfBandFor, cfValueHTML, cfInk};')(esc);
const P = new Function(panelSrc + '; return {parseBandLines, formatBandLines};')();
let failed = 0;
function eq(name, got, want){ const ok = JSON.stringify(got) === JSON.stringify(want); if(!ok){ failed++; console.log('FAIL', name, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)); } else console.log('ok  ', name); }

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
console.log(failed ? failed + ' FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
