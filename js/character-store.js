// PACT — shared character-store helpers (transport / storage / validation).
//
// Pure logic, no UI, no rules. The single home for cross-tool character glue that
// would otherwise be hand-copied into each tool's HTML — starting the correction of
// the "js/ holds shared logic, tools/ are UI-only" rule for persistence (see AGENTS.md).
//
// OWNERSHIP BOUNDARY (deliberate — see docs/plans/2026-07-09-chargen-livesheet-switch-button.md):
// this module owns the tool-AGNOSTIC handoff transport — writing/reading/validating/sweeping
// the localStorage payload that carries a character between CharGen and the Live Sheet.
// It does NOT apply a consumed payload to a tool's runtime: that stays tool-local
// (CharGen's _cgApplyEnvelope, the Live Sheet's importJSON-style assignment), because it
// touches each tool's own LOG/SEQ/DOM. Same split as engine.js (shared) vs emit/undo (local).
//
// Imported by each tool's <script type="module"> engine bridge and copied onto window,
// so the classic scripts can call these; UI boot is already gated on engine-ready, so the
// functions are guaranteed present before boot runs.

import { signPayload, verifyPayload } from './engine.js';   // tamper-evident save signing (D-GH48, Feature B)

// Stable per-character id — a UUID, because `characters.id` in Postgres is a `uuid` column.
//
// This used to mint 'c' + base36-timestamp + random (e.g. "cmscl7ilrr5muh"), migrated verbatim
// from the byte-identical copies both tools carried before this module existed. That predated the
// cloud entirely, and once cloud sync arrived it became a silent one-way door: a character born
// locally could NEVER be saved to the cloud, because Postgres rejects the id outright with
// `invalid input syntax for type uuid`. Worse, saveCharacter() writes localStorage before it
// pushes, so each failed attempt left a local-only copy behind — the same character appearing
// twice in My Characters, once from the cloud and once from the orphaned local record. Only
// cloud-BORN characters (invite redemption, which gets its id from the server) ever worked.
//
// Legacy 'c…' ids already in localStorage stay readable; js/sync.js's saveCharacter() migrates one
// to a fresh UUID the first time it's pushed, and returns the new id for the caller to adopt.
export function genCharId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // crypto.randomUUID needs a secure context; fall back to a v4 built from getRandomValues so
  // file:// and plain-http LAN testing still produce a cloud-compatible id.
  const b = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;   // version 4
  b[8] = (b[8] & 0x3f) | 0x80;   // variant 10x
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}

// Is this id one Postgres will accept for characters.id? Used by the sync layer to spot a legacy
// pre-UUID id and migrate it rather than firing a doomed insert.
const _UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isCloudCharId(id) { return _UUID_RE.test(String(id || '')); }

// ---- unified save/export file format (D-GH40) ----
// Before this, CharGen's native save, CharGen's "export to Live Sheet", and the Live Sheet's native
// save/export were three different shapes (one of them re-synthesizing a fake LOG instead of the real
// one, one of them dropping `id` entirely) — exactly the kind of divergence that made a file saved from
// one tool fail to load correctly in the other. Both tools now fold the identical LOG through the
// identical engine, so there is no reason left for more than one shape. Both tools' native Save/Export
// write CHAR_SCHEMA; both tools' native Load/Import accept it (plus their own legacy shapes, so no
// previously-saved file is stranded).

export const CHAR_SCHEMA = 'pact-character/1';

// Build the canonical envelope. `budget` is deliberately NOT included — Phase 2 Step 5 already made it
// fully derivable from the LOG's own `award` event (`economy(LOG).earned`), so it's redundant state that
// can drift; the Live Sheet's native save already omits it today with no ill effect.
//
// The envelope is SIGNED BY DEFAULT (D-GH48): signPayload() stamps a `sig` field so a hand-edited or
// corrupted save/export is detectable on load (tamper-evident, not tamper-proof — see engine.js). Signing
// is the default because a file that *leaves* the tool must be signed, and defaulting-on means a future
// export path is covered without anyone remembering to opt in. Pass `{ sign: false }` for the throwaway
// localStorage copies (CharGen autosave, Live Sheet local save) — those are never signature-checked on the
// way back in (the local load reads LOG directly), so signing them on every keystroke/buy is wasted work.
// `sig` is metadata the engine never reads, so a signed envelope prices and rebuilds identically to an
// unsigned one; older/unsigned files still load (verify → 'unsigned').
// `campaignId` records only the BINDING — which campaign this character belongs to — never the DM AP
// number itself. js/engine.js's ANTI-DOUBLE-COUNT INVARIANT forbids writing dmAp into an export: the
// cloud row keeps its `ap`, so a file carrying the number too would double-count the moment it synced
// back. Carrying the binding instead lets a reader do the correct thing without duplicating the value —
// fetch the authoritative `ap` from the server when signed in, and otherwise report DM AP as
// *unavailable* rather than silently zero, which is what made an exported campaign character read as
// wildly over budget. (Clone-to-standalone remains the one path that converts DM AP into log entries,
// and it is safe precisely because it severs the campaign and resets ap to 0 — see
// D-GH-2026-07-11-clone-campaign-character-standalone.)
export function buildCharacterEnvelope({ name, rules, LOG, SEQ, id, campaignId }, { sign = true } = {}) {
  const envelope = { schema: CHAR_SCHEMA, rules, name: name || '', LOG, SEQ, id };
  if (campaignId) envelope.campaignId = campaignId;   // omitted entirely for local-only characters
  return sign ? signPayload(envelope) : envelope;
}

// Parse + validate a would-be character file/envelope. Returns the parsed object on success (schema
// matches, LOG is an array) or null otherwise. Tool-agnostic recognition only — applying it to a tool's
// runtime stays tool-local, same ownership split as the handoff functions above.
export function readCharacterEnvelope(json) {
  let d;
  try { d = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { return null; }
  if (!d || d.schema !== CHAR_SCHEMA || !Array.isArray(d.LOG)) return null;
  return d;
}

// Sanity check for a file the player picked to import (fix/storage-import-sw-reliability). Looser than
// readCharacterEnvelope(): the Live Sheet also accepts older untagged files, so the schema tag is only
// checked when present. It refuses what cannot be a character at all: not an object, a LOG that is not
// an array, an event that is not an object with a string `type`, a schema tag from a different format, or
// a SEQ/id of the wrong kind. Returns { ok:true } or { ok:false, reason } (plain English, shown to the player).
export function validateImportedCharacter(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, reason: 'the file is not a PACT character (it is not a JSON object).' };
  if (d.schema !== undefined && !(typeof d.schema === 'string' && d.schema.indexOf('pact-character/') === 0))
    return { ok: false, reason: 'the file says it is a different kind of data (' + String(d.schema).slice(0, 40) + ').' };
  if (!Array.isArray(d.LOG)) return { ok: false, reason: 'the file has no character history (LOG) to load.' };
  for (let i = 0; i < d.LOG.length; i++) {
    const e = d.LOG[i];
    if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.type !== 'string' || !e.type)
      return { ok: false, reason: 'history entry ' + (i + 1) + ' is not a valid event, so loading it would break the sheet.' };
  }
  if (d.SEQ !== undefined && !(typeof d.SEQ === 'number' && isFinite(d.SEQ))) return { ok: false, reason: 'the file has a bad SEQ number.' };
  if (d.id !== undefined && d.id !== null && typeof d.id !== 'string') return { ok: false, reason: 'the file has a bad character id.' };
  return { ok: true };
}

// Is an imported file older than the copy the cloud (or this device's cache of it) holds for the same
// character id? The field compared is the EVENT COUNT: `LOG.length` of the file against
// `stats.LOG.length` of the stored record. The log only ever grows (undo adds a reversing event; it never
// removes one), so a shorter log for the same id is an older save. Files carry no timestamp, so count is
// the revision. Returns a warning sentence, or null when the file is as long or longer.
export function importOlderThanCloudWarning(fileLog, cloudLog) {
  if (!Array.isArray(fileLog) || !Array.isArray(cloudLog)) return null;
  if (cloudLog.length <= fileLog.length) return null;
  return 'This file looks OLDER than the saved copy of the same character: the file has ' + fileLog.length +
         ' history events, the saved copy has ' + cloudLog.length + '. Importing it will replace the newer history' +
         ' and your next save will write the older one over the cloud copy.';
}

// Tamper-evidence verdict for a would-be character file (D-GH48) — the read-side mirror of
// buildCharacterEnvelope's signing. Every tool's file-read path routes through this ONE function instead
// of poking at verifyPayload().status itself, so the "is this file tampered?" predicate is defined once
// and a new reader is covered by calling it. Never throws. Returns:
//   { status, tampered, envelope }
// where status is verifyPayload()'s ('unsigned'|'ok'|'tampered'|'unknown-alg', or 'unparseable' for bad
// JSON), `tampered` is the single boolean tools branch on, and `envelope` is the parsed object (or null).
// Deliberately NON-blocking and schema-agnostic: it reports, it does not reject — an unsigned or
// legacy-shaped file still returns its verdict and is loaded by the caller. (The cloud/sync load path is
// out of scope: those rows are server-authoritative under Supabase RLS, a different trust boundary.)
export function verifyCharacterEnvelope(json) {
  let d;
  try { d = typeof json === 'string' ? JSON.parse(json) : json; }
  catch (e) { return { status: 'unparseable', tampered: false, envelope: null }; }
  const v = verifyPayload(d);
  return { status: v.status, tampered: v.status === 'tampered', envelope: d };
}

// ---- tool-to-tool handoff (the "Open in the other tool" switch) ----
// A handoff is a one-shot, same-origin baton: the source tool writes a character payload
// under a unique key and navigates to the other tool with ?handoff=<id>; the destination
// reads that ONE key, applies it, and deletes it. Per-transfer keys (not one fixed key)
// avoid a two-tab race where simultaneous switches would clobber a shared key.

const HANDOFF_PREFIX = 'pact:handoff:';
const HANDOFF_SCHEMA = 'pact-handoff/1';
const HANDOFF_TTL_MS = 2 * 60 * 1000;   // 2 minutes — long enough for a slow mobile navigation,
                                        // short enough to keep the stale/orphan surface small.

function _handoffId() {
  try { if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
  // Fallback for any context without crypto.randomUUID — uniqueness, not cryptographic strength, is all we need.
  return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// Write a character payload for handoff; returns the id to put in the destination URL (?handoff=<id>).
// `data` carries the character: { source, LOG, SEQ, rules, id }. The caller saves its own local state
// first (order is immaterial — both already reflect current state); this only stages the baton.
export function writeHandoff(data) {
  const id = _handoffId();
  const payload = {
    schema: HANDOFF_SCHEMA,
    source: data.source || null,
    created: Date.now(),
    LOG: data.LOG,
    SEQ: data.SEQ,
    rules: data.rules,
    id: data.id,
    campaignId: data.campaignId || null,   // binding only, never the DM AP value — see buildCharacterEnvelope
  };
  try { localStorage.setItem(HANDOFF_PREFIX + id, JSON.stringify(payload)); } catch (e) {
    console.error('PACT character-store: handoff write failed', e);
    return null;
  }
  return id;
}

// Read + validate + consume the one handoff named by the URL's ?handoff=<id>.
// Returns the payload { LOG, SEQ, rules, id, source, created } on success, or null on any failure
// (missing key, bad JSON, wrong schema, non-array LOG, expired). The key is ALWAYS deleted (consume-once),
// so a reload never re-triggers the same handoff.
export function takeHandoff(id) {
  if (!id) return null;
  const key = HANDOFF_PREFIX + id;
  let raw = null;
  try { raw = localStorage.getItem(key); } catch (e) { return null; }
  try { localStorage.removeItem(key); } catch (e) {}   // consume-once, even if it turns out invalid
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || p.schema !== HANDOFF_SCHEMA) return null;
    if (!Array.isArray(p.LOG)) return null;
    if (typeof p.created !== 'number' || (Date.now() - p.created) > HANDOFF_TTL_MS) return null;
    return p;
  } catch (e) {
    return null;
  }
}

// Delete every handoff key past its TTL (plus any unparseable one). A per-transfer-key design means an
// interrupted navigation (popup blocker, offline fallback, killed tab) leaves an orphan that nothing
// consumes — so each tool sweeps on boot to keep them from accumulating. Cheap: one pass over the keys.
export function sweepExpiredHandoffs() {
  let keys;
  try { keys = Object.keys(localStorage); } catch (e) { return; }
  const now = Date.now();
  for (const k of keys) {
    if (k.indexOf(HANDOFF_PREFIX) !== 0) continue;
    let stale = true;   // default: an unreadable/unparseable handoff key is treated as junk and removed
    try {
      const p = JSON.parse(localStorage.getItem(k));
      stale = !p || typeof p.created !== 'number' || (now - p.created) > HANDOFF_TTL_MS;
    } catch (e) { stale = true; }
    if (stale) { try { localStorage.removeItem(k); } catch (e) {} }
  }
}

// ---- recent characters + autosave history (feat/continue-recent-chars) ----
// Each tool's own single-slot autosave still restores the CURRENT character on boot; this ADDITIONAL,
// shared store powers the landing page's "Continue where you left off" section. It keeps two lightweight
// lists inside ONE key:
//   • chars — the last MAX_RECENT_CHARS *distinct* characters (latest state of each), keyed by id (falling
//             back to name), so you can resume whichever character you last touched — in whichever tool you
//             last used for it (the latest snapshot carries the tool).
//   • saves — a rolling ring of the last MAX_RECENT_SAVES autosave *snapshots* (a recovery timeline that
//             can hold several points of the same character).
// Purely additive: it never touches a tool's own restore slot, and every write is wrapped so a failure
// here can never break a real autosave.
//
// CAPTURE POLICY (recordAutosave) deliberately uses BOTH time AND difference, so a burst of keystrokes
// doesn't fill the ring with near-identical entries: a snapshot identical to the newest is skipped; rapid
// edits to the SAME character within RECENT_COALESCE_MS coalesce into the newest ring slot (kept current,
// no slot spent); a new ring slot is cut only when enough time has passed, the character/tool changed, or
// the change is large (>= RECENT_BIG_DELTA log events).

const RECENT_KEY         = 'pactRecentV1';
const MAX_RECENT_CHARS   = 3;
const MAX_RECENT_SAVES   = 10;
const RECENT_COALESCE_MS = 2 * 60 * 1000;   // rapid same-character edits inside this window share one ring slot
const RECENT_BIG_DELTA   = 5;               // a jump of >= this many LOG events earns its own ring slot regardless

function _recentRead() {
  let s;
  try { s = JSON.parse(localStorage.getItem(RECENT_KEY)); } catch (e) { s = null; }
  if (!s || typeof s !== 'object') s = {};
  return { chars: Array.isArray(s.chars) ? s.chars : [], saves: Array.isArray(s.saves) ? s.saves : [] };
}
// Total size cap for the recent store, in characters of its JSON text. A 280-event character
// (a 65 KB log) used to make an 844 KB store, because every ring slot and every "chars" entry held a
// full copy of the log (about 15 copies in all). Local storage is shared with the real autosave slot
// and the sync cache, so this store must never be the reason they run out of room.
export const RECENT_MAX_BYTES = 400000;

/** Trim `store` in place until its JSON is at most `cap` characters. Oldest first, and the current
 *  character (chars[0], the newest snapshot) is never dropped by the size rule alone:
 *    1. oldest ring slots, down to one;  2. older "chars" entries (index 1 up), oldest first;
 *    3. the ring's last slot (chars[0] still holds the same current state).
 *  Returns the store. Sizes are measured once per snapshot, so this is linear, not a re-stringify loop. */
export function trimRecentToBytes(store, cap = RECENT_MAX_BYTES) {
  const len = x => { try { return JSON.stringify(x).length; } catch (e) { return 0; } };
  const sizes = new Map();
  const sz = x => { if (!sizes.has(x)) sizes.set(x, len(x)); return sizes.get(x); };
  const total = () => 40 + store.saves.reduce((n, x) => n + sz(x) + 1, 0) + store.chars.reduce((n, x) => n + sz(x) + 1, 0);
  while (total() > cap && store.saves.length > 1) store.saves.pop();
  while (total() > cap && store.chars.length > 1) store.chars.pop();
  while (total() > cap && store.saves.length > 0) store.saves.pop();
  return store;
}

function _recentWrite(store) {
  trimRecentToBytes(store);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(store)); }
  catch (e) {
    // Quota: shed to half the cap, then to the current character alone, and give up silently — the
    // recent store must never be the thing that makes a real autosave fail.
    try {
      trimRecentToBytes(store, Math.floor(RECENT_MAX_BYTES / 2));
      localStorage.setItem(RECENT_KEY, JSON.stringify(store));
    } catch (e2) {
      try {
        store.saves = []; store.chars = store.chars.slice(0, 1);
        localStorage.setItem(RECENT_KEY, JSON.stringify(store));
      } catch (e3) {}
    }
  }
}
function _charKeyOf(s) { return s.id || ('name:' + (s.name || '')); }

// Record one autosave snapshot into the shared recent store. Best-effort; never throws.
// `entry`: { tool:'chargen'|'livesheet', id, name, rules, LOG, SEQ }.
//
// DEBOUNCED (fix/storage-import-sw-reliability). The write below parses and rewrites the whole recent store
// (about 12 ms per call in Node for the old 844 KB store; more on a phone), and the tools call this on EVERY
// edit. So a call now only remembers the newest entry and arms a TRAILING timer: the write happens
// RECENT_DEBOUNCE_MS after the last edit, and never more than RECENT_MAX_WAIT_MS after the first unsaved
// one, so a long burst of typing still checkpoints. The pending entry is flushed at once when the page is
// hidden or closing (pagehide / visibilitychange to hidden) and by flushRecentAutosave(), so no edit that
// reached this function can be lost to the delay. (The tools' OWN autosave slot is separate and still
// synchronous; this store only feeds the landing page's "Continue" list.)
export const RECENT_DEBOUNCE_MS = 2000;
export const RECENT_MAX_WAIT_MS = 10000;
let _pendingEntry = null, _pendingSince = 0, _pendingTimer = null, _flushHooked = false;

export function recordAutosave(entry) {
  try {
    if (!entry || !Array.isArray(entry.LOG)) return;
    _hookFlushOnHide();
    // A different character or tool than the one waiting: write the waiting one first, so a switch never
    // swallows it (the coalescing below only ever merges SAME-character edits).
    if (_pendingEntry && (_pendingEntry.id !== entry.id || _pendingEntry.tool !== entry.tool)) flushRecentAutosave();
    const now = Date.now();
    if (!_pendingEntry) _pendingSince = now;
    _pendingEntry = entry;
    if (_pendingTimer) clearTimeout(_pendingTimer);
    const wait = Math.max(0, Math.min(RECENT_DEBOUNCE_MS, _pendingSince + RECENT_MAX_WAIT_MS - now));
    _pendingTimer = setTimeout(flushRecentAutosave, wait);
  } catch (e) { /* best-effort */ }
}

/** Write any waiting snapshot now. Safe to call at any time; no-op when nothing is waiting. */
export function flushRecentAutosave() {
  if (_pendingTimer) { clearTimeout(_pendingTimer); _pendingTimer = null; }
  const e = _pendingEntry; _pendingEntry = null;
  if (e) _recordAutosaveNow(e);
}

function _hookFlushOnHide() {
  if (_flushHooked) return;
  _flushHooked = true;
  try {
    if (typeof addEventListener === 'function') addEventListener('pagehide', flushRecentAutosave);
    if (typeof document !== 'undefined' && document.addEventListener)
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushRecentAutosave(); });
  } catch (e) {}
}

function _recordAutosaveNow(entry) {
  try {
    if (!entry || !Array.isArray(entry.LOG)) return;
    const LOG = entry.LOG;
    const last = LOG.length ? LOG[LOG.length - 1] : null;
    const snap = {
      tool: entry.tool || null,
      id: entry.id || null,
      name: entry.name || '',
      rules: entry.rules || null,
      ts: (last && typeof last.ts === 'number') ? last.ts : Date.now(),
      logLen: LOG.length,
      LOG: LOG,
      SEQ: entry.SEQ,
    };
    if (!snap.logLen && !snap.name) return;   // nothing worth continuing

    const store = _recentRead();
    const prev = store.saves[0] || null;
    const identical = !!prev && prev.logLen === snap.logLen && prev.ts === snap.ts
                      && prev.name === snap.name && prev.id === snap.id && prev.tool === snap.tool;
    if (identical) return;   // newest ring slot already holds this exact state → nothing to do

    // --- saves ring (recovery timeline): time + difference decide coalesce vs. new slot ---
    const sameContext  = !!prev && _charKeyOf(prev) === _charKeyOf(snap) && prev.tool === snap.tool;   // key on _charKeyOf (id, else name) so two id-less characters don't collide
    const withinWindow = !!prev && (snap.ts - prev.ts) >= 0 && (snap.ts - prev.ts) < RECENT_COALESCE_MS;
    const bigChange    = !prev || Math.abs(snap.logLen - prev.logLen) >= RECENT_BIG_DELTA;
    if (sameContext && withinWindow && !bigChange) {
      store.saves[0] = snap;                                   // coalesce rapid same-character edits
    } else {
      store.saves.unshift(snap);                               // cut a new checkpoint
      store.saves = store.saves.slice(0, MAX_RECENT_SAVES);
    }

    // --- chars list (last distinct characters, always the current state) ---
    const ck = _charKeyOf(snap);
    store.chars = store.chars.filter(c => _charKeyOf(c) !== ck);
    store.chars.unshift(snap);
    store.chars = store.chars.slice(0, MAX_RECENT_CHARS);

    _recentWrite(store);
  } catch (e) { /* recent store is best-effort; never disturb the caller's autosave */ }
}

// Read the recent store for the landing page. Returns { chars, saves } — each a list of validated,
// resumable snapshots ({ tool, id, name, rules, ts, logLen, LOG, SEQ }), newest-first. Never throws.
export function readRecent() {
  try {
    flushRecentAutosave();   // same-page callers see their own latest edit
    const store = _recentRead();
    const clean = a => a.filter(s => s && Array.isArray(s.LOG) && (s.LOG.length || s.name))
                        .map(s => ({ tool: s.tool || null, id: s.id || null, name: s.name || '',
                                     rules: s.rules || null, ts: typeof s.ts === 'number' ? s.ts : 0,
                                     logLen: s.logLen || (Array.isArray(s.LOG) ? s.LOG.length : 0),
                                     LOG: s.LOG, SEQ: s.SEQ }));
    return { chars: clean(store.chars), saves: clean(store.saves) };
  } catch (e) { return { chars: [], saves: [] }; }
}
