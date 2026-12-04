/**
 * PACT RPG Rules Engine  (extracted & centralised from the v0.104 web tools)
 * ---------------------------------------------------------------------------
 * Single source of truth for CharGen, the Live Character Sheet, and the
 * regression test pack. Browser-compatible ES module — no Node APIs, no
 * require(), no npm. Import directly via <script type="module">.
 *
 * ── API contract (all named exports; the three tools depend on these shapes) ──────────────────
 * Data:
 *   BUILD  : string   — cosmetic web-tool build number; the tools MIRROR it (see docs/VERSION-SYNC.md).
 *   DATA   : object   — the full rules dataset (ladders, prices, gates, display maps, DATA.apByLevel).
 *                       `DATA.version` is the rules version — bump ONLY on a mechanics/compute() change.
 * Pricing / derivation:
 *   compute(b, opts?) — price a build & derive the sheet. opts:{dmAp?, ignorePlayerAp?, drawbackCap?,
 *                       drawbackCountAdvice?, houseRulesCtx?}. Returns
 *                       {total, spendable, remaining, budget(=spendable), playerAp, dmAp, drawbackAp, dmDiscountAp, warnings,
 *                        lines, itemize, hp, baseHP, prof, tier, mods, effScore, size, …}. Pure over
 *                       (b, opts). Reads b._lostPurchases (stamped by _replay/foldBuild — see below) to
 *                       itemize a "Lost purchases" ledger line for bought-off drawbacks/DM-removed
 *                       boons (feat/ledger-show-lost-purchases); absent on a hand-built b, same as
 *                       b._raceTraitLocked/b._vigorRankTier. NEVER store its output — derive at runtime.
 *                       Also reads b._imposedDrawbackIdx (stamped by _replay: positions in b.drawbacks of
 *                       DM-imposed drawbacks — dmEdit AND cost >= 0, i.e. the player was paid nothing). Those
 *                       slots (1) are exempt from drawbackMaxStats, and (2) GRANT NO AP: they add 0 to
 *                       drawbackAp / spendable, are itemised at 0 as "<name> (DM imposed)", and count toward
 *                       neither the "Drawbacks grant N AP" nor the "N drawbacks chosen" warning. Their penalty
 *                       is unchanged. A hand-built b without the marker gets neither: every drawback in it is
 *                       treated as player-chosen and paid, as it always was. (Every tool's compute() input comes
 *                       from foldBuild(LOG), so a character opened in any tool carries the marker.)
 *                       Wounds (DATA.wounds, feat/permanent-wounds): a wound-only drawback (dmOnly) held in a
 *                       slot that is NOT DM-imposed raises a hard ⛔, and two drawbacks sharing a body `slot`
 *                       raise a soft "both injure the same place" warning (only when one of them is DM-imposed). Neither changes any AP figure.
 *                       Campaign house rules (D-GH-2026-10-13-campaign-house-rules): the house rules compute() prices
 *                       with are resolveHouseRules(b, opts.houseRulesCtx ?? b._hrCtx) — DM override > campaign >
 *                       the character's own patch (own only when solo). In a campaign, an OWNED non-core item under
 *                       a Tasha-off call is explained without a ⛔ (a new one is still refused by purchaseLegality).
 *                       Reads b._dmAdjustments (stamped by _replay) for a display-only "DM adjustments" line.
 *   baseBuild()       — a fresh blank level-1 build object (the fold/replay starting point).
 *   MUT               — { cat: (build, payload) => void }; replay applies MUT[e.cat] per buy event.
 * Event-sourcing (append-only LOG):
 *   activeEvents(events) — {evs, boughtOff, boonRemoved, lost, unlocked, unlockedBy, discounts}: live events + a bought-off-drawback
 *                          map + a DM-removed-boon map (feat/dm-edit-events) + the FIFO-matched lost-purchases
 *                          list ({kind,label,cost}[], feat/ledger-show-lost-purchases) compute() itemizes +
 *                          `unlocked`, a Set of indices of DM-imposed locked drawback purchases a later
 *                          `dmUnlockDrawback` event released, and `unlockedBy`, the same indices mapped to
 *                          that unlock event (feat/dm-unlock-drawback; additive — no build or AP effect, read
 *                          only by the Live Sheet's buy-off gate and the DM Console's Unlock list).
 *   creationLockState(events) — {locked, armed, confirmed, threshold, spentTowardThreshold, …} for one
 *                          log. spentTowardThreshold is the LOCK's accounting, never economy().spent.
 *   creationCeiling(events, opts?) — {enforced, base, drawbackBonus, ceiling, spent, remaining, locked}.
 *   wouldExceedCeiling(events, cost, opts?) — may this purchase be made while still in creation?
 *   economy(events)      — {earned, spent, available, drawbackEarned}: AP tally from a LOG (no fold/compute).
 *                       Also {discounted, apValue(=spent), apPaid(=spent−discounted), discounts[]}: DM discounts
 *                       (feat/dm-ap-discount) — earned AP tied to one purchase; `spent` keeps the full price.
 *   earnedWithDm(eco, opts?) — eco.earned composed with DM AP (opts:{dmAp?, ignorePlayerAp?}), mirroring
 *                       compute()'s own spendable formula — feeds Track-Level in both tools
 *                       (feat/ap-model-reconcile). Pure; does not change economy() itself.
 *                          + (campaign house rules) boonRefunded/refundedBy, drawRemoved, drawRepriced (target index
 *                          -> ΣΔ), dmMatched and dmAdjustments for the DM events below; refundDiscount (refunded boon index -> the
 *                          #649 discount it no longer counts — a refund returns frozen cost minus that discount).
 *   foldBuild(events)    — replay a LOG from baseBuild() → a build (b.budget = awards only,
 *                          i.e. economy().earned − drawbackEarned; compute() derives the drawback grant).
 *   rebuildStateFromEvents(base, events, opts?) — replay onto `base` (or an embedded {LOG}) → {ok, version, …}.
 * Pricing helpers: priceOf(cur, cat, payload) (drawbacks at the EFFECTIVE house-ruled value),
 *   purchaseLegality(cur, cat, payload, opts?), repriceDraft(events, opts?) — opts:{houseRulesCtx?}; a DM-stamped
 *   (dmEdit) buy is never re-costed.
 * Campaign house rules (feat/campaign-house-rules-engine, D-GH-2026-10-13-campaign-house-rules) — all additive:
 *   houseRulesCtx        — {campaignId, rules: campaigns.rules.charHouseRules|null, bans:{boons,draws}} | null (solo).
 *   withHouseRulesCtx(b, ctx)   — stamp it on a folded build (b._hrCtx, derived, never saved); returns b.
 *   resolveHouseRules(b, ctx?)  — {inCampaign, campaignId, dmAllows, boons, draws, disabled, source} effective rules.
 *   effectiveBoonTable(b, ctx?) / effectiveDrawbackTable(b, ctx?) — picker tables with allowed/disabled/reason.
 *   drawbackValue(b, name, ctx?) — a drawback's current effective AP value.
 *   drawbackBuyoffQuote(b, name, srcEvent?, ctx?) — {base, rate, cost}: 3× (or the DM's rate) × effective value (W1).
 *   houseRulesImpact(rows, oldCtx, newCtx) — the DM Console's S2/T2 preview, per roster row.
 *   serverApLedger(events, opts?) — a model of the server AP ledger (plan §6.4 + X1/Z1/M4), for previews and gates.
 *   A `buyoff` may carry `targetSeq` = the seq of the purchase it cancels (the oldest open one of that name, M4); the
 *   server then nets that purchase's grant out of its ledger (a buyoff without it keeps the old approximation).
 *   New event types (all DM-stamped through the server; each counts ONLY when dmEdit === true):
 *     {type:'dmHouseRules', campaignId, overrides:{dmAllows?, boons?, draws?, disabled?, pins?:{draws}}} — snapshot
 *        override layer for that campaign; applies only while the character is in it.
 *     {type:'dmRefundBoon', refVal, targetSeq, cost:-frozen}     — the boon leaves the fold; cost is negative spend.
 *     {type:'dmRemoveDrawback', refVal, targetSeq, grantBack}    — the drawback leaves the fold and stops granting.
 *     {type:'dmRepriceDrawback', refVal, targetSeq, amount, from, to} — the held drawback's ledger grant moves by Δ.
 *     Targets match by seq + name (an ambiguous seq matches nothing), never FIFO-by-name.
 * Campaign rules (VALIDATION only — never read by compute()):
 *   validate(b, rules)   — check a build against a campaign's rules JSON → {ok, violations:[{code,message}]}.
 *   RULE_BAN_FIELDS      — { pickerKind → rules ban-list field }, e.g. arts→bannedArts (shared with the tools).
 * Save-file integrity (tamper-EVIDENT, not secret — D-GH48):
 *   SIG_ALG          : string — the algorithm tag stamped into a signed payload.
 *   signPayload(obj)  — a copy of obj with a tamper-evident `sig` attached.
 *   verifyPayload(obj)— {signed, valid, status}: check a signed payload's integrity.
 *
 * (Historical export note below. This file is ~187 KB / ~2,660 lines as of 2026-09-10 — grep for a
 *  symbol when you need one; re-measure before trusting this figure, it has drifted before. It's still
 *  small enough to read in full when the task genuinely targets the engine. The rules DATA blob that once
 *  lived inline here now lives in js/engine-data.js (~206 KB on ~14 lines) — that's the one not to read
 *  wholesale.)
 *
 * The rules data and the compute() costing logic are lifted verbatim from
 * PACT-CharGen-Webtool-v0.104.html; the event-replay logic mirrors the
 * append-only LOG / foldBuild model in PACT-Live-Char-Sheet-v0.104.html.
 */

// AP-by-level ladder lives in its own editable file (feat/ap-by-level); surfaced on DATA below.
import { AP_BY_LEVEL, DEFAULT_LEVEL } from './ap-by-level.js';
// Per-campaign advancement dials (display/config-only; never read by compute()/_replay()).
import { LEVEL_BUDGET_CURVES, AWARD_PACES, STARTING_TIER_RATIOS } from './advancement.js';
// Gold-and-downtime training bands (Players Guide §16); surfaced on DATA below.
import { ECONOMY_BANDS, DEFAULT_BAND, START_GOLD_AP_CAP, TRADE_RATES } from './economy-bands.js';

export const BUILD = "v1.729";

// Rules dataset lives in its own editable file (REV-14a); imported here and
// re-exported unchanged so every tool/importer sees the same DATA surface.
import { DATA } from './engine-data.js';
export { DATA };

/* Renamed-feature migration (v0.350). A saved character is a LOG of events, so a `feature`
 * event holds whatever key existed the day it was recorded. When a key is split or renamed in
 * DATA.features, compute()'s `if(!f)continue;` silently DROPS the purchase — the character
 * loses the feature and the AP it cost, with no warning anywhere. v0.346 split
 * "Druid: Elemental Fury / Improved circle" and v0.345 renamed "Paladin: Aura expansions"; this
 * map is what keeps those characters whole. Applied at both funnels — MUT.feature (so replay
 * normalises the build) and compute()'s lookup (so a build handed in directly still prices).
 * Add an entry here whenever a DATA.features key is renamed or removed; never rename one silently. */
/* The value b.wornArmour holds while Mage Armor is up (feat/livesheet-armour-ac). Not an armour — the character is unarmoured —
 * so it is never a key of DATA.armours: armourEligible() and the campaign armour ban list both ignore it. Picked from the same
 * "worn armour" list in every tool, because the spell is a choice the player makes (it can be cast by an ally, and lasts 8 hours). */
export const MAGE_ARMOR = 'Mage Armor';
export const FEAT_ALIAS = lab => (DATA.featureAliases && DATA.featureAliases[lab]) || lab;

/* One ability, two purchase doors (feat/subclass-double-purchase-guard, owner decision P3, 2026-10-05).
 * All 192 subclass abilities are sold twice: as `DATA.subAbilMap["Class|Sub|Name"]` (b.subAbilities) and as a
 * mirrored `DATA.features["Class: Name"]` (b.features). The two loops in compute() used to dedupe only within
 * their own collection, so one ability bought through both was charged twice with no warning (Anders Pipeleaf,
 * 8 AP + 7 AP, found 2026-10-05). abilityIdent() is the ONE shared identity — the mirrored feature label.
 * It is deliberately a function of the two keys' own shapes, not a second table that has to be kept in sync. */
/** The shared identity of a subAbilMap entry: its mirrored feature label. The ONE place this string is built. */
const _subIdent = a => a.cls + ': ' + a.name;
let _mirrorIdents = null, _mirrorSrc = null, _mirrorN = -1;
const _isMirrored = id => {
  const m = DATA.subAbilMap || {}, n = Object.keys(m).length;
  // rebuilt whenever DATA.subAbilMap is swapped or gains/loses an entry, so a patched DATA can never leave this answering from an old map
  if (!_mirrorIdents || _mirrorSrc !== m || _mirrorN !== n) { _mirrorIdents = new Set(Object.values(m).map(_subIdent)); _mirrorSrc = m; _mirrorN = n; }
  return _mirrorIdents.has(id);
};
/** "Class|Sub|Name" (a subAbilMap key) or "Class: Name" (a feature label) -> the shared "Class: Name" identity. */
export function abilityIdent(key) {
  if (typeof key !== 'string') return key;
  if (key.indexOf('|') >= 0) { const a = (DATA.subAbilMap || {})[key]; return a ? _subIdent(a) : key; }
  return FEAT_ALIAS(key);
}
/** Does the build hold this ability through EITHER door? Accepts either key shape. */
export function ownsAbility(b, key) {
  const id = abilityIdent(key);
  return (b.features || []).some(l => FEAT_ALIAS(l) === id) || (b.subAbilities || []).some(k => abilityIdent(k) === id);
}
/* Purchase order across the two collections. b.features and b.subAbilities are separate arrays, so which door an
 * ability was bought through FIRST is lost by the time compute() sees the build. MUT notes it (first door wins) on
 * `b._abilDoor` — an underscore key, like `_raceTraitLocked`: derived ordering state, never saved, never compared.
 * Called AFTER the purchase has been pushed onto its own collection. Three rules keep the stamp honest:
 *   - first door wins: an existing stamp is kept;
 *   - a stamp whose door no longer holds the ability (the copy was removed in place) is stale and is dropped;
 *   - if the OTHER door already holds the ability but carries no stamp (it came in through a base snapshot or a legacy `patch`
 *     bundle, not a buy event), that older copy is the first one, so the stamp is the other door, not this one. */
const _holdsDoor = (b, id, door) => door === 'f'
  ? (b.features || []).some(l => FEAT_ALIAS(l) === id)
  : (b.subAbilities || []).some(k => abilityIdent(k) === id);
const _noteDoor = (b, id, door) => {
  if (!_isMirrored(id)) return;
  const d = b._abilDoor || (b._abilDoor = {});
  if (d[id] && !_holdsDoor(b, id, d[id])) delete d[id];
  if (!d[id]) { const other = door === 'f' ? 's' : 'f'; d[id] = _holdsDoor(b, id, other) ? other : door; }
};

/**
 * packTraitsFor(species, species2) — the racial traits a character owns FOR FREE by virtue of their
 * heritage pack(s), in DATA.racialList order.
 *
 * A heritage pack is charged as ONE line ("Heritage pack", DATA.pack[species]) and its member traits
 * are then owned implicitly: compute()'s `_ownsR` already treats them as held whether or not they
 * appear in b.racialTraits, which is what makes prerequisite checks work. But that ownership was
 * DERIVED AND NEVER EXPORTED, so no UI could render it — CharGen left the checkboxes unticked while
 * their price label said "in pack", the Live Sheet's character sheet omitted the traits entirely, and
 * its buy panel offered them for sale to a player who already had them.
 *
 * WHY THE TOOLS MUST NOT WRITE THESE INTO b.racialTraits. It looks like the simpler fix and it is a
 * trap. In-pack traits price at 0 only while the pack is yours (`isO && r.pack -> 0`); stored and then
 * followed by a species change they re-price at the CROSS rate. Measured: `Dwarf: Dwarven Resilience`
 * stored on a Dwarf is a 0 AP "Species traits" line, and on an Elf it silently becomes 3 AP. Pack
 * membership is derived from species and must stay derived — the same "never store derived values"
 * rule the persistence model already states.
 *
 * Pure DATA lookup, so callers can use it BEFORE compute() (CharGen needs it inside readBuild()).
 * compute() also returns the same list as `packTraits` for callers that already have a result.
 */
// speedTraitAddsNothing(b, lab) — a speed trait (DATA.racial[lab].spdSet, e.g. "Goliath: Long Stride (Speed 35)" or
// "Elf: Wood Elf speed") sets walking speed to a FLOOR, so it only helps a character that moves slower. A Goliath (35 by species)
// or a Wood elf (35 by lineage) used to be able to pay for one and gain nothing (2026-10-20 grants audit, owner decision BJ:
// the traits stay for other species to buy at creation). Returns the speed the character already has without this trait when the
// trait would add nothing, else 0. For an owned trait only the traits listed BEFORE it count, so of two equal traits only the
// later one is flagged. compute() warns on an owned one (the purchase check then refuses a new one); CharGen greys the box.
export function speedTraitAddsNothing(b, lab) {
  const r = DATA.racial[lab]; if (!r || !r.spdSet) return 0;
  b = b || {};
  let sp = Math.max(DATA.speed[b.species] || 30, (DATA.lineageSpeed && DATA.lineageSpeed[b.lineage]) || 0);
  const rts = b.racialTraits || [], i = rts.indexOf(lab);
  (i >= 0 ? rts.slice(0, i) : rts).forEach(t => { const o = DATA.racial[t]; if (o && o.spdSet && o.spdSet > sp) sp = o.spdSet; });
  return r.spdSet <= sp ? sp : 0;
}

export function packTraitsFor(species, species2) {
  const own = [species, species2].filter(s => s && s !== '(none)');
  if (!own.length) return [];
  return (DATA.racialList || []).filter(lab => {
    const r = DATA.racial[lab];
    return !!(r && r.pack && own.indexOf(r.race) >= 0);
  });
}


/* AP-by-level ladder — externalized to js/ap-by-level.js (feat/ap-by-level) and
 * surfaced on DATA so all three tools read it through the engine bridge. apByLevel/
 * defaultAp are the current names; levelAP/level1AP are back-compat aliases for the
 * same data (compute()'s racial-trait lock reads DATA.level1AP; tool display reads
 * DATA.levelAP). Editing js/ap-by-level.js propagates to every tool with no other change.
 * The ladder is the STANDARD level-BUDGET curve (cumulative AP a complete level-N build
 * has spent): 0:55, 1:79 … 20:535, derived from LEVEL_BUDGET_CURVES.standard so the fixed
 * default and the campaign preset can't drift. It is NOT an AP-earned-per-level schedule —
 * PACT awards AP per session (AWARD_PACES), not per level. */
DATA.apByLevel = AP_BY_LEVEL;
DATA.defaultAp = AP_BY_LEVEL[DEFAULT_LEVEL];
DATA.levelAP   = AP_BY_LEVEL;                 // back-compat alias (tool display / apLevel())
DATA.level1AP  = AP_BY_LEVEL[DEFAULT_LEVEL];  // back-compat alias (compute racial-trait lock)
// Per-campaign advancement dials. AWARD_PACES/STARTING_TIER_RATIOS and the `generous` curve
// are display/config-only, never read by compute() or _replay(). LEVEL_BUDGET_CURVES.standard
// is the exception — it feeds AP_BY_LEVEL above, so editing THAT entry does bump DATA.version.
DATA.levelBudgetCurves  = LEVEL_BUDGET_CURVES;
DATA.awardPaces         = AWARD_PACES;
DATA.startingTierRatios = STARTING_TIER_RATIOS;
/* Gold-and-downtime bands — externalized to js/economy-bands.js and surfaced here so all
 * three tools read them through the same engine bridge as everything else. Display/config
 * only: compute() never reads them, so editing a band is not a DATA.version bump (see that
 * file's header, and AGENTS.md "Versioning"). `off` is one of the three settings, not the
 * absence of a setting — Players Guide §16, "The gold-and-time rule is entirely optional,
 * and it has three settings, not two." */
DATA.economyBands     = ECONOMY_BANDS;
DATA.defaultEconomy   = DEFAULT_BAND;
DATA.startGoldApCap   = START_GOLD_AP_CAP;
DATA.economyTradeRates = TRADE_RATES;

/* ---- shared helpers ------------------------------------------------------ */
const _mod = s => Math.floor((s - 10) / 2);
/* Deep clone. Deliberately a JSON round-trip, NOT structuredClone — measured, not assumed.
 * structuredClone is a host-boundary call whose fixed setup cost dominates for small payloads, and
 * every value this engine clones is small: a weaponProf map (MUT.wprof) and one snapshot field at a
 * time (seedBuild, called once per key). Benchmarked on Node 22 across the real shapes — tiny object,
 * stats block, string, number, small array, nested traditions entry — JSON won every case by
 * 1.9–3.1×, and swapping it in cost ~20% on rebuildStateFromEvents() over the real fixtures.
 * structuredClone only pays off on large/deeply-nested graphs, which this is not. It also THROWS on
 * non-cloneable input (functions/DOM nodes/Symbols) where JSON.stringify silently drops it, so a swap
 * would additionally turn a silent no-op into an exception. Don't "modernize" this without a
 * benchmark that contradicts the above. */
const clone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));

/* ==========================================================================
 * compute(build)
 * Prices a build object and returns a stable result:
 *   { total, remaining, budget, warnings, lines, itemize, hp, ac, prof,
 *     tier, mods, effScore, init, speed, castMod, castAb, saveDC, spellAtk,
 *     discInfo, tradInfo, size, status, ... }
 * `total` is the total AP cost (read by the parity runner as totalCost).
 * ========================================================================== */
// What the Nth Grit purchase costs, before the past-CON surcharge.
//
// RULES CORRECTION (owner, 2026-08-05). This ladder is indexed by WHICH PURCHASE it is — your first Grit
// costs 2, your second 4, your third 6 — and does not depend on character level at all. It was previously
// indexed by the character's TIER, so every Grit cost the same and that cost rose as you levelled: three
// Grit cost 6 AP at level 1 but 27 at level 5 and 36 at level 9. The owner confirmed that is wrong, and
// that the Players Guide's "Situational by tier" wording (which the old code implemented faithfully) is
// the thing that needs rewording, not the intent. Grit is now level-independent: three Grit cost 12,
// whenever you buy them.
//
// This is deliberately NOT how Vigor works. Vigor really is tier-locked — "each rank costs the Passive
// band of your current Hit-Dice tier" — so with Vigor, buying early is cheaper and waiting costs more.
// The two are priced differently on purpose; do not "tidy" them into a shared helper.
//
// Past the seven-entry table the steps run 2, 4, 6, 8, 10… (each 2 more than the last), so the 8th costs
// 20, the 9th 24, then 30, 38, 48. The sum of the first m such steps is m*(m+1), which is where that
// closed form comes from. The table needs extending because both tools let a player buy well past 7
// (CharGen's dropdown goes to 12, and the Live Sheet's buy panel has no ceiling at all).
// Character tier from Hit Dice, via DATA.tierHD's gates (T4 needs 5 HD, T5 needs 9, …). compute()
// derives the same figure inline; this exists so _replay() can stamp a purchase with the tier in force
// when it happened, without compute()'s whole build in hand.
function _tierForHD(hd){
  const g = DATA.tierHD || {};
  let t = 1;
  for (let k = 1; k <= 7; k++) if ((Number(hd) || 1) >= (g[k] || 1)) t = k;
  return t;
}
// Give every owned Vigor rank that has no _vigorRankTier stamp the tier in force NOW. Existing stamps
// are kept. See the creation-lock freeze in _replay() for why and when this runs.
function _fillVigorStamps(b){
  const n = Math.max(0, Math.floor(Number(b.hardy)) || 0), t = _tierForHD(b.hd || 1);
  const s = Array.isArray(b._vigorRankTier) ? b._vigorRankTier.slice(0, n) : [];
  for (let i = 0; i < n; i++) if (s[i] == null) s[i] = t;
  b._vigorRankTier = s;
}

// Hit-Dice requirement for one purchasable item (a DATA.features entry, a DATA.subAbilMap entry —
// anything carrying a `tier`). THE single definition of this rule: compute() gates on it, and all three
// tool with a class-ability picker imports it (CharGen and the Live Sheet) rather than re-deriving
// `b.hd >= DATA.tierHD[tier]` locally. DM Console has no such picker and does not import it. Live Sheet carried FIVE
// such copies across its four pickers and CharGen none, which is exactly how a rule the Players Guide states as absolute
// ("You can never buy an ability before you own the Hit Dice ... it requires") ended up unenforced in the
// one place that is meant to be authoritative. Do not re-inline it; import it.
//
// `hd` and `lvl` on an item are additional FLOORS, never overrides: max() means an item may raise its own
// requirement above its tier's but can never drop below it. `lvl` is the pre-existing Warlock-invocation
// level gate; it is folded in here so callers get one number instead of combining two rules themselves.
export function requiredHD(item){
  if(!item) return 1;
  // TIER SETS PRICE, NOT AVAILABILITY (owner ruling, 2026-08-27). An ability's own `lvl`/`hd` is the
  // authoritative requirement and OVERRIDES its tier — including downward, so an expensive-but-early
  // ability is expressible. Tier is only the fallback for entries that do not yet state a level.
  //
  // That fallback is INTERIM, not the intent. The Guide names a real level for roughly 11 of the 720
  // purchasable abilities; the other ~550 class features and subclass abilities have no stated level in
  // this repo or the Guide, so they still resolve to their tier band's floor. Authoring the rest needs a
  // source, not a guess — see the task board. Anything carrying an explicit value is already exact.
  const explicit = Math.max(Number(item.hd) || 0, Number(item.lvl) || 0);
  if (explicit > 0) return explicit;
  return Number((DATA.tierHD || {})[item.tier || 1]) || 1;
}


// Lineage spell-likes (Players Guide §10) — DATA.lineageSpells[lineage] entries are [name, AP, spell level, Hit Dice].
// The Hit Dice requirement is the PHB 2024's character level for the lineage: cantrip at 1, the 1st-level spell at 3,
// the 2nd-level spell at 5 (fix/lineage-spell-gates, v0.373). It used to be derived from the third element through
// DATA.hdGate, which is why Darkness was stored as a "3rd-level" spell just to reach 5 HD — and was shown as "L3".
// Same rule as requiredHD() above: the requirement is stated, never re-derived in a tool. Both tools import these.
export function lineageSpellHD(sp){
  if(!sp) return 1;
  if(sp[3] != null) return Number(sp[3]) || 1;
  return sp[2] > 0 ? ((DATA.hdGate || [])[sp[2] - 1] || 1) : 1;   // pre-v0.373 three-element shape
}
const _ORD = ['cantrip', '1st-level', '2nd-level', '3rd-level', '4th-level', '5th-level', '6th-level', '7th-level', '8th-level', '9th-level'];
export function lineageSpellLabel(sp){
  if(!sp) return '';
  const need = lineageSpellHD(sp);
  return (sp[2] === 0 ? 'cantrip · cap-exempt' : (_ORD[sp[2]] || ('level ' + sp[2])) + ' · 1/long rest')
       + (need > 1 ? ' · needs ' + need + ' HD' : '');
}

// ownedChoiceGrants(b) — the choice grants (DATA.spellGrants.choiceGrants) this character actually holds: the class feature
// (e.g. "Bard: Magical Secrets") or the subclass (free pick or any of its abilities), and only from the grant's charLevel
// (PACT: required Hit Dice). Wizard: Spellbook is the tradition's own list, never a separate grant. One row per grant:
// { key, label, from: [class lists], note, charLevel }. Was a byte-identical _ownedGrants() in CharGen and the Live Sheet
// (minus the level gate); moved here for fix/livesheet-pack-spells so the spell lists and the ✎ Name dialog agree.
const _GRANT_LISTS = ["Artificer","Bard","Cleric","Druid","Paladin","Ranger","Sorcerer","Warlock","Wizard"];
export function ownedChoiceGrants(b) {
  b = b || {};
  const cg = (DATA.spellGrants && DATA.spellGrants.choiceGrants) || {}, hd = Number(b.hd) || 1, out = [];
  for (const key of Object.keys(cg)) {
    if (key === "Wizard: Spellbook") continue;
    const g = cg[key], [kcls, ksub] = key.split(": ");
    if (g.bar) continue;   // barred for now (feat/bar-unreviewed-grants): the free off-list picks are switched off; the subclass / feature itself is untouched
    if (g.widen) continue;   // a list-widening (Magical Secrets), not a free pick: widenedLists() reads it, this block stays empty
    let owned = false;
    if ((DATA.features || {})[key]) owned = (b.features || []).indexOf(key) >= 0;
    // A free-subclass pick owns the subclass only once a piece of it is bought (feat/free-subclass-bare-pick), the same rule compute() prices by.
    else if (ksub) owned = (b.subAbilities || []).some(k => k.indexOf(kcls + "|" + ksub + "|") === 0)
      || (((b.freeSub || {})[kcls] === ksub) && (b.subSpellBundles || []).some(k => { const q = String(k).split("|"); return q[0] === kcls && q[1] === ksub; }));
    if (!owned || hd < (Number(g.charLevel) || 1)) continue;
    out.push({ key, label: ksub || key, from: _GRANT_LISTS.filter(c => (g.from || "").indexOf(c) >= 0), note: g.from || "", charLevel: Number(g.charLevel) || 1 });
  }
  return out;
}

// widenedLists(b, cls) — the EXTRA class spell lists a discipline's known/prepared pool may draw from, beyond its own.
// Bard: Magical Secrets (owner decision BO1, feat/magical-secrets-list-widening) widens the Bard discipline's pool to the Bard,
// Cleric, Druid and Wizard lists from 10 HD. It is a list-widening ONLY: no extra spells or slots, no free picks, price unchanged.
// A choiceGrants entry carries `widen: "<discipline>"`; ownedChoiceGrants() skips it so the free-pick block stays off. Returns
// the lists to ADD (never the discipline's own), [] when nothing widens it. Pure and display-side: compute() never calls it.
export function widenedLists(b, cls) {
  b = b || {};
  const cg = (DATA.spellGrants && DATA.spellGrants.choiceGrants) || {}, hd = Number(b.hd) || 1, out = [];
  for (const key of Object.keys(cg)) {
    const g = cg[key];
    if (!g.widen || g.widen !== cls || g.bar) continue;
    if (!(DATA.features || {})[key] || (b.features || []).indexOf(key) < 0 || hd < (Number(g.charLevel) || 1)) continue;
    for (const c of _GRANT_LISTS) if ((g.from || "").indexOf(c) >= 0 && c !== cls && out.indexOf(c) < 0) out.push(c);
  }
  return out;
}

// grantedSpells(b) — every spell or cantrip the character has from somewhere OTHER than a tradition discipline's own
// cantrip/known lists (fix/livesheet-pack-spells, owner report 2026-10-14: a Tiefling's lineage Fire Bolt and its
// Thaumaturgy trait never appeared in the Live Sheet's spell list). Display only — it prices nothing and compute() does not
// call it; the tools render it so none of them re-derives which grant gives what. One row per spell:
//   { name, level (0 = cantrip, null = not in the spell data), kind, source, note, needHD, disc? }
//   kind: 'lineage' (bought lineage spell-like) · 'trait' (a species trait that is a cantrip, e.g. Thaumaturgy) ·
//         'subclass' (always-prepared bundle; disc = the discipline it belongs to) · 'grant' (a choice-grant pick) ·
//         'style' (a fighting style's cantrips) · 'innate' (a bought innate spell-like).
//   needHD > b.hd means the character owns it but cannot use it yet.
// Unnamed picks (a slot the player has not named) are left out; the "Not named yet" notices already list those. Only what the
// build still GRANTS is listed: a stale name left behind by a lineage/species change, a grant the character no longer holds
// (or has not reached the level for) or a style beyond its Fighting Style slots stays out, exactly as compute() ignores it.
const _FS_FEATURES = ['Fighter: Fighting Style', 'Paladin: Fighting Style', 'Ranger: Fighting Style', 'Fighter: Additional Fighting Style'];
export function grantedSpells(b) {
  b = b || {};
  const out = [], hd = Number(b.hd) || 1;
  const lvlOf = nm => { const s = (DATA.spells || []).find(x => x.n === nm); return s ? s.l : null; };
  const nm = v => String(v == null ? '' : v).trim();
  // Lineage spell-likes (b.racialSpells, priced by the lineage table).
  const lin = (DATA.lineageSpells || {})[b.lineage] || [];
  const linRace = Object.keys(DATA.lineageOf || {}).find(r => ((DATA.lineageOf || {})[r] || []).indexOf(b.lineage) >= 0);
  const linSrc = (b.lineage || '') + (linRace ? ' ' + linRace : '') + ' lineage';
  for (const n of (b.racialSpells || [])) {
    const sp = lin.find(x => x[0] === n);
    if (!sp) continue;   // not in the CURRENT lineage (compute() warns "no longer in the rules data" and prices it 0)
    out.push({ name: n, level: sp[2], kind: 'lineage', source: linSrc, note: lineageSpellLabel(sp), needHD: lineageSpellHD(sp) });
  }
  // Species traits that ARE a cantrip (DATA.spellGrants.racialCantrips), whether bought or held through the heritage pack.
  // The index names the trait without its suffix ("Tiefling: Thaumaturgy" for the trait "Tiefling: Thaumaturgy cantrip").
  const owned = (b.racialTraits || []).concat(packTraitsFor(b.species, b.species2));
  const rc = (DATA.spellGrants && DATA.spellGrants.racialCantrips) || {};
  for (const key of Object.keys(rc)) {
    const lab = owned.find(t => t === key || t.indexOf(key + ' ') === 0);
    if (!lab) continue;
    const race = (DATA.racial[lab] || {}).race || key.split(': ')[0];
    if (race !== b.species && race !== b.species2) continue;   // origin-race-only (cross: null): compute() refuses it on another species
    for (const s of (rc[key].spells || []))
      out.push({ name: s.name, level: lvlOf(s.name) ?? 0, kind: 'trait', source: race + ' trait — ' + (lab.split(': ')[1] || lab),
                 note: 'at will', needHD: Number(s.charLevel) || 1 });
  }
  // Subclass always-prepared spell bundles ("Discipline|Subclass|terrain").
  const ss = (DATA.spellGrants && DATA.spellGrants.subclassSpells) || {};
  for (const bk of (b.subSpellBundles || [])) {
    const p = String(bk).split('|'); const g = ss[p[0] + ': ' + p[1] + (p[2] ? ' (' + p[2] + ')' : '')];
    if (!g || !g.spells) continue;
    g.spells.slice().sort((a, c) => (a.spellLevel - c.spellLevel) || (a.name < c.name ? -1 : 1)).forEach(s =>
      out.push({ name: s.name, level: s.spellLevel || 0, kind: 'subclass', source: p[1] + (p[2] ? ' (' + p[2] + ')' : ''),
                 note: 'always prepared', needHD: Number(s.charLevel) || 1, disc: p[0] }));
  }
  // Choice grants the player has named (b.grantNames — e.g. "Rogue: Arcane Trickster" → Wizard spells).
  const gm = b.grantNames || {}, held = new Set(ownedChoiceGrants(b).map(g => g.key));
  for (const gk of Object.keys(gm)) if (held.has(gk)) for (const v of (gm[gk] || [])) {
    const n = nm(v); if (!n) continue;
    out.push({ name: n, level: lvlOf(n), kind: 'grant', source: gk.split(': ')[1] || gk, note: 'free — from a choice grant', needHD: 1 });
  }
  // Fighting styles that grant cantrips (Blessed Warrior, Druidic Warrior).
  // Only the styles named into the character's Fighting Style feature slots (the ✎ Name dialog's own rule), and only a style
  // whose granting feature is owned; at most the style's own cantrip count.
  const fsc = b.fsCantripNames || {};
  const fsSlots = (b.features || []).filter(f => _FS_FEATURES.indexOf(f) >= 0).length;
  for (const st of (b.fightingStyleNames || []).slice(0, fsSlots)) {
    const a = (DATA.arts || {})[st] || {}, gc = a.grantCantrips; if (!gc) continue;
    if (a.reqFeat && (b.features || []).indexOf(a.reqFeat) < 0) continue;
    for (const v of (fsc[st] || []).slice(0, gc.n || 2)) { const n = nm(v); if (n)
      out.push({ name: n, level: 0, kind: 'style', source: st + ' fighting style', note: gc.list + ' list · cast with ' + gc.ab, needHD: 1 }); }
  }
  // Features that grant a cantrip (Druid Magician, Cleric Thaumaturge): the name the player chose is kept in the same map as the
  // fighting-style cantrips (b.fsCantripNames, keyed by the feature's label); at most the feature's own cantrip count.
  for (const lab of new Set((b.features || []).map(FEAT_ALIAS))) {
    const f = (DATA.features || {})[lab], gc = f && f.grantCantrips; if (!gc) continue;
    for (const v of (fsc[lab] || []).slice(0, gc.n || 1)) { const n = nm(v); if (n)
      out.push({ name: n, level: 0, kind: 'feature', source: (lab.split(': ')[1] || lab), note: gc.list + ' list · cast with ' + gc.ab, needHD: 1 }); }
  }
  // Bought innate spell-likes (b.innate counts per level, b.innateNames their names).
  for (let L = 1; L <= 9; L++) {
    const c = (b.innate || [])[L - 1] || 0;
    for (let i = 0; i < c; i++) { const n = nm(((b.innateNames || [])[L - 1] || [])[i]); if (n)
      out.push({ name: n, level: L, kind: 'innate', source: 'Innate spell-like', note: '1 / long rest', needHD: 1 }); }
  }
  return out;
}

// Character size (0 AP). Halfling & Gnome packs are Small. A Halfling is ALWAYS Small (even as a second origin). A Halfling
// or Gnome paired with a non-small second origin race may CHOOSE Small or Medium (default Small); a Tiefling chooses (default
// Medium, v0.194); everyone else is Medium. The stored b.size counts ONLY when `choosable` — otherwise it is ignored, and a tool
// saving a build must store this `size`, not a form control's leftover value (fix/stored-size, D-GH-2026-10-11-stored-size: 23 of
// 37 live characters stored "Small" while being Medium). Moved verbatim out of compute(), which calls it.
// skillMods(b, r?) — every skill's total bonus, owned or not, for display (feat/livesheet-center-panel).
// One row per DATA.skillList entry: { skill, ab, abMod, prof (0 none, 1 proficient, 2 expertise), total }.
// total = the ability modifier + proficiency (doubled for expertise) + bonus. Initiative follows compute()'s own rule:
// unproficient it is plain DEX; proficient it switches to WIS + proficiency — so its row always equals r.init.
// bonus: a flat addition an owned feature gives a skill check (DATA.features[k].checkBonus {skills, ab, min} — Druid Magician and
// Cleric Thaumaturge add their WIS modifier, at least +1, to Arcana + Nature / Arcana + Religion). Whether the skill is proficient
// does not matter; several features add. 0 for nearly every row.
// Pass compute(b)'s result as r to avoid a second compute.
export function skillMods(b, r) {
  r = r || compute(b);
  const mods = r.mods || {}, prof = r.prof || 0, sk = b.skills || [], ex = b.expertise || [];
  const cb = [];
  for (const lab of new Set((b.features || []).map(FEAT_ALIAS))) { const f = (DATA.features || {})[lab]; if (f && f.checkBonus) cb.push(f.checkBonus); }
  return (DATA.skillList || []).map(([skill, ab0]) => {
    const p = sk.includes(skill) ? (ex.includes(skill) ? 2 : 1) : 0;
    const ab = (skill === 'Initiative' && !p) ? 'DEX' : ab0;
    const abMod = mods[ab] || 0;
    let bonus = 0;
    for (const c of cb) if ((c.skills || []).indexOf(skill) >= 0) bonus += Math.max(Number(c.min) || 0, mods[c.ab] || 0);
    return { skill, ab, abMod, prof: p, bonus, total: abMod + p * prof + bonus };
  });
}

// saveMods(b, r?) — the six saving throws for display (feat/livesheet-saves-in-stats-card), in STR..CHA order:
// { ab, abMod, prof (true when proficient), total }. total = the ability modifier + proficiency (if proficient) + compute()'s
// saveAdj (Weak-Willed's −1 to every save). Display only, like skillMods(); pass compute(b)'s result as r.
export function saveMods(b, r) {
  r = r || compute(b);
  const mods = r.mods || {}, prof = r.prof || 0, adj = r.saveAdj || 0, sv = b.saves || [];
  return ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'].map(ab => {
    const p = sv.includes(ab), abMod = mods[ab] || 0;
    return { ab, abMod, prof: p, total: abMod + (p ? prof : 0) + adj };
  });
}

// weaponAttack(b, r, w) — to-hit and damage bonus for a weapon or attack on the player's sheet (feat/livesheet-center-panel;
// the standard weapons are in WEAPONS below, feat/livesheet-weapons). w = { ab: 'STR'|'DEX'|'FIN'|'SPELL'|'none',
// prof: bool, bonus: number (magic +N) }. 'FIN' (finesse) uses the better of STR and DEX. to-hit = ability modifier +
// proficiency (if proficient) + bonus; damage bonus = ability modifier + bonus. 'SPELL' (a spell attack) uses compute()'s
// spellcasting modifier, is always proficient (to-hit = compute()'s spellAtk + bonus) and adds no modifier to damage —
// a character with no spellcasting gets 0 + bonus. Pass compute(b)'s result as r to avoid a second compute.
export function weaponAttack(b, r, w) {
  r = r || compute(b); w = w || {};
  const m = r.mods || {}, bonus = Math.trunc(Number(w.bonus)) || 0;
  if (w.ab === 'SPELL') {
    const abMod = r.hasDC ? (r.castMod || 0) : 0, prof = r.hasDC ? (r.prof || 0) : 0;
    return { ab: r.hasDC && r.castAb ? r.castAb : 'SPELL', abMod, prof, toHit: abMod + prof + bonus, dmgBonus: bonus };
  }
  let ab = w.ab === 'DEX' || w.ab === 'FIN' || w.ab === 'none' ? w.ab : 'STR';
  if (ab === 'FIN') ab = (m.DEX || 0) > (m.STR || 0) ? 'DEX' : 'STR';
  const abMod = ab === 'none' ? 0 : (m[ab] || 0), prof = w.prof ? (r.prof || 0) : 0;
  return { ab, abMod, prof, toHit: abMod + prof + bonus, dmgBonus: abMod + bonus };
}

// WEAPONS — the standard Players Handbook simple + martial weapons (feat/livesheet-weapons), plus the Unarmed Strike.
// DISPLAY / SHEET data only: compute() never reads it (weapons cost no AP — only proficiency does, via b.weaponProf), so
// editing it is not a rules change and does not bump DATA.version. Each entry:
//   { id, n, cat:'simple'|'martial'|'other', kind:'melee'|'ranged', dice, type, props:[...], rn, rl, reach, mastery }
// rn/rl = normal/long range in feet (thrown or ammunition weapons; null otherwise); reach = melee reach in feet (null
// for a ranged weapon). The Live Sheet copies an entry's values onto the player's own sheet when it is picked, so a
// later change here never rewrites a character's saved weapon.
const _W = (cat, kind, n, dice, type, props, mastery, rn, rl) => {
  const reach = kind === 'melee' ? (props.includes('Reach') ? 10 : 5) : null;
  return Object.freeze({ id: n.toLowerCase().replace(/[^a-z0-9]+/g, '-'), n, cat, kind, dice, type, props: Object.freeze(props.slice()),
    rn: rn || null, rl: rl || null, reach, mastery: mastery || null });
};
export const WEAPONS = Object.freeze([
  _W('simple', 'melee', 'Club', '1d4', 'Bludgeoning', ['Light'], 'Slow'),
  _W('simple', 'melee', 'Dagger', '1d4', 'Piercing', ['Finesse', 'Light', 'Thrown'], 'Nick', 20, 60),
  _W('simple', 'melee', 'Greatclub', '1d8', 'Bludgeoning', ['Two-Handed'], 'Push'),
  _W('simple', 'melee', 'Handaxe', '1d6', 'Slashing', ['Light', 'Thrown'], 'Vex', 20, 60),
  _W('simple', 'melee', 'Javelin', '1d6', 'Piercing', ['Thrown'], 'Slow', 30, 120),
  _W('simple', 'melee', 'Light Hammer', '1d4', 'Bludgeoning', ['Light', 'Thrown'], 'Nick', 20, 60),
  _W('simple', 'melee', 'Mace', '1d6', 'Bludgeoning', [], 'Sap'),
  _W('simple', 'melee', 'Quarterstaff', '1d6', 'Bludgeoning', ['Versatile (1d8)'], 'Topple'),
  _W('simple', 'melee', 'Sickle', '1d4', 'Slashing', ['Light'], 'Nick'),
  _W('simple', 'melee', 'Spear', '1d6', 'Piercing', ['Thrown', 'Versatile (1d8)'], 'Sap', 20, 60),
  _W('simple', 'ranged', 'Dart', '1d4', 'Piercing', ['Finesse', 'Thrown'], 'Vex', 20, 60),
  _W('simple', 'ranged', 'Light Crossbow', '1d8', 'Piercing', ['Ammunition (Bolt)', 'Loading', 'Two-Handed'], 'Slow', 80, 320),
  _W('simple', 'ranged', 'Shortbow', '1d6', 'Piercing', ['Ammunition (Arrow)', 'Two-Handed'], 'Vex', 80, 320),
  _W('simple', 'ranged', 'Sling', '1d4', 'Bludgeoning', ['Ammunition (Bullet)'], 'Slow', 30, 120),
  _W('martial', 'melee', 'Battleaxe', '1d8', 'Slashing', ['Versatile (1d10)'], 'Topple'),
  _W('martial', 'melee', 'Flail', '1d8', 'Bludgeoning', [], 'Sap'),
  _W('martial', 'melee', 'Glaive', '1d10', 'Slashing', ['Heavy', 'Reach', 'Two-Handed'], 'Graze'),
  _W('martial', 'melee', 'Greataxe', '1d12', 'Slashing', ['Heavy', 'Two-Handed'], 'Cleave'),
  _W('martial', 'melee', 'Greatsword', '2d6', 'Slashing', ['Heavy', 'Two-Handed'], 'Graze'),
  _W('martial', 'melee', 'Halberd', '1d10', 'Slashing', ['Heavy', 'Reach', 'Two-Handed'], 'Cleave'),
  _W('martial', 'melee', 'Lance', '1d10', 'Piercing', ['Heavy', 'Reach', 'Two-Handed (unless mounted)'], 'Topple'),
  _W('martial', 'melee', 'Longsword', '1d8', 'Slashing', ['Versatile (1d10)'], 'Sap'),
  _W('martial', 'melee', 'Maul', '2d6', 'Bludgeoning', ['Heavy', 'Two-Handed'], 'Topple'),
  _W('martial', 'melee', 'Morningstar', '1d8', 'Piercing', [], 'Sap'),
  _W('martial', 'melee', 'Pike', '1d10', 'Piercing', ['Heavy', 'Reach', 'Two-Handed'], 'Push'),
  _W('martial', 'melee', 'Rapier', '1d8', 'Piercing', ['Finesse'], 'Vex'),
  _W('martial', 'melee', 'Scimitar', '1d6', 'Slashing', ['Finesse', 'Light'], 'Nick'),
  _W('martial', 'melee', 'Shortsword', '1d6', 'Piercing', ['Finesse', 'Light'], 'Vex'),
  _W('martial', 'melee', 'Trident', '1d8', 'Piercing', ['Thrown', 'Versatile (1d10)'], 'Topple', 20, 60),
  _W('martial', 'melee', 'Warhammer', '1d8', 'Bludgeoning', ['Versatile (1d10)'], 'Push'),
  _W('martial', 'melee', 'War Pick', '1d8', 'Piercing', ['Versatile (1d10)'], 'Sap'),
  _W('martial', 'melee', 'Whip', '1d4', 'Slashing', ['Finesse', 'Reach'], 'Slow'),
  _W('martial', 'ranged', 'Blowgun', '1', 'Piercing', ['Ammunition (Needle)', 'Loading'], 'Vex', 25, 100),
  _W('martial', 'ranged', 'Hand Crossbow', '1d6', 'Piercing', ['Ammunition (Bolt)', 'Light', 'Loading'], 'Vex', 30, 120),
  _W('martial', 'ranged', 'Heavy Crossbow', '1d10', 'Piercing', ['Ammunition (Bolt)', 'Heavy', 'Loading', 'Two-Handed'], 'Push', 100, 400),
  _W('martial', 'ranged', 'Longbow', '1d8', 'Piercing', ['Ammunition (Arrow)', 'Heavy', 'Two-Handed'], 'Slow', 150, 600),
  _W('martial', 'ranged', 'Musket', '1d12', 'Piercing', ['Ammunition (Bullet)', 'Loading', 'Two-Handed'], 'Slow', 40, 120),
  _W('martial', 'ranged', 'Pistol', '1d10', 'Piercing', ['Ammunition (Bullet)', 'Loading'], 'Vex', 30, 90),
  _W('other', 'melee', 'Unarmed Strike', '1', 'Bludgeoning', [], null),
]);

// weaponSheetDefaults(w, b) — what the Live Sheet fills in when a player picks weapon entry w (from WEAPONS or
// campaignWeapons()): the attack ability and whether the character is proficient with it.
//   ab:   'FIN' for a finesse weapon (best of STR/DEX), 'DEX' for a ranged weapon that isn't thrown, else 'STR'.
//   prof: from b.weaponProf — simple weapons need .simple, martial ones .allMartial; the Unarmed Strike is always
//         proficient. null when the build can't say (a character who bought N individual martial weapons: the build
//         doesn't record WHICH ones), so the caller keeps the player's own tick. A campaign weapon with category
//         'other' is false (the player can tick it).
export function weaponSheetDefaults(w, b) {
  w = w || {}; const props = (Array.isArray(w.props) ? w.props : []).map(p => String(p).toLowerCase());
  const has = p => props.some(x => x === p || x.startsWith(p + ' '));
  const ab = has('finesse') ? 'FIN' : (w.kind === 'ranged' && !has('thrown')) ? 'DEX' : 'STR';
  const wp = profGrants(b).weaponProf;   // owned flags + feature grants (Warden/Protector/the legacy Primal Order)
  let prof = null;
  if (w.id === 'unarmed-strike') prof = true;
  else if (w.cat === 'simple') prof = !!wp.simple;
  else if (w.cat === 'martial') prof = wp.allMartial ? true : (wp.martial ? null : false);
  else prof = false;   // a campaign weapon with no simple/martial category: no proficiency the build can show
  return { ab, prof };
}

// campaignWeapons(rules) — the weapons a character in this campaign may pick from, and how to find any weapon a sheet
// entry refers to (feat/livesheet-weapons; owner decisions AL2/AM2 + the campaign weapon list, 2026-10-15).
//   rules.customWeapons = [{id, n, dice, type, cat, kind, props, rn, rl, reach}] — the DM's own weapons (DM Console).
//   rules.weaponList    = {list:[standard weapon ids], strict, none} — like rules.languages, an EMPTY list means "every
//                         standard weapon" (what DM Console saves when every box is ticked); none:true means "no standard
//                         weapon" (every box unticked). strict OFF offers every standard weapon (the ticks are ignored),
//                         strict ON offers only the ticked ones — and (owner AO1) a player may not type in a weapon of
//                         their own. The campaign's own weapons and the 'other' attacks (Unarmed Strike) are always offered.
// Solo characters (rules null) get the standard list only. Custom entries are DM-typed text that renders in players'
// browsers (REV-12): markup characters are stripped, lengths capped, numbers coerced to whole feet (or null) and unknown
// fields dropped; at most CUSTOM_WEAPON_MAX are kept (rules are copied into every bound character's LOG as a
// rulesSnapshot, so an unbounded list would bloat every character). A custom weapon keeps its own stable id — a rename
// keeps every sheet linked to it — and may share a standard weapon's name (it is a different weapon with its own ref).
// Every entry carries ref: 'std:<id>' or 'camp:<id>' — what a sheet entry stores to stay linked to its definition.
// Returns { list (offered), all (every standard + campaign weapon, for resolving refs), custom (cleaned, what DM Console
// saves back), chosen (the ticked standard ids — every one for an empty list), strict, none, byRef(ref), isOffered(ref) }.
export const CUSTOM_WEAPON_MAX = 50;
export function campaignWeapons(rules) {
  const R = (rules && typeof rules === 'object') ? rules : {};
  const raw = Array.isArray(R.customWeapons) ? R.customWeapons : [];
  const txt = (v, max) => String(v == null ? '' : v).replace(/[<>"`]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
  const ft = v => { const n = Math.trunc(Number(v)); return (String(v == null ? '' : v).trim() !== '' && Number.isFinite(n) && n > 0) ? Math.min(n, 9999) : null; };
  const ids = new Set(), custom = [];
  raw.forEach(c => {
    if (!c || typeof c !== 'object' || custom.length >= CUSTOM_WEAPON_MAX) return;
    const n = txt(c.n, 40);
    if (!n) return;
    let id = String(c.id == null ? '' : c.id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    if (!id) id = 'n-' + n.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 34);   // a pre-id entry: keyed by its name
    // Two entries on one id (two pre-id names that slug alike, e.g. "R&D gun" / "R D gun"): keep both, numbering the later
    // ones in list order (-2, -3…) so neither is dropped and the numbering is stable while the list is.
    if (ids.has(id)) { let k = 2; while (ids.has(id + '-' + k)) k++; id = id + '-' + k; }
    ids.add(id);
    const kind = c.kind === 'ranged' ? 'ranged' : 'melee';
    // Split on commas OUTSIDE brackets, so "Ammunition (Arrow, Bolt)" stays one property.
    const props = (Array.isArray(c.props) ? c.props : String(c.props == null ? '' : c.props).split(/,(?![^()]*\))/))
      .map(p => txt(p, 40)).filter(Boolean).slice(0, 12);
    custom.push({ id, ref: 'camp:' + id, n, cat: c.cat === 'simple' || c.cat === 'martial' ? c.cat : 'other', kind,
      dice: txt(c.dice, 20), type: txt(c.type, 24), props, rn: ft(c.rn), rl: ft(c.rl),
      reach: kind === 'melee' ? (ft(c.reach) || 5) : null, mastery: null, custom: true });
  });
  const wl = (R.weaponList && typeof R.weaponList === 'object') ? R.weaponList : {};
  const stdIds = new Set(WEAPONS.filter(w => w.cat !== 'other').map(w => w.id));
  const none = wl.none === true;
  let chosen = [...new Set((Array.isArray(wl.list) ? wl.list : []).map(String).filter(id => stdIds.has(id)))];
  if (none) chosen = []; else if (!chosen.length) chosen = [...stdIds];   // empty = every standard weapon (like languages)
  const strict = wl.strict === true, pick = new Set(chosen);
  const std = WEAPONS.map(w => Object.assign({}, w, { ref: 'std:' + w.id }));
  const list = std.filter(w => w.cat === 'other' || !strict || pick.has(w.id)).concat(custom);
  const all = std.concat(custom), byRefMap = new Map(all.map(w => [w.ref, w])), offered = new Set(list.map(w => w.ref));
  return { list, all, custom, chosen, strict, none: none,
    byRef: ref => byRefMap.get(String(ref == null ? '' : ref)) || null,
    isOffered: ref => offered.has(String(ref == null ? '' : ref)) };
}

export function sizeOf(b){
  const _races=[b&&b.species,b&&b.species2].filter(s=>s&&s!=='(none)');
  const _isSmall=r=>(r==='Halfling'||r==='Gnome');
  const stored=b&&b.size;
  if(_races.indexOf('Halfling')>=0){
    const _hMed=_races.some(r=>r!=='Halfling'&&!_isSmall(r));
    return _hMed ? {size:(stored==='Medium')?'Medium':'Small', choosable:true} : {size:'Small', choosable:false};
  }
  if(_races.indexOf('Gnome')>=0){
    const _hasMedium=_races.some(r=>!_isSmall(r));
    return _hasMedium ? {size:(stored==='Medium')?'Medium':'Small', choosable:true} : {size:'Small', choosable:false};
  }
  if(_races.indexOf('Tiefling')>=0) return {size:(stored==='Small')?'Small':'Medium', choosable:true};
  return {size:'Medium', choosable:false};
}

// Grit runs on the STEEP ladder — the Nth purchase costs 2N (2/4/6/8/10/12…), the same shape
// py/pricing.py's metamagic_ap() already names "Steep" in the pact-guide project, and the same
// linear-per-purchase escalation every other track in DATA uses (attune 4/6/8/10…, expertise
// 5/6/7/8…, mastery 2/3/4/5…, rankCum 5/6/7/8…). Superseded the earlier hand-written
// [2,4,6,9,12,15,18] table plus its quadratic m*(m+1) tail, which was the only cubic-cumulative
// track in the game — see D-GH-2026-08-12-grit-steep-ladder. Defined for every N, so there is no
// table to run off the end of and no extrapolation branch.
function _gritPrice(n){ return 2 * n; }
// The campaign Tasha text for an OWNED non-core item (compute) and its ⛔ form for a NEW purchase (purchaseLegality).
const _HR_TASHA_CAMP_TXT=': non-core — barred for new purchases by your campaign (kept: you owned it before)';

/* ==========================================================================
 * Campaign-wide house rules (feat/campaign-house-rules-engine, D-GH-2026-10-13-campaign-house-rules)
 *
 * Three layers, resolved per character (owner decision U1):
 *   1. DM per-character OVERRIDE  — the last DM-stamped `dmHouseRules` event for the character's CURRENT campaign
 *                                   (folded into b._dmHouseRulesByCampaign by _replay). Includes `pins.draws`: the
 *                                   "keep the old value" records a DM leaves on a holder they did not tick (S2).
 *   2. CAMPAIGN rules             — campaigns.rules.charHouseRules, handed in as a houseRulesCtx.
 *   3. the character's OWN patch  — b.houseRules from CharGen. Applies ONLY when solo; ignored (never rewritten)
 *                                   while in a campaign, and back in force the moment the character leaves.
 *
 * houseRulesCtx = { campaignId, rules: charHouseRules|null, bans: {boons:[], draws:[]} }, or null/absent = solo.
 * It reaches compute() as opts.houseRulesCtx, or stamped on the folded build by withHouseRulesCtx() (b._hrCtx) —
 * the second is how the tools thread it through their many compute() call sites without touching each one: every
 * tool has one fold entry point, and the engine's clone() is a JSON copy, so the stamp rides into every candidate
 * build priceOf()/purchaseLegality() makes. Derived, never saved, like every other `_` key on a build.
 *
 * Campaign "disabled" = the campaign's existing ban lists (bannedBoons/bannedDrawbacks), passed in as ctx.bans; a
 * DM override's own `disabled` adds to them. There is no per-character un-ban in v1.
 * ========================================================================== */
const _HR_BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// A finite number, else 0 — a house-rule value or DM-event amount must never turn into NaN/Infinity downstream.
const _fin = x => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
const _hrObj = o => (o && typeof o === 'object' && !Array.isArray(o)) ? o : null;
const _hrList = a => Array.isArray(a) ? a.filter(x => typeof x === 'string') : [];
// Copy a {name: {...}} table entry by entry: own keys only, never a prototype key, never a non-object entry.
function _hrMerge(dst, src, tag, srcMap) {
  const o = _hrObj(src); if (!o) return;
  for (const k of Object.keys(o)) {
    if (_HR_BAD_KEYS.has(k)) continue;
    const v = _hrObj(o[k]); if (!v) continue;
    dst[k] = Object.assign({}, v); if (srcMap) srcMap[k] = tag;
  }
}
function _hrAllows(dst, src, tag, srcMap) {
  const o = _hrObj(src); if (!o) return;
  for (const k of Object.keys(o)) { if (_HR_BAD_KEYS.has(k)) continue; dst[k] = o[k]; srcMap[k] = tag; }
}
// Which context is in force: opts.houseRulesCtx when given (null forces solo), else the build's stamp. An opts key
// that is present but undefined falls through to the stamp, so a caller spreading optional fields cannot clear it.
function _hrCtxOf(b, opts) {
  return (opts && opts.houseRulesCtx !== undefined) ? opts.houseRulesCtx : (b && b._hrCtx);
}

// withHouseRulesCtx(b, ctx) — stamp a houseRulesCtx on a folded build (b._hrCtx) and return it. ctx null/absent
// clears it (solo). Mutates and returns the same object, like the fold's own `_` stamps; call it on the build your
// fold just produced.
export function withHouseRulesCtx(b, ctx) {
  if (!b || typeof b !== 'object') return b;
  if (ctx) b._hrCtx = ctx; else delete b._hrCtx;
  return b;
}

// resolveHouseRules(b, ctx?) — the EFFECTIVE house rules for this character:
//   {inCampaign, campaignId, dmAllows, boons, draws, disabled:{boons,draws},
//    source:{dmAllows:{key:tag}, boons:{name:tag}, draws:{name:tag}}}   tag ∈ 'own'|'campaign'|'override'|'pin'
// A name absent from `boons`/`draws` uses its printed DATA value ('printed'). ctx undefined = use b._hrCtx.
// Precedence (U1): solo → the character's own patch, and DM override events are ignored; in a campaign → campaign
// rules, then the last DM override for THAT campaignId replaces per key (boons/draws by name, dmAllows by call),
// then pins replace a drawback's `ap`. An override for a different campaign is ignored.
export function resolveHouseRules(b, ctx) {
  const bb = b || {};
  const c = (ctx === undefined) ? bb._hrCtx : ctx;
  const out = { inCampaign: false, campaignId: null, dmAllows: {}, boons: {}, draws: {},
                disabled: { boons: [], draws: [] }, source: { dmAllows: {}, boons: {}, draws: {} } };
  if (!c) {
    const own = _hrObj(bb.houseRules) || {};
    _hrAllows(out.dmAllows, own.dmAllows, 'own', out.source.dmAllows);
    _hrMerge(out.boons, own.boons, 'own', out.source.boons);
    _hrMerge(out.draws, own.draws, 'own', out.source.draws);
    const dis = _hrObj(own.disabled) || {};
    out.disabled = { boons: _hrList(dis.boons), draws: _hrList(dis.draws) };
    return out;
  }
  out.inCampaign = true;
  out.campaignId = (typeof c.campaignId === 'string' && c.campaignId) ? c.campaignId : null;
  const rules = _hrObj(c.rules) || {};
  _hrAllows(out.dmAllows, rules.dmAllows, 'campaign', out.source.dmAllows);
  _hrMerge(out.boons, rules.boons, 'campaign', out.source.boons);
  _hrMerge(out.draws, rules.draws, 'campaign', out.source.draws);
  const bans = _hrObj(c.bans) || {};
  const disB = _hrList(bans.boons), disD = _hrList(bans.draws);
  const byC = _hrObj(bb._dmHouseRulesByCampaign);
  const ov = (out.campaignId && byC && !_HR_BAD_KEYS.has(out.campaignId)
              && Object.prototype.hasOwnProperty.call(byC, out.campaignId)) ? _hrObj(byC[out.campaignId]) : null;
  if (ov) {
    _hrAllows(out.dmAllows, ov.dmAllows, 'override', out.source.dmAllows);
    _hrMerge(out.boons, ov.boons, 'override', out.source.boons);
    _hrMerge(out.draws, ov.draws, 'override', out.source.draws);
    const pins = _hrObj(_hrObj(ov.pins) && ov.pins.draws);
    if (pins) for (const k of Object.keys(pins)) {
      if (_HR_BAD_KEYS.has(k)) continue;
      const p = _hrObj(pins[k]); if (!p || !Number.isFinite(Number(p.ap))) continue;
      out.draws[k] = Object.assign({}, out.draws[k] || {}, { ap: Number(p.ap) }); out.source.draws[k] = 'pin';
    }
    const od = _hrObj(ov.disabled) || {};
    _hrList(od.boons).forEach(x => disB.push(x)); _hrList(od.draws).forEach(x => disD.push(x));
  }
  out.disabled = { boons: [...new Set(disB)], draws: [...new Set(disD)] };
  return out;
}

// What compute() uses as b.houseRules. SOLO returns the build's own object untouched, so a solo character prices
// byte-for-byte as it always did; only a campaign context swaps in the resolved layers.
function _effHouseRules(b, ctx) {
  if (!ctx) return (b && b.houseRules) || {};
  const r = resolveHouseRules(b, ctx);
  return { dmAllows: r.dmAllows, boons: r.boons, draws: r.draws, disabled: r.disabled };
}
// The one drawback-value expression — compute()'s grant loop, priceOf()'s pricer and the buy-off quote all use it.
function _drawVal(HRd, lab) { return _fin(HRd[lab] ? HRd[lab].ap : DATA.drawbacks[lab]); }

// drawbackValue(b, name, ctx?) — the drawback's CURRENT EFFECTIVE AP value for this character (its grant before
// the imposed-drawback rule and the campaign cap): DM pin/override, else campaign value, else (solo) the own
// patch, else the printed DATA value. ctx undefined = b._hrCtx.
export function drawbackValue(b, name, ctx) {
  const HRd = (_effHouseRules(b, ctx === undefined ? (b && b._hrCtx) : ctx).draws) || {};
  return _drawVal(HRd, name);
}

// drawbackBuyoffQuote(b, name, src?, ctx?) — what buying off this drawback costs (owner decision W1): the rate is
// unchanged — 3× for a drawback the player took; for a DM-imposed one (src.dmEdit) the DM's own rate, 3× when
// src.dmRemovalCost==='expensive' else 1× — but the BASE is the drawback's current effective value for this
// character (drawbackValue), not the printed table. Before this a custom drawback bought off for 0.
// `src` is the purchase event being bought off (the oldest open one, as activeEvents() resolves a buyoff).
// Returns {base, rate, cost}. The DM lock (dmLocked / dmUnlockDrawback) stays the caller's check.
export function drawbackBuyoffQuote(b, name, src, ctx) {
  const base = drawbackValue(b, name, ctx);
  const rate = (src && src.dmEdit) ? ((src.dmRemovalCost === 'expensive') ? 3 : 1) : 3;
  return { base, rate, cost: base * rate };
}

// effectiveBoonTable(b, ctx?) / effectiveDrawbackTable(b, ctx?) — the picker tables, house rules applied. Lifted
// from CharGen's effBoons()/effDraws() (same hd/ap/fx/cat/custom fields, same 'DM custom' category rules) and made
// context-aware, plus per-row flags a picker needs:
//   allowed   may this be bought NEW right now?   disabled  banned / disabled by house rules
//   reason    why not ('' when allowed)          source    'printed'|'own'|'campaign'|'override'|'pin'
// Turning a call off never removes an owned item — these tables only answer "may it be bought".
export function effectiveBoonTable(b, ctx) {
  const r = resolveHouseRules(b, ctx);
  const o = {};
  for (const k in DATA.boons) { const d = DATA.boons[k];
    o[k] = { hd: d.hd, ap: d.ap, fx: d.fx, cat: d.cat || 'Other', custom: false, source: 'printed' }; }
  for (const k of Object.keys(r.boons)) { const h = r.boons[k], bi = DATA.boons[k];
    o[k] = { hd: _fin(h.hd) || 1, ap: _fin(h.ap), fx: h.fx || (o[k] && o[k].fx) || '', cat: bi ? (bi.cat || 'Other') : 'DM custom', custom: true, source: r.source.boons[k] }; }
  const dis = new Set(r.disabled.boons);
  for (const k of Object.keys(o)) {
    const row = o[k], bi = DATA.boons[k];
    row.noncore = !!(bi && bi.noncore);
    row.disabled = dis.has(k);
    const why = row.disabled ? (r.inCampaign ? 'not allowed in this campaign' : 'disabled by house rules')
      : r.dmAllows.boons === false ? 'boons are switched off by house rules'
      : (r.dmAllows.tasha === false && row.noncore) ? 'non-core — barred by house rules' : '';
    row.allowed = !why; row.reason = why;
  }
  return o;
}
export function effectiveDrawbackTable(b, ctx) {
  const r = resolveHouseRules(b, ctx);
  const o = {};
  for (const k in DATA.drawbacks) o[k] = { ap: DATA.drawbacks[k], fx: (DATA.drawbackFx && DATA.drawbackFx[k]) || '',
    cat: (DATA.drawbackCat && DATA.drawbackCat[k]) || 'Other', custom: false, source: 'printed' };
  for (const k of Object.keys(r.draws)) { const h = r.draws[k];
    o[k] = { ap: _fin(h.ap), fx: h.fx || (o[k] && o[k].fx) || '', cat: 'DM custom', custom: true, source: r.source.draws[k] }; }
  const dis = new Set(r.disabled.draws);
  for (const k of Object.keys(o)) {
    const row = o[k], w = DATA.wounds && DATA.wounds[k];
    row.dmOnly = !!(w && w.dmOnly);
    row.disabled = dis.has(k);
    const why = row.disabled ? (r.inCampaign ? 'not allowed in this campaign' : 'disabled by house rules')
      : r.dmAllows.drawbacks === false ? 'drawbacks are switched off by house rules'
      : row.dmOnly ? 'a wound — only a DM can impose it' : '';
    row.allowed = !why; row.reason = why;
  }
  return o;
}

/* profGrants(b, owned?, blocked?) — the weapon and armour proficiency flags a build effectively has: what it bought
 * (b.weaponProf, b.armour) PLUS what an owned feature hands out. Derived on every call and never stored (the LOG keeps only
 * raw purchases), and foldBuild() does not call it: CharGen repaints its checkboxes from the fold, so a derived flag in the
 * fold would be saved back as a raw one.
 *   DATA.features[k].grantsProf   {weapons:[…], armour:[…]} — Warden, Protector. These flags are PRICED: compute() charges
 *                                 the existing proficiency lines for the union, so the feature itself is free ("free":true)
 *                                 and costs exactly what buying the same proficiencies by hand costs.
 *   DATA.features[k].grandfather  the same shape, for a retired ("bar") feature that earlier characters paid for: the flags
 *                                 show on the sheet but are NOT priced and raise no prerequisite warning (the old Primal Order
 *                                 grants martial weapons and Medium armour without Simple or Light, for the 5 AP already paid).
 *   DATA.arts[k].freeGrant        {weapons:[…], armour:[…]} — Tavern Brawler's improvised weapons. Same display-only shape as
 *                                 grandfather, but it is a LIVE grant: the flags show on the sheet, are NOT in `priced`, and
 *                                 `free` names them so compute() stops charging a flag the art already hands out (the art's own
 *                                 price is the whole price). A Hit-Dice-blocked art grants nothing (blockedArts).
 * Returns {priced:{weaponProf,armour}, weaponProf, armour, free:{weaponProf,armour}}: `priced` is what compute() charges for, the
 * others are for display; `free` is the part of the display flags an art grants at no cost.
 * owned/blocked are compute()'s own feature sets (a blocked feature grants nothing); blockedArts is its set of blocked arts;
 * other callers omit them. */
export function profGrants(b, owned, blocked, blockedArts) {
  b = b || {};
  const own = owned || new Set((b.features || []).map(FEAT_ALIAS));
  const wp = Object.assign({}, b.weaponProf || {}), arm = Object.assign({}, b.armour || {});
  const put = (g, w, a) => { if (!g) return; for (const k of (g.weapons || [])) w[k] = true; for (const k of (g.armour || [])) a[k] = true; };
  const live = [];
  for (const lab of own) { if (blocked && blocked.has(lab)) continue; const f = (DATA.features || {})[lab]; if (f) live.push(f); }
  live.forEach(f => put(f.grantsProf, wp, arm));
  const priced = { weaponProf: Object.assign({}, wp), armour: Object.assign({}, arm) };
  live.forEach(f => put(f.grandfather, wp, arm));
  const free = { weaponProf: {}, armour: {} };
  for (const lab of new Set(b.arts || [])) {
    if (blockedArts && blockedArts.has(lab)) continue;
    const a = (DATA.arts || {})[lab]; if (a) { put(a.freeGrant, wp, arm); put(a.freeGrant, free.weaponProf, free.armour); }
  }
  return { priced, weaponProf: wp, armour: arm, free };
}

/* profGrantSources(b) — WHICH owned feature hands out each weapon / armour flag, for a "from Warden" note beside a proficiency box.
 * Display only, derived on every call, never stored, and never merged into the build (CharGen reads its checkboxes back as the
 * build, so a granted flag drawn as a ticked box would be saved as a purchase). Same feature set and the same two grant shapes
 * (grantsProf, grandfather) as profGrants. Returns { weapons:{ simple:['Ranger: Warden'], … }, armour:{ light:[…], … } }. */
export function profGrantSources(b) {
  b = b || {};
  const out = { weapons: {}, armour: {} };
  const seen = new Set();
  for (const raw of (b.features || [])) {
    const lab = FEAT_ALIAS(raw); if (seen.has(lab)) continue; seen.add(lab);
    const f = (DATA.features || {})[lab]; if (!f) continue;
    for (const g of [f.grantsProf, f.grandfather]) {
      if (!g) continue;
      for (const k of (g.weapons || [])) (out.weapons[k] = out.weapons[k] || []).push(lab);
      for (const k of (g.armour || [])) (out.armour[k] = out.armour[k] || []).push(lab);
    }
  }
  // An art that hands out a proficiency free (Tavern Brawler -> improvised weapons). Hit-Dice gating is not applied here (display only,
  // like the rest of this function); every art that carries freeGrant is a Hit Die 1 art today.
  for (const lab of new Set(b.arts || [])) {
    const g = ((DATA.arts || {})[lab] || {}).freeGrant; if (!g) continue;
    for (const k of (g.weapons || [])) (out.weapons[k] = out.weapons[k] || []).push(lab);
    for (const k of (g.armour || [])) (out.armour[k] = out.armour[k] || []).push(lab);
  }
  return out;
}

/* freeProfs(b, blocked?) — the tool and instrument proficiencies that feats hand out FREE (owner rule 2026-10-20). A feat in DATA.arts
 * may carry  freeProf: { tools: [fixed names], instruments: N (the player names N), toolPicks: N (the player names N) }  —
 * Chef gives Cook's utensils, Musician three instruments of the player's choice. They are added to what the character owns and
 * COUNT TOWARD the number owned from the start, so the tools and instruments bought after them cost what a character with that many
 * would pay (compute(): table[paid + free] − table[free]). That reverses the Guide's old "treated as the last one bought" wording.
 * The player's picks are kept in b.freeProfNames[feat label] (a `names` event, key `fp`), like the other chosen names. A slot counts
 * whether or not it is named yet, so naming it later changes no price; a named pick that the character also bought is priced once.
 * `blocked` is compute()'s set of Hit-Dice-blocked arts (a blocked feat grants nothing). Returns
 * { slots, names, bySource: { <feat>: { fixed:[…], picks:[N strings, '' = not named yet], slots } } }. Derived every call, never stored. */
export function freeProfs(b, blocked) {
  b = b || {};
  const out = { slots: 0, names: [], bySource: {} };
  const named = b.freeProfNames || {};
  for (const lab of new Set(b.arts || [])) {
    if (blocked && blocked.has(lab)) continue;
    const a = (DATA.arts || {})[lab], fp = a && a.freeProf; if (!fp) continue;
    const fixed = (fp.tools || []).slice(), n = (Number(fp.instruments) || 0) + (Number(fp.toolPicks) || 0);
    const picks = (Array.isArray(named[lab]) ? named[lab] : []).slice(0, n).map(v => (v == null ? '' : String(v).trim()));
    while (picks.length < n) picks.push('');
    out.bySource[lab] = { fixed, picks, slots: fixed.length + n };
    out.slots += fixed.length + n;
    fixed.concat(picks.filter(Boolean)).forEach(x => out.names.push(x));
  }
  return out;
}

// fix/no-purchase-refunds (owner rule 2026-10-04: you can't un-buy anything except drawbacks). The AP price of ONE ability
// score. `hi` is the highest value the score has held since creation was locked (b.statsHigh, stamped by _replay; 10 during creation). Lowering a score
// that was raised above 10 gives nothing back: the part above 10 stays paid at its highest point, and only the part below
// 10 pays out as a dump always did (the Players Guide). With hi <= the score -- every build that was never lowered -- this
// is the plain ladder price, so no existing total moves. DATA.ABIL only defines 2-20, so both ends are clamped.
function _abilPrice(sc, hi) {
  const lo = Math.min(20, Math.max(2, Number(sc) || 10));
  const top = Math.min(20, Math.max(lo, 10, Number(hi) || 0));
  return (DATA.ABIL[Math.min(lo, 10)] || 0) + (DATA.ABIL[top] || 0);
}

export function compute(b, opts){
  b=Object.assign({},b);
  // Campaign house rules (D-GH-2026-10-13-campaign-house-rules): in a campaign context every reader of
  // b.houseRules below — the boon HD gate, the Boons line, the drawback grant, the Tasha check — sees the
  // RESOLVED layers (DM override > campaign > own, U1). Solo leaves b.houseRules exactly as folded.
  const _hrc=_hrCtxOf(b,opts); if(_hrc) b.houseRules=_effHouseRules(b,_hrc);
  ['saves','skills','expertise','feats','masteries','racialTraits','features','drawbacks','traditions','subAbilities','arts','boons','innate','tools','instruments','customProfs','unlockedClasses','dabblerCantripNames','innateNames','toolExpertise','racialSpells','subSpellBundles'].forEach(k=>{if(!Array.isArray(b[k]))b[k]=[];});
  ['hardy','tough','gold','extraClasses','dabblerCantrips','languages','budget','profBonus','attune','ki','sorcery'].forEach(k=>{b[k]=Number(b[k])||0;});
  b.hd=Math.min(20,Math.max(1,Math.floor(Number(b.hd)||1)));
  if(b.stats&&typeof b.stats==='object'){const s={};for(const k in b.stats)s[k]=Number(b.stats[k])||10;b.stats=s;}else b.stats={};
  const W=[]; const L=[]; let total=0;
  // `force` keeps a 0 AP line visible when it still has itemized detail under it. Without it,
  // a character whose only species traits are free heritage-pack traits got itemized entries
  // filed under a "Species traits" heading that `add` had suppressed — detail with no heading.
  function add(lab,ap,force){ if(ap!==0||force){L.push([lab,ap]);} total+=ap; }
  // DISPLAY-ONLY line: shown in the ledger, excluded from `total`. Added v0.354 for drawbacks, whose
  // grant is income (it reaches the character through b.budget) but which still need to be VISIBLE in
  // the ledger with their itemised rows. Using add() would put the grant back into total and restore
  // the double-count; omitting the line entirely would break the invariant that every itemised group
  // has a heading whose value its rows sum to — which tool-pricing-ci asserts, rightly.
  // Same zero-suppression as add(): a build whose only drawbacks are unknown to the rules scores 0
  // and must render no row at all, not an empty heading. `force` keeps a genuine 0 visible when it
  // still has itemised detail beneath it.
  function addDisplay(lab,ap,force){ if(ap!==0||force){L.push([lab,ap]);} }
  const _ITEMS={}; function addItems(lab,items){ const a=(items||[]).filter(x=>x); if(a.length)_ITEMS[lab]=a; }
  const st=b.stats||{};
  // base AP is paid on the purchased scores only
  // fix/engine-pricing-edge-cases (2026-08-22): DATA.ABIL only defines keys 2-20 — an unclamped score
  // above 20 fell through to `|| 0`, so a score of e.g. 25 cost NOTHING beyond 20's price while still
  // giving a strictly better modifier. Not reachable through any shipped tool's UI (CharGen's stepper is
  // hard-capped 2-20), but compute() is the single source of truth every caller trusts — a hand-edited
  // save, DM Console's edit path, or a reloaded tampered file all bypass the UI cap. Clamped the same way
  // unlockCum's cumulative lookup already is (see its own comment: "a clamp under-charges at worst").
  let abilAP=0;for(const a of ["STR","DEX","CON","INT","WIS","CHA"]){abilAP+=_abilPrice(st[a]||10,(b.statsHigh||{})[a]);} add("Ability scores",abilAP);
  for(const a of ["STR","DEX","CON","INT","WIS","CHA"]){const sc=st[a]||10; if(sc<6) W.push(a+" "+sc+" is below the normal floor of 6 — needs DM approval"); if(sc>20) W.push(a+" "+sc+" is above the normal ceiling of 20 — priced as 20");}
  const effScore={}; const mod={};
  const hd=b.hd||1;
  // Ownership must be resolved BEFORE anything reads b.features for a mechanical EFFECT. A blocked
  // purchase is "not counted, not owned" — that has to mean it grants nothing, not merely that it costs
  // nothing. This block used to sit ~180 lines lower, next to the pricing loop that consumes it, which
  // left the Primal Champion +4 STR/+4 CON fold below reading raw b.features: a 1 HD Barbarian got the
  // stats (and the HP/AC/save-DC knock-ons) for 0 AP while the engine reported the feature as not owned.
  // Caught by /code-review ultra on PR #471. Keep this ABOVE the ability-score fold.
  const _ownedFeatSet=new Set((b.features||[]).map(FEAT_ALIAS));
  const _blockedFeat=new Set();
  // Hit-Dice gate (D-GH-2026-08-27-feature-hd-gate). Seeded INTO the same set the prereq fixed point
  // walks, deliberately: a hard block means the purchase is not owned, so anything naming an HD-blocked
  // feature as its prerequisite must block transitively too. Running this as a later pass would leave
  // those dependents reading their prerequisite as owned. Gates on the feature's own tier — NOT on a
  // stepped `rep` escalation: only one entry in the whole dataset is rep (Sorcerer: Metamagic), its price
  // is overridden to a flat 2N two lines below so the escalated tier is dead code for it, and the Guide
  // lists Metamagic explicitly as having "no level gate". Gating it would be a rules CHANGE needing its
  // own Guide edit, not the rules catch-up this is.
  const _hdBlockedFeat=new Set();
  // Arts and Boons carry their own `hd` rather than inheriting a tier gate, and were advisory-only until
  // now: compute() warned and then charged and granted them anyway. Resolved HERE, with the features,
  // because the epic-boon +2 ability fold below reads b.boons directly -- blocking a boon after that point
  // would repeat exactly the Primal Champion regression (blocked meant "costs nothing" instead of
  // "grants nothing"). blockedAP/_BLI are declared here too so the arts loop, which runs well before the
  // feature loop, can feed the same single "Blocked purchases" ledger line.
  let blockedAP=0; const _BLI=[];
  const _blockedArt=new Set(), _blockedBoon=new Set();
  for(const _l of (b.arts||[])){const _a=DATA.arts[_l]; if(_a && hd<requiredHD(_a)) _blockedArt.add(_l);}
  for(const _l of (b.boons||[])){const _bo=((b.houseRules||{}).boons||{})[_l]||DATA.boons[_l];
    if(_bo && hd<(Number(_bo.hd)||1)) _blockedBoon.add(_l);}
  // Boon prerequisites (feat/heroic-inspiration-boons, rules v0.378): an optional `prereq` (an array of boon labels) on a boon, read
  // exactly like a feature's prereq above -- a boon whose prerequisite is not owned, or is itself blocked (Hit Dice or a skipped step),
  // is excluded from pricing and grants nothing. Fixed point so a chain blocks transitively. Only Threefold Inspiration carries one today;
  // Blazing Moment's "Feature: Renewed Fire" in the Guide is still prose, NOT enforced, and must not become so without a reprice review.
  // _prereqBlockedBoon marks the boons blocked HERE (so the warning can say "needs X" rather than "needs N Hit Dice").
  // A house-rules entry for a printed boon (a DM or CharGen re-price: {hd, ap, fx}) carries no prereq of its own. The
  // prerequisite is part of what the boon IS, not of its price, so a re-price must not drop it: fall back to the printed one.
  const _boonPrereq=(lab,bo)=>{const _p=(bo&&bo.prereq)||(DATA.boons[lab]||{}).prereq;return Array.isArray(_p)?_p:[];};
  const _ownedBoonSet=new Set(b.boons||[]), _prereqBlockedBoon=new Set();
  {let _changed=true;while(_changed){_changed=false;for(const _l of _ownedBoonSet){if(_blockedBoon.has(_l))continue;
    const _bo=((b.houseRules||{}).boons||{})[_l]||DATA.boons[_l];const _pr=_boonPrereq(_l,_bo);if(!_pr.length)continue;
    if(_pr.some(function(req){return !_ownedBoonSet.has(req)||_blockedBoon.has(req);})){_blockedBoon.add(_l);_prereqBlockedBoon.add(_l);_changed=true;}}}}
  for(const _lab of _ownedFeatSet){const _f=DATA.features[_lab];
    if(_f && hd < requiredHD(_f)){_blockedFeat.add(_lab);_hdBlockedFeat.add(_lab);}}
  {let _changed=true;while(_changed){_changed=false;for(const _lab of _ownedFeatSet){if(_blockedFeat.has(_lab))continue;
    const _f=DATA.features[_lab];if(!_f||!(_f.prereq&&_f.prereq.length))continue;
    const _bad=_f.prereq.some(function(req){return !_ownedFeatSet.has(req)||_blockedFeat.has(req);});
    if(_bad){_blockedFeat.add(_lab);_changed=true;}}}}
  const _flat={STR:0,DEX:0,CON:0,INT:0,WIS:0,CHA:0};if(_ownedFeatSet.has("Barbarian: Primal Champion")&&!_blockedFeat.has("Barbarian: Primal Champion")){_flat.STR+=4;_flat.CON+=4;}const _eb=b.epicBoonAbil||{};for(const _bl of (b.boons||[])){if(_blockedBoon.has(_bl))continue;const _bo=DATA.boons[_bl];if(_bo&&_bo.epic){const _a=_eb[_bl];if(_a&&_flat[_a]!==undefined)_flat[_a]+=2;else W.push(_bl+": choose an ability to raise (+2)");}}for(const a of ["STR","DEX","CON","INT","WIS","CHA"]){effScore[a]=Math.min(30,(st[a]||10)+_flat[a]);mod[a]=_mod(effScore[a]);}
  const row=DATA.HD[hd-1];
  const tier=hd<=1?1:hd<=2?2:hd<=4?3:hd<=8?4:hd<=12?5:hd<=16?6:7;
  add("Hit Dice",row.cum);
  // proficiency bonus (v39 §6): everyone starts at +2; buy up to +6 on the Extreme ladder, each step HD-gated
  const wantPB=Math.min(6,Math.max(2,Math.floor(Number(b.profBonus)||2))); let prof=2; const PG=DATA.profGate;
  for(let pb=3;pb<=wantPB;pb++){ if(hd>=PG[pb]) prof=pb; else { W.push("Proficiency +"+pb+" needs "+PG[pb]+" Hit Dice"); break; } }
  add("Proficiency bonus (+"+prof+")",DATA.profCum[prof]||0);
  // Vigor: +1 HP/HD per rank, cost 4/5/6/7…; cap = CON modifier (v66)
  // Vigor IS tier-locked and stays so — each rank costs the Passive band of your CURRENT Hit-Dice tier,
  // so buying early is genuinely cheaper. Grit is NOT; see _gritPrice() above compute().
  const cm=mod.CON; const vgcap=Math.max(0,cm);   // floor at 0 so a negative CON mod never flags Vigor 0 as over-cap
  // Vigor is priced per RANK at the tier that rank was bought at — see _vigorRankTier below. A stamped
  // build reproduces what the player actually paid; an unstamped one falls back to today's tier, which is
  // the old whole-stack behaviour. Presence, not truthiness, is the signal, exactly as _raceTraitLocked
  // does it: rank tiers are legitimately 1, so a 0-vs-missing test would misread a real entry.
  const hardy=b.hardy||0; const _vt=b._vigorRankTier;
  let hardyAP=0;
  for(let n=1;n<=hardy;n++){
    const _rt=(Array.isArray(_vt)&&_vt[n-1]!=null)?_vt[n-1]:tier;
    hardyAP+=[5,8,11,14,17,21,25][Math.min(7,Math.max(1,_rt))-1];
  }
  add("Vigor",hardyAP);
  if(hardy>vgcap) W.push("Vigor "+hardy+" exceeds cap (max = CON mod = "+vgcap+")");
  // Grit: priced by WHICH purchase it is, plus a flat +1 for each purchase past the CON modifier.
  const tough=b.tough||0; let toughAP=0;for(let n=1;n<=tough;n++)toughAP+=_gritPrice(n)+(n>vgcap?1:0); add("Grit",toughAP);
  const hp=row.baseHP + hd*(cm+hardy) + tough*4;
  // saves by stat
  const saveList=(b.saves||[]); add("Saving throws",DATA.saves[saveList.length]||0);
  // skills by name + expertise by name
  const skillList=(b.skills||[]); const expList=(b.expertise||[]);
  // skills and tools/instruments run on independent ladders — each gets its own first two free.
  // (REV-13 removed the never-populated grantSk/grantTl/grantIn "free-grant" scaffolds. Free tools and instruments are back, by an
  //  owner rule (2026-10-20): freeProfs() lists what feats hand out, those COUNT TOWARD the number owned from the start, and the
  //  ladder is read as table[paid + free] − table[free] — the free ones are the first owned, so what you buy after them costs more.
  //  A named free pick that the character also bought is priced once. With no such feat the line is byte-identical to before.)
  const paidSkills=skillList.length;
  add("Skills",DATA.skills[paidSkills]||0);
  const _fpr=freeProfs(b,_blockedArt), _freeSet=new Set(_fpr.names);
  const paidTools=[].concat(b.tools||[],b.instruments||[],b.customProfs||[]).filter(function(x){return !_freeSet.has(x);}).length;
  add("Tools & instruments",(DATA.tools[paidTools+_fpr.slots]||0)-(DATA.tools[_fpr.slots]||0));
  add("Expertise",DATA.expertise[expList.length]||0);
  {const _skSet=new Set(skillList);for(const x of expList) if(!_skSet.has(x)) W.push("Expertise in "+x+" needs the skill bought first");}
  // tool expertise — its own independent track (separate count on the same Expertise ladder)
  const toolExpList=(b.toolExpertise||[]); add("Tool expertise",DATA.expertise[toolExpList.length]||0);
  {const _ownT=new Set([].concat(b.tools||[],b.instruments||[],b.customProfs||[]));for(const x of toolExpList) if(!_ownT.has(x)) W.push("Tool expertise in "+x+" needs that tool/instrument proficiency first");}
  // languages — first free, then an escalating ladder (+1,+2,+3…): 4 langs = 6 AP. (n-1)·n/2
  const langs=b.languages||1; add("Languages",Math.max(0,(langs-1)*langs/2));
  // §6 Attunement slots (Steep 4/6/8/10), no cap, no gate
  // fix/engine-pricing-edge-cases (2026-08-22): uncapped by design (no HD gate), but the table itself
  // still ends (13 entries) — `|| 0` let a purchase past the last index go FREE, and because Live
  // Sheet's buy panel prices this as a whole-build compute() delta (attune isn't in _CTX_PRICERS), the
  // purchase that CROSSES the boundary priced as a REFUND. Reachable purely by clicking Live Sheet's
  // "buy the next one" button repeatedly — no LOG tampering needed. Clamp the index, same pattern as
  // unlockCum's cumulative lookup (its own comment: "a clamp under-charges at worst; `|| 0` paid the
  // player") — every purchase past the table's end costs the same as the last rung, rather than nothing.
  const attune=b.attune||0; add("Attunement slots",DATA.attune[Math.min(attune,DATA.attune.length-1)]||0);
  // Arts & Techniques (flat AP per item like boons; has hd gate + minStats prereqs)
  let artAP=0;const _AI=[];for(const lab of (b.arts||[])){const ar=DATA.arts[lab];if(!ar){W.push(lab+" is no longer in the rules data — no cost/effect applied");continue;}const _ac=(+ar.ap||0);
    if(_blockedArt.has(lab)){W.push('⛔ '+lab+' — blocked: needs '+requiredHD(ar)+' Hit Dice (not counted, not owned)');blockedAP+=_ac;_BLI.push([lab,_ac]);continue;}
    artAP+=_ac;_AI.push([lab,_ac]);
    const _ams=ar.minStatsAny;if(_ams&&_ams.stats){const _anyMet=_ams.stats.some(function(_a){return (st[_a]||10)>=_ams.val;});if(!_anyMet)W.push(lab+': requires '+_ams.stats.join(' or ')+' '+_ams.val+'+');}
    const ms=ar.minStats||{};for(const [_ab,_mn] of Object.entries(ms)){if((st[_ab]||10)<_mn)W.push(lab+': requires '+_ab+' '+_mn+'+');}
    if(ar.prereqNote){
      // Auto-check Spellcasting Foundation
      if(/Foundation/i.test(ar.prereqNote)){
        const _hasFound=(b.traditions||[]).some(function(t){
          return t&&t.disciplines&&t.disciplines.some(function(d){return d&&d.name&&d.name!=='(none)';});
        });
        if(!_hasFound)W.push(lab+': requires a Spellcasting Foundation (buy one in §9 Spellcasting)');
      }else{W.push(lab+': requires '+ar.prereqNote+' (DM check)');}
    }}
  add("Arts & Techniques",artAP);addItems("Arts & Techniques",_AI);
  // weapon proficiency
  const _pg=profGrants(b,_ownedFeatSet,_blockedFeat,_blockedArt);   // owned flags + feature grants (Warden/Protector); the grandfathered legacy grant is NOT in .priced
  const wp=_pg.priced.weaponProf; let wpAP=0;
  if(wp.simple)wpAP+=DATA.weaponProf.simple;
  if(wp.allMartial){wpAP+=DATA.weaponProf.allMartial; if(!wp.simple)W.push("All-martial proficiency needs Simple first");}
  else if(wp.martial){wpAP+=wp.martial*DATA.weaponProf.oneMartial; if(!wp.simple)W.push("Martial weapon proficiency needs Simple first");}
  if(wp.improvised&&!_pg.free.weaponProf.improvised)wpAP+=3;   // v74: Improvised weapons, flat 3 AP, stand-alone — free when an art (Tavern Brawler, v0.390) hands it out
  add("Weapon proficiency",wpAP);
  // weapon masteries (need proficiency in general)
  const mast=(b.masteries||[]); add("Weapon masteries",DATA.mastery[mast.length]||0);
  if(mast.length>0 && !(wp.simple||wp.martial||wp.allMartial)) W.push("Weapon masteries need any weapon proficiency first (Simple is enough)");
  // armour climb (force prerequisites)
  const arm=_pg.priced.armour; let armAP=0; const A=DATA.armourClimb;
  const wantHeavy=arm.heavy, wantMed=arm.medium||arm.heavy, wantLight=arm.light||arm.medium||arm.heavy;
  if(wantLight)armAP+=A.light; if(wantMed)armAP+=A.medium; if(wantHeavy)armAP+=A.heavy; if(arm.shield)armAP+=A.shield;
  add("Armour proficiency",armAP);
  // heritage
  add("Heritage pack",DATA.pack[b.species]||0);
  if(b.species2 && b.species2!=="(none)") add("2nd origin species (x2 pack)",2*(DATA.pack[b.species2]||0));
  // Race-defining traits are T1 at creation (origin/cross per Appendix B). Once creation pricing is
  // LOCKED for a given purchase (D-GH31: an explicit creationLocked event, or cumulative spend past
  // DATA.level1AP, whichever came first in the LOG as of that purchase — see _replay), an own-race
  // non-pack trait re-prices at the Master Cost Table cell for your CURRENT Tier × the trait's Band
  // (guide §10: "always hard to grow into your heritage late"). Pack basics & cross-race keep creation
  // price regardless.
  //
  // D-GH34: compute() supports TWO build formats for this decision, by design, not as a temporary shim
  // — an engine change that introduces state derived only from replaying a LOG must either stay
  // compatible with callers that construct builds independently of that replay, or explicitly define
  // the compatibility boundary; this is that boundary:
  //   - Replay-derived builds (folded via this engine's own foldBuild()/_replay()) carry a real
  //     per-trait b._raceTraitLocked[label] entry (true OR false) for every trait they own. That value
  //     is used directly whichever it is — a present-but-false entry means "genuinely not locked, this
  //     purchase happened before any trigger," not "unknown, fall back."
  //   - Legacy/independently-constructed builds (e.g. a tool with its own hand-copied local fold that
  //     never calls this engine's _replay() — Live Sheet and DM Console, as of this writing) have NO
  //     entry for a given trait at all. Presence, not truthiness, is the signal: missing entirely means
  //     fall back to the whole-build b.inPlay flag, which baseBuild() still sets true unconditionally —
  //     restoring this mechanism's pre-D-GH31 behavior for any caller that doesn't (yet) go through real
  //     LOG replay, rather than silently defaulting every such trait to "unlocked."
  // feat/warn-missing-data-refs: several loops below silently `continue` past a saved reference (racial
  // trait/boon/drawback/art/feature/subAbility/subSpellBundle) that no longer exists in DATA — e.g. a
  // trait/feature renamed or retired from the rules. The character keeps the stale label but gets zero
  // cost/effect from it with nothing telling anyone why. Fixed additively: each PRIMARY pricing loop that
  // hits this case now pushes a warning naming the missing reference; existing skip/zero-fallback pricing
  // behavior is unchanged. Several of these categories are ALSO iterated by a SECONDARY loop further down
  // (e.g. racialTraits' cross-species/reqRace checks at line ~348, features' prereq chain at line ~398) —
  // those secondary loops deliberately do NOT also warn, to avoid pushing the same "missing reference"
  // warning two or three times for one stale label; the primary pricing loop is the single canonical
  // checkpoint for "does this reference still exist in DATA."
  let racAP=0;const _SI=[];for(const lab of (b.racialTraits||[])){const r=DATA.racial[lab];if(!r){W.push((lab.split(": ")[1]||lab)+" is no longer in the rules data — no cost/effect applied");continue;}const isO=(r.race===b.species||r.race===b.species2);
    const _hasLockEntry=!!(b._raceTraitLocked&&Object.prototype.hasOwnProperty.call(b._raceTraitLocked,lab));
    const _locked=_hasLockEntry?!!b._raceTraitLocked[lab]:!!b.inPlay;
    // In-pack traits carry their real MASTER[tier][band] origin price (v0.344) so that moving a
    // trait in or out of a heritage pack never silently makes it free — but the pack itself is what
    // grants them, so the origin race pays 0 here rather than paying twice. Cross-race buyers still
    // pay `cross` via the branches below.
    // Guide §10: "other-race traits may be taken only at character creation. Once play begins, you can
    // no longer add a different race's abilities." A cross-species trait whose purchase was made while
    // locked is a hard error. Its own stamp decides; a trait with no stamp (the candidate a purchase
    // check prices) is judged by the build's lock state after the whole log. NOT the b.inPlay fallback
    // used for own-race pricing above: baseBuild() sets that true unconditionally, which would refuse
    // every cross-species trait at creation for a build that never went through _replay().
    if(!isO && (_hasLockEntry?!!b._raceTraitLocked[lab]:!!b._creationLocked))
      W.push("⛔ "+(lab.split(": ")[1]||lab)+": traits from another species can only be taken at character creation");
    let _rc; if(_locked && isO && !r.pack){const _tt=Math.min(7,Math.max(r.tier||1,tier));const _row=DATA.MASTER[_tt];if(r.band==null){_rc=r.origin;}else{_rc=(_row&&_row[r.band])??r.origin;}} else if(isO){_rc=r.pack?0:r.origin;} else if(r.cross==null){W.push((lab.split(": ")[1]||lab)+" is origin-race only — it can't be taken cross-race.");continue;} else {_rc=r.cross;}
    racAP+=_rc;_SI.push([lab,_rc]);}
  add("Species traits",racAP,_SI.length>0);addItems("Species traits",_SI);
  // §10 cross-species T2+ rule: traits above T1 can only be purchased by the origin species
  for(const lab of (b.racialTraits||[])){const r=DATA.racial[lab];if(!r)continue;const isO=(r.race===b.species||r.race===b.species2);if(!isO&&(r.tier||1)>1)W.push((lab.split(': ')[1]||lab)+': only Tier 1 traits are available cross-species');}{var _rtSet=new Set(b.racialTraits||[]);var _ownsR=function(nm){if(_rtSet.has(nm))return true;var _r=DATA.racial[nm];return !!(_r&&_r.pack&&(_r.race===b.species||_r.race===b.species2));};for(const lab of (b.racialTraits||[])){const r=DATA.racial[lab];if(!r)continue;var _sn=(lab.split(": ")[1]||lab);if(r.reqRace&&!_ownsR(r.reqRace))W.push("⛔ "+_sn+" requires "+((r.reqRace.split(": ")[1])||r.reqRace));if(r.minHD&&hd<r.minHD)W.push("⛔ "+_sn+" needs "+r.minHD+" Hit Dice (level "+r.minHD+")");var _spN=speedTraitAddsNothing(b,lab);if(_spN)W.push(_sn+" adds nothing: this character already moves "+_spN+" ft");}}
  // §10 lineage spell-likes: cap-exempt cantrips + half-price 1/long-rest spells (Appendix B prices)
  {const _lin=(DATA.lineageSpells&&DATA.lineageSpells[b.lineage])||[]; let _rs=0;
   for(const nm of (b.racialSpells||[])){const s=_lin.find(x=>x[0]===nm); if(!s){W.push(nm+" is no longer in the rules data — no cost/effect applied");continue;} _rs+=s[1];
     {const need=lineageSpellHD(s); if(hd<need) W.push("Lineage spell "+nm+" needs "+need+" Hit Dice");}}
   add("Lineage spell-likes",_rs);}
  // class access — unlock cost is 7 × classes already owned (origin + any 2nd origin counted first)
  const has2nd=(b.originClass2 && b.originClass2!=="(none)");
  const ownedBefore=1+(has2nd?1:0);
  const _xc=((b.unlockedClasses||[]).filter(c=>c!==b.originClass&&c!==b.originClass2).length)||(b.extraClasses||0);const _uStart=ownedBefore-1,_uEnd=_uStart+_xc;
  // v0.352: FLAT 8 AP per unlocked class, and the table is read with a CLAMP, not `|| 0`.
  //
  // Both halves fix real defects. The old ladder was 7 x classes-already-owned — [0,7,21,42,70] — which
  // §11 described as mirroring how subclasses are bought, while the guide's actual subclass rule is
  // "a flat 15 AP to open, however many you already have". The engine escalated where the published
  // parallel is deliberately flat. Flat also fits §1's pitch — cross-class is meant to be "just a
  // shopping list, not a multiclass puzzle" — and a price that depends on what you already own is a
  // puzzle. See D-GH-2026-08-18-flat-class-unlock.
  //
  // The `|| 0` it replaces turned "index past the end of the table" into "free": with only five rungs
  // for twelve classes, unlocking a FIFTH class refunded the 70 AP paid for the first four, and with a
  // second origin class the line went negative. A clamp under-charges at worst; `|| 0` paid the player.
  const _cum=i=>DATA.unlockCum[Math.min(Math.max(i,0),DATA.unlockCum.length-1)];
  const unlockAP=_cum(_uEnd)-_cum(_uStart);
  add("Class unlocks",unlockAP);
  // v0.351 (AY2): 14 -> 18. At 14 a second origin paid for itself after SIX features, which put it
  // inside what almost anyone takes, so it read as a default pick rather than a two-class concept.
  // 18 moves the break-even to eight. It is also deliberately above the 14 AP drawback allowance:
  // at 14 the two numbers matched exactly, so two drawbacks funded a whole second origin class for
  // nothing and raised no warning at all. A second origin still carries its own hidden cost — it
  // shifts you up the unlock ladder, so every later unlock costs 7/14/21 more.
  // Price lives in DATA so the tools can LABEL it without hardcoding a second copy. CharGen's own
  // picker hint said "+14 AP" for six days after this rose 14 -> 18 (D-GH-2026-08-18-drawback-cap-
  // and-second-origin), quoting a player one price and charging another.
  if(has2nd) add("2nd origin class",DATA.secondOriginAP);
  // §14 Martially Bound: choose one class; −1 AP (floor 1) on every non-spell purchase that class trains you in — its class features (feature loop) AND its
  // subclass abilities (subclass loop) — stacks with origin. +2 AP gain. ONE rule, _mbAdj() below, used by both loops so the two purchase doors cannot disagree. Exception: an item flagged noMB (Fighting Styles) is priced flat; every caller MUST pass the item.
  const mbClass=(b.martiallyBound && b.martiallyBound!=="(none)")?b.martiallyBound:null;
  const _mbAdj=(cls,c,item)=>(mbClass&&cls===mbClass&&!(item&&item.noMB))?Math.max(1,c-1):c;   // the Martially Bound discount: 1 AP less, floor 1, only for the bound class; an item flagged noMB (Fighting Styles, "priced flat regardless of class", Players Guide §14) is never discounted
  // Membership-only view of unlockedClasses, built once and shared by the features / subclass-ability /
  // tradition / discipline loops below — each previously re-scanned the array with indexOf per iteration.
  // Used for lookups ONLY: b.unlockedClasses itself is untouched, so any order-dependent read is unaffected.
  const _unlkSet=new Set(b.unlockedClasses||[]);
  // v3 (owner-directed, D-2026-08-19-premium-autogrowth-to-stepped): prerequisite hard block, widened
  // from Warlock-invocation-only to any feature declaring f.prereq. A feature whose prereq isn't owned
  // — or whose prereq is itself blocked (a skipped intermediate step) — is excluded from pricing and
  // ownership entirely below: it costs 0 and is itemized separately under "Blocked purchases" rather
  // than counted as a real purchase. Fixed-point over b.features so a chain of any depth resolves
  // correctly (owning steps 2 and 3 while skipping 1 blocks both, not just the one naming 1 directly).
  // (ownership resolution — _ownedFeatSet / _blockedFeat / _hdBlockedFeat — is computed near the top of
  // compute(), BEFORE any mechanical effect reads b.features. See the block above the ability-score fold.)
  // One ability, two doors (feat/subclass-double-purchase-guard, owner decision P3 2026-10-05): an ability held through BOTH
  // b.features ("Class: Name") and b.subAbilities ("Class|Sub|Name") is one purchase, not two. The copy bought FIRST is the one
  // counted; the later copy costs nothing, grants nothing, raises one "⛔ … duplicate" warning (which purchaseLegality() reads as a
  // hard refusal, so both tools turn the second purchase away) and is listed once under "Blocked purchases". Order comes from
  // b._abilDoor (stamped by MUT). A build handed in WITHOUT it — CharGen's live state, which is read off two independent page
  // lists, or a hand-assembled build — falls back to the FEATURE copy, because that is the order CharGen's save emits its events in
  // (every `feature` event before any `subabil` event): the live view and the saved-then-reloaded log must agree about which copy
  // counts, or Save + Load would silently swap it (pinned by subclass-double-purchase-ci.mjs).
  const _dupFeat=new Set(), _dupSub=new Set(), _dupSubKey={}, _dupSubSeen=new Set();
  // Why the SUBCLASS door will not count this ability right now ([] = it will): Hit Dice first, then prerequisites — the same two gates,
  // in the same order and wording, that the feature loop applies, so a purchase failing both says so (feat/subability-prereq). A
  // prerequisite is a feature label, so it is read from _ownedFeatSet/_blockedFeat exactly as the feature loop reads it.
  const _subWhy=a=>{const why=[];const _n=requiredHD(a);
    if(hd<_n)why.push("needs "+_n+" Hit Dice "+(_n>((DATA.tierHD||{})[a.tier]||1)?"(level gate)":"(T"+a.tier+")"));
    const miss=(a.prereq||[]).filter(function(r){return !_ownedFeatSet.has(r)||_blockedFeat.has(r);});
    if(miss.length)why.push("requires "+(miss[0].split(": ")[1]||miss[0])+" first");
    return why;};
  {const _byId={};for(const _k of (b.subAbilities||[])){const _a=DATA.subAbilMap[_k];if(_a&&!_byId[_subIdent(_a)])_byId[_subIdent(_a)]=_k;}
   for(const _id in _byId){if(!_ownedFeatSet.has(_id))continue;
     _dupSubKey[_id]=_byId[_id];
     if(((b._abilDoor||{})[_id]||'f')==='s')_dupFeat.add(_id);else _dupSub.add(_byId[_id]);}}
  // features — non-stepped: buy once. Stepped (rep): each re-buy is the next tier up.
  let featAP=0; const fcount={}; const _FI=[];
  for(const _lab0 of (b.features||[])){const lab=FEAT_ALIAS(_lab0);const f=DATA.features[lab];if(!f){W.push((lab.split(": ")[1]||lab)+" is no longer in the rules data — no cost/effect applied");continue;}
    fcount[lab]=(fcount[lab]||0)+1; const n=fcount[lab];
    if(!f.rep && n>1){W.push((lab.split(": ")[1]||lab)+": already bought — can only be taken once (not a stepped feature)");continue;}
    let origin,cross,stick;
    if(f.rep){const tier=Math.min(7,f.tier+n-1);stick=DATA.MASTER[tier][f.band];origin=Math.max(1,stick-(tier-1));cross=stick+tier;}
    else {origin=f.origin;cross=f.cross;stick=Math.max(1,f.cross-f.tier);}
    const isO=(f.cls===b.originClass||f.cls===b.originClass2);const isUnlk=!isO&&_unlkSet.has(f.cls);let c=isO?origin:(isUnlk?stick:cross);
    c=_mbAdj(f.cls,c,f);if(lab==="Sorcerer: Metamagic")c=2*n;if(f.free)c=0;   // f.free: no price of its own (Warden/Protector — their proficiencies are charged by the proficiency lines); keeps a cross-class or Martially Bound buyer from paying the floor of 1   // Martially Bound discount (floor 1); Metamagic Steep ladder (option N=2N) v0.314
    if(_dupFeat.has(lab)){
      // The later copy of an ability whose subclass copy was bought first. If the counted (subclass) copy is itself Hit-Dice-blocked
      // its own line already stands for this ability, so the duplicate is not listed a second time (or its price counted twice).
      const _ka=DATA.subAbilMap[_dupSubKey[lab]];
      W.push("⛔ "+(lab.split(": ")[1]||lab)+" — duplicate: already owned as a "+_ka.sub+" subclass ability, bought first (this copy is not counted)");
      if(!_subWhy(_ka).length){blockedAP+=c;_BLI.push([lab,c]);}
      continue;
    }
    if(_blockedFeat.has(lab)){
      // Report every DIRECT cause on the item itself, HD first, so a purchase failing both gates says so
      // instead of hiding one behind the other. A pure-prereq block keeps its exact pre-existing wording
      // — the four prereq regression fixtures assert that string, and it must stay the thing they prove.
      const _missing=(f.prereq||[]).filter(function(req){return !_ownedFeatSet.has(req)||_blockedFeat.has(req);});
      const _reqLab=_missing[0]?(_missing[0].split(": ")[1]||_missing[0]):"an earlier step";
      const _why=[];
      if(_hdBlockedFeat.has(lab)){const _n=requiredHD(f);
        // Name the constraint that actually binds. When a per-item lvl/hd floor exceeds the tier's
        // requirement, "(T5)" would tell the player a T5 ability needs 12 HD — false for every other
        // T5 ability in the game, and it hides the real reason.
        _why.push("needs "+_n+" Hit Dice "+(_n>((DATA.tierHD||{})[f.tier]||1)?"(level gate)":"(T"+f.tier+")"));}
      if(_missing.length||!_why.length) _why.push("requires "+_reqLab+" first");
      W.push("⛔ "+(lab.split(": ")[1]||lab)+" — blocked: "+_why.join(" & ")+" (not counted, not owned)");
      blockedAP+=c;_BLI.push([lab,c]);continue;
    }
    featAP+=c;_FI.push([lab+(f.rep&&n>1?" (step "+n+")":""),c]);}
  add("Class features",featAP);addItems("Class features",_FI);
  // "Blocked purchases" is emitted AFTER the subclass-ability loop below, not here: all 192 subclass
  // abilities are mirrored into DATA.features and are buyable through either collection, so both loops
  // feed one shared blockedAP/_BLI and one ledger line. Gating only this loop would guard one of two
  // identical doors — the precise failure that got the v0.353 §11 access gate removed.
  {var _invN=(b.features||[]).filter(function(l){var f=DATA.features[FEAT_ALIAS(l)];return f&&f.inv&&!_blockedFeat.has(FEAT_ALIAS(l));}).length;var _bs=0;for(var _i=0;_i<_invN;_i++)_bs+=Math.min(20,Math.floor(_i/2));if(_bs>0)add("Invocation breadth surcharge",_bs);}{var _ea=(b.features||[]).filter(function(l){return /: Extra Attack$/.test(l);}).length+((b.features||[]).indexOf("Warlock: Thirsting Blade")>=0?1:0)+(b.subAbilities||[]).filter(function(k){return /\|Extra Attack$/.test(k);}).length;if(_ea>=2)W.push("Extra Attack / Thirsting Blade gained "+_ea+" times — a 2nd attack doesn't stack; the duplicates add no benefit (keep one).");}
  // v0.084: Eldritch Invocations are locked behind the Warlock discipline
  {const _hasWL=(b.traditions||[]).some(function(t){return (t.disciplines||[]).some(function(d){return d&&d.name==="Warlock";});});
   if(!_hasWL)(b.features||[]).forEach(function(lab){var f=DATA.features[lab];if(f&&f.inv)W.push("⛔ "+(lab.split(": ")[1]||lab)+": Eldritch Invocation requires the Warlock discipline (open Arcane › Warlock)");});}
  // v0.203: elevated Warlock-level gates for invocations. NO LONGER PURELY ADVISORY as of
  // D-GH-2026-08-27-feature-hd-gate: requiredHD() folds `lvl` in as a floor, so an invocation above its
  // level gate is now HARD-blocked by the loop above (0 AP, not owned) and this line is the second,
  // explanatory half of the same verdict — it names the Warlock-level cause that the blocked warning
  // reports only as a number. Kept deliberately rather than deduped: dropping it would leave the player
  // told "needs 12 Hit Dice (level gate)" with nothing saying WHICH level gate. See CG-049.
  {(b.features||[]).forEach(function(lab){var f=DATA.features[lab];if(!f||!f.inv)return;
    if(f.lvl&&(b.hd||0)<f.lvl)W.push("⛔ "+(lab.split(": ")[1]||lab)+" requires Warlock level "+f.lvl);});}
  // v0.087: chassis gates — a feature with needsDisc requires that Discipline founded (e.g. Metamagic→Sorcerer)
  {const _ds=new Set();(b.traditions||[]).forEach(function(t){(t.disciplines||[]).forEach(function(d){if(d&&d.name)_ds.add(d.name);});});
   (b.features||[]).forEach(function(lab){var f=DATA.features[lab];if(f&&f.needsDisc&&!_ds.has(f.needsDisc))W.push("⛔ "+(lab.split(": ")[1]||lab)+" requires the "+f.needsDisc+" Discipline (found it in Spellcasting)");});}
  // v0.088: resource gates — ki/sorcery-using abilities require >=1 of the resource
  // fix/engine-pricing-edge-cases (2026-08-22): clamp matches the pricing lookup below — an unclamped
  // index past kiCum's end used to read undefined||0, so a character who owns MANY ki points past the
  // table boundary would incorrectly show "0 ki" here and warn that a Ki-using feature needs ki bought
  // first, despite having plenty.
  {const _kiTot=(DATA.kiCum&&DATA.kiCum[Math.min(b.ki||0,DATA.kiCum.length-1)])||0;
   if(_kiTot<1)(b.features||[]).forEach(function(lab){var f=DATA.features[lab];if(f&&f.needsKi)W.push("⛔ "+(lab.split(": ")[1]||lab)+" requires at least 1 Ki / Focus point (buy Ki points first)");});
   else if(!(b.features||[]).some(function(lab){var f=DATA.features[lab];return f&&f.needsKi;}))W.push("You have "+_kiTot+" Ki / Focus point"+(_kiTot>1?"s":"")+" but no Ki-using ability yet — buy a Ki feature, or refund the points if you won't use them.");}
  {const _hasSorc=(b.traditions||[]).some(function(t){return (t.disciplines||[]).some(function(d){return d&&d.name==="Sorcerer";});});
   const _spTot=(b.sorcery||0);
   if(_spTot<1)(b.features||[]).forEach(function(lab){var f=DATA.features[lab];if(f&&f.needsSorc)W.push("⛔ "+(lab.split(": ")[1]||lab)+" requires at least 1 sorcery point (buy sorcery points first)");});}
  // §5/§11 Ki (Focus) & Sorcery points — gentle ladder, no Hit-Dice gate. fix/engine-pricing-edge-cases
  // (2026-08-22): both tables still END (25/21 entries) despite being uncapped-by-design — an unclamped
  // index past either one fell through `|| 0`, going FREE, and because neither is in Live Sheet's
  // _CTX_PRICERS special-case list, the purchase that crossed the boundary priced as a REFUND (a
  // whole-build compute() delta going negative). Reachable purely by clicking Live Sheet's buy buttons
  // repeatedly, no HD gate on either track to stop long high-level play from reaching it. Clamp the
  // index, same pattern as unlockCum/attune above.
  const ki=b.ki||0; add("Ki / Focus points",(DATA.kiCum&&DATA.kiCum[Math.min(ki,DATA.kiCum.length-1)])||0);  // v0.172: bands-of-4 ladder
  const sorcery=(b.sorcery||0);  // hard block: extra sorcery requires T2
  // v0.172: base pool (= Hit Dice) is FREE with the Sorcerer Discipline — b.sorcery = EXTRA points bought
  add("Sorcery points",(DATA.sorcCum&&DATA.sorcCum[Math.min(sorcery,DATA.sorcCum.length-1)])||0);
  if((b.sorcery||0)>0){var _hsd=(b.traditions||[]).some(function(t){return (t.disciplines||[]).some(function(d){return d&&d.name==="Sorcerer";});});if(!_hsd)W.push("⛔ Sorcery points require the Sorcerer discipline (open Arcane › Sorcerer)");else if(hd<2)W.push("⛔ Sorcery points require 2 Hit Dice (T2)");}
  // §14 Martially Bound — taking it grants 2 AP up front (like a drawback); the discount is applied by _mbAdj() in the feature loop and the subclass loop
  if(mbClass) add("Martially Bound (gain)",-2);
  // subclass abilities (à la carte) + unlocks: first subclass per class is free, others 15 AP
  const freeSub=b.freeSub||{}; const subUsed={}; let subAP=0;const _UI=[];
  // What this ability costs this build through the subclass door (origin / unlocked-class / cross-class). One expression, used by the
  // counted, the Hit-Dice-blocked and the duplicate branches below. Martially Bound (owner decision 2026-10-07, feat/martially-bound-subclass-discount):
  // the discount is "1 AP less (floor 1) on every non-spell purchase the bound class trains you in" (Players Guide §14), and a subclass ability is
  // one — so it takes the same -1 the feature loop gives a feature of the bound class, which is also what makes the two purchase doors price one
  // ability identically (before this, the feature door took the -1 and the subclass door did not: 7 AP vs 8 AP for the same ability). Subclass SPELL
  // bundles (b.subSpellBundles) are spells and are priced elsewhere, deliberately outside this discount ("non-spell purchase"); so is the 15 AP
  // "open another subclass" unlock, which the guide does not call a purchase the class trains you in.
  const _subPriceOf=a=>_mbAdj(a.cls,(a.cls===b.originClass||a.cls===b.originClass2)?a.origin:(_unlkSet.has(a.cls)?Math.max(1,a.cross-a.tier):a.cross),a);
  for(const key of (b.subAbilities||[])){const a=DATA.subAbilMap[key];if(!a){W.push((String(key).split("|").pop()||key)+" is no longer in the rules data — no cost/effect applied");continue;}
    const _sLab=(a.cls+" › "+a.sub+": "+a.name);
    if(_dupSub.has(key)){
      // The later copy of an ability whose FEATURE copy was bought first (see the detection block above the feature loop). Not counted,
      // and — like a blocked purchase — it must not open its subclass for the paid-unlock accounting below. Warned about and listed
      // ONCE per key (a key repeated in b.subAbilities is still one duplicate), and not listed at all when the counted feature copy is
      // itself blocked (Hit Dice or a prerequisite: _blockedFeat holds both) — its own line already stands for the ability.
      if(_dupSubSeen.has(key))continue;
      _dupSubSeen.add(key);
      W.push("⛔ "+a.name+" — duplicate: already owned as a "+a.cls+" class feature, bought first (this copy is not counted)");
      if(!_blockedFeat.has(_subIdent(a))){const _dc=_subPriceOf(a);blockedAP+=_dc;_BLI.push([_sLab,_dc]);}
      continue;
    }
    // Same two gates as the feature loop — Hit Dice (requiredHD) and prerequisites — via _subWhy(). Blocked means NOT OWNED, so the
    // subUsed[] marking below is skipped too — a blocked ability must not drag its subclass into the
    // paid-unlock accounting for a purchase that did not happen.
    const _why=_subWhy(a);
    if(_why.length){
      W.push("⛔ "+a.name+" — blocked: "+_why.join(" & ")+" (not counted, not owned)");
      const _bc=_subPriceOf(a);
      blockedAP+=_bc;_BLI.push([_sLab,_bc]);continue;
    }
    (subUsed[a.cls]=subUsed[a.cls]||{})[a.sub]=1;
    const _uc=_subPriceOf(a);subAP+=_uc;_UI.push([_sLab,_uc]);}
  add("Subclass abilities",subAP);addItems("Subclass abilities",_UI);
  // v0.196: a bought expanded-list bundle also opens its subclass for unlock-accounting
  for(const _bk of (b.subSpellBundles||[])){const _p=String(_bk).split("|");if(_p[0]&&_p[1])(subUsed[_p[0]]=subUsed[_p[0]]||{})[_p[1]]=1;}
  let subUnlockAP=0; let subUnlockN=0;
  // feat/free-subclass-bare-pick (owner decision N3, 2026-10-04; Players Guide §13/§14): naming a free subclass is not itself the free part —
  // "opening it is all that's free. Pick it, then buy each piece you want." A pick with nothing bought from it holds no slot, so the first
  // subclass actually USED is the free one (subUsed lists only subclasses with a counted ability or spell bundle).
  for(const cls in subUsed){const used=Object.keys(subUsed[cls]);const free=(freeSub[cls]&&used.indexOf(freeSub[cls])>=0)?freeSub[cls]:used[0];
    for(const sub of used){if(sub!==free){subUnlockAP+=DATA.subUnlock;subUnlockN++;}}}
  {const _vc={};for(const _bk of (b.subSpellBundles||[])){const _p=String(_bk).split("|");if(_p.length>=3){const _k=_p[0]+"|"+_p[1];(_vc[_k]=_vc[_k]||{})[_p[2]]=1;}}for(const _k in _vc){const _x=Object.keys(_vc[_k]).length-1;if(_x>0){subUnlockAP+=_x*DATA.subUnlock;subUnlockN+=_x;}}}
  if(subUnlockAP) add("Subclass unlocks ("+subUnlockN+" × 15)",subUnlockAP);
  // NO §11 ACCESS GATE HERE — removed in v0.353, one version after it was added, and deliberately not
  // replaced. v0.347 warned "⛔ <class>: you cannot build from this class" when a subclass ability or
  // spell bundle came from a class that was neither origin nor unlocked. Four reasons it is gone:
  //   1. Its premise was wrong. §11 blesses the cross-class per-feature route in as many words — "the
  //      per-feature surcharge is cheaper for a single dip" — so it warned against a purchase the
  //      published rules endorse.
  //   2. Three of four cold reviewers said do not gate; two independently noted that PACT prices class
  //      boundaries rather than forbidding them.
  //   3. It contradicted §1's pitch, which v0.352's flat unlock was chosen to honour: cross-class is
  //      "just a shopping list, not a multiclass puzzle".
  //   4. It did not work. All 192 subclass abilities are mirrored into DATA.features, so the identical
  //      purchase through the feature picker cost the same and raised no warning at all. Its only
  //      effect was to scold one of two identical paths.
  // If a gate is ever wanted again, close the mirror first (refactor/subclass-purchase-unify) — a rule
  // that guards one of two doors teaches players the wrong thing about the door it does not guard.
  // See D-GH-2026-08-17-subclass-class-access-gate (Superseded) and D-GH-2026-08-18-flat-class-unlock.
  // v0.196: paid subclass "expanded spell list" bundles — opt-in, one buy = whole bundle
  //   (always-prepared bonus spells + free cap-exempt cantrips are granted in eligibleSpells, gated on purchase).
  for(const _bk of (b.subSpellBundles||[])){const _p=String(_bk).split("|");const _sc=(DATA.subclasses[_p[0]]||{})[_p[1]];if(!_sc){W.push((_p[1]||_bk)+" is no longer in the rules data — no cost/effect applied");continue;}const _bn=_sc.spellBundle;if(!_bn)continue;
    // v0.350: bundles now price on the same three tiers as any other subclass ability —
    // origin / unlocked (sticker) / cross-class (sticker + Tier). They used to have only two, so
    // unlocking a class bought a 0 AP reduction on a bundle while saving real AP on that class's
    // abilities. §13's "spell access is free of the class tax" governs the spell ECONOMY — Foundations,
    // Ranks, slots, spells known — where a +Tier surcharge would compound per purchase. It was never
    // meant to exempt one-off spell-GRANTING features: Bard: Magical Secrets, Warlock: Pact of the Tome
    // and Wizard: Signature Spells all carry the full +Tier surcharge, and a bundle is the same shape.
    const _isO=(_p[0]===b.originClass||_p[0]===b.originClass2);
    const _isU=!_isO&&_unlkSet.has(_p[0]);
    add("Spell list — "+_p[1], _isO?_bn.origin:(_isU?(_bn.sticker??_bn.cross):_bn.cross));}
  // spellcasting: per tradition -> per discipline. Casting ability is per discipline (auto by class).
  let mbGain=0; const discInfo=[]; const tradInfo=[]; let primaryMod=0, primaryAb="—", havePrimary=false;
  (b.traditions||[]).forEach((t,ti)=>{
    if(!t||!t.name||t.name==="(none)")return;
    const tag="Trad "+(ti+1)+" "+t.name;
    const discs=(t.disciplines||[]).filter(d=>d&&d.name&&d.name!=="(none)");
    if(discs.length===0){W.push(t.name+": no Discipline chosen — pick one to activate this Tradition (nothing has been purchased for it yet)");return;}
    const hasOrigin=discs.some(d=>d.name===b.originClass||d.name===b.originClass2);
    const hasUnlk=!hasOrigin&&discs.some(d=>_unlkSet.has(d.name));const baseDisc=hasOrigin?1:(hasUnlk?0:-1);
    const foundation=Math.max(1,7-baseDisc); add(tag+" — Foundation",foundation);
    const rank=t.rank||0; const rankCost=rank>0?Math.max(0,(DATA.rankCum[rank-1]||0)-baseDisc*rank):0;
    if(rank>0) add(tag+" — Rank "+rank,rankCost);
    const extraCost=discs.length>1?(DATA.extraDiscCum[Math.min(discs.length-1,3)]||0):0;
    if(extraCost) add(tag+" — extra discipline(s)",extraCost);
    const tsaved=(7-foundation)+(rank>0?((DATA.rankCum[rank-1]||0)-rankCost):0);
    tradInfo.push({index:ti,name:t.name,baseDisc,foundation,rank,rankCost,extraCost,nDisc:discs.length,saved:tsaved});
    discs.forEach(d=>{
      const isO=(d.name===b.originClass||d.name===b.originClass2);
      const _unlk=!isO&&_unlkSet.has(d.name);const dd=(isO?1:(_unlk?0:-1))+(d.bound?1:0);
      const noOrig=d.bound?1:0; let savedOrig=0; const slotCostByLv=[], knownCostByLv=[];
      if(d.bound)mbGain+=2;
      const castAb=DATA.castAbility[d.name]||"INT"; const dmod=mod[castAb]||0;   // auto stat per discipline
      const prepared=DATA.prepared.includes(d.name);
      const bd=[]; let dcost=0;
      const cn=d.cantrips||0;
      if(cn>0){const cc=Math.max(0,(DATA.cantCum[cn]||0)-dd*cn);add(tag+" / "+d.name+" cantrips",cc);bd.push([cn+" cantrip"+(cn>1?"s":""),cc]);dcost+=cc;
        savedOrig+=Math.max(0,(DATA.cantCum[cn]||0)-noOrig*cn)-cc;}
      if(cn>prof+dmod) W.push(d.name+": cantrips "+cn+" over cap (prof + "+castAb+" mod = "+(prof+dmod)+")");if(cn>0&&(DATA.noCantrip||[]).indexOf(d.name)>=0)W.push("⛔ "+d.name+" is a half-caster and cannot learn cantrips — remove them");
      const isWarlock=(d.name==="Warlock");
      // spells known (shared; prepared casters get their list free). Warlock is a known caster, Rank-capped at 5.
      let knownTotal=0; const knownUnits=[];
      for(let Lv=1;Lv<=9;Lv++){
        const nk=(d.known&&d.known[Lv-1])||0;
        const kBase=prepared?0:nk*Math.max(1,DATA.knownUnit[Lv-1]-dd); knownCostByLv[Lv-1]=kBase;
        if(!prepared){const u=Math.max(1,DATA.knownUnit[Lv-1]-dd);for(let q=0;q<nk;q++)knownUnits.push(u);
          if(nk>0)bd.push(["L"+Lv+" known ×"+nk,kBase]);
          savedOrig+=nk*Math.max(1,DATA.knownUnit[Lv-1]-noOrig)-kBase;}
        knownTotal+=nk;
        if(nk>0 && !prepared && (rank<Lv||hd<DATA.hdGate[Lv-1])) W.push(d.name+" L"+Lv+" known: gate not met (need Rank "+Lv+" & "+DATA.hdGate[Lv-1]+" HD)");
        if(nk>0 && isWarlock && Lv>5) W.push("Warlock can't know L"+Lv+" spells (Rank caps at 5 — use Mystic Arcanum for 6th–9th)");
      }
      const knownCap=Math.max(0,dmod+hd);  // v0.172: known casters cap at spellcasting mod + Hit Dice (floored at 0 — a negative dmod+hd is not a negative cap)
      let knownAP=knownUnits.reduce((s,u)=>s+u,0);
      if(!prepared && knownTotal>knownCap){
        // every spell past the cap costs double — surcharge = the cheapest surplus spells (player-favourable)
        knownUnits.sort((a,b)=>a-b); const over=knownTotal-knownCap; let sur=0;for(let i=0;i<over;i++)sur+=knownUnits[i];
        knownAP+=sur; bd.push(["over-cap ×2 surcharge ("+over+" spell"+(over>1?"s":"")+")",sur]);
        W.push(d.name+": "+knownTotal+" spells known over cap ("+knownCap+") — "+over+" surplus charged double");
      }
      if(knownAP) add(tag+" / "+d.name+" spells known",knownAP);
      dcost+=knownAP;
      // spell slots — Warlock pact magic vs standard staircase
      let slotsAP=0,slotTotal=0,pactSlots=0,pactLevel=0,arcAP=0,arcCount=0;
      if(isWarlock){
        pactSlots=Number(d.pactSlots)||0; const pcap=dmod+prof;   // pact slots: all cast at highest level, refresh on short rest
        for(let k=1;k<=pactSlots;k++)slotsAP+=Math.max(1,(3+3*k)-dd);   // Nth pact slot = 3+3N AP
        slotTotal=pactSlots; pactLevel=Math.min(5,rank);
        if(pactSlots>0)bd.push([pactSlots+" pact slot"+(pactSlots>1?"s":"")+" @L"+pactLevel,slotsAP]);
        if(pactSlots>pcap) W.push("Warlock pact slots "+pactSlots+" over cap ("+castAb+" mod + prof = "+pcap+")");
        if(pactSlots>0 && rank<1) W.push("Warlock pact slots need Rank 1+");
        if(rank>5) W.push("Warlock Rank caps at 5 (Mystic Arcanum reaches 6th–9th)");
        if(slotsAP) add(tag+" / Warlock pact slots",slotsAP);
        // Mystic Arcanum (L6–9): one fixed spell each, 1/long rest, HD-gated, up to CHA-mod total
        const arc=d.arcanum||[]; const arcCost=[15,18,21,24];
        for(let i=0;i<4;i++){const L=6+i;const n=Number(arc[i])||0;arcCount+=n;const c=n*arcCost[i];arcAP+=c;
          if(n>0)bd.push(["Arcanum L"+L+" ×"+n,c]);
          if(n>0 && hd<DATA.hdGate[L-1]) W.push("Mystic Arcanum L"+L+" needs "+DATA.hdGate[L-1]+" Hit Dice");}
        if(arcCount>dmod) W.push("Mystic Arcanum count "+arcCount+" over cap ("+castAb+" mod "+dmod+")");
        if(arcAP) add(tag+" / Mystic Arcanum",arcAP);
        dcost+=slotsAP+arcAP;
        if(pactSlots>0 && knownTotal===0) W.push("Warlock: pact slots bought but no spells known");
      } else {
        let prevSlots=99;
        for(let Lv=1;Lv<=9;Lv++){
          const ns=(d.slots&&d.slots[Lv-1])||0;
          const sc=ns*Math.max(1,DATA.slotSticker[Lv-1]-dd); slotsAP+=sc; slotTotal+=ns;
          slotCostByLv[Lv-1]=sc; savedOrig+=ns*Math.max(1,DATA.slotSticker[Lv-1]-noOrig)-sc;
          if(ns>0)bd.push(["L"+Lv+" slots ×"+ns,sc]);
          if(ns>0 && (rank<Lv||hd<DATA.hdGate[Lv-1])) W.push(d.name+" L"+Lv+": gate not met (need Rank "+Lv+" & "+DATA.hdGate[Lv-1]+" HD)");
          if(ns>dmod) W.push(d.name+" L"+Lv+": slots "+ns+" exceed cap ("+castAb+" mod "+dmod+")");
          if(ns>prevSlots) W.push(d.name+" L"+Lv+": slots can't exceed the next-lower level ("+prevSlots+")");
          prevSlots=ns;
        }
        if(slotsAP) add(tag+" / "+d.name+" slots",slotsAP);
        dcost+=slotsAP;
        if(!prepared && slotTotal>0 && knownTotal===0) W.push(d.name+": spell slots bought but no spells known — buy spells to cast them");
      }
      if(d.bound){bd.push(["Magically Bound (gain)",-2]);dcost-=2;}
      discInfo.push({tradIndex:ti,name:d.name,castAb,castMod:dmod,dd,prepared,saveDC:8+prof+dmod,spellAtk:prof+dmod,
        cost:dcost,breakdown:bd,cantripCap:prof+dmod,bound:!!d.bound,isOrigin:isO,savedOrig:savedOrig,slotCostByLv,knownCostByLv,
        isWarlock,pactSlots,pactLevel,pactCap:dmod+prof,arcCount,arcCap:dmod});
      if(!havePrimary||isO){primaryMod=dmod;primaryAb=castAb;havePrimary=true;}
    });
  });
  if(mbGain) add("Magically Bound (gain)",-mbGain);
  // no-Foundation cantrips (#10): Wizard-list cantrips with INT — always available, even alongside a Tradition
  const hasCaster=discInfo.length>0;
  const dabbler=(b.dabblerCantrips||0);
  if(dabbler>0){add("Cantrips (Wizard list, no Foundation)",DATA.cantCum[dabbler]||0);
    if(dabbler>prof+mod.INT) W.push("Cantrips "+dabbler+" over cap (prof + INT mod = "+(prof+mod.INT)+")");}
  // innate single-spells (§12): any one spell as a stand-alone casting, 3× slot cost, 1/long rest, no discount, HD-gated
  let innateAP=0; const innate=b.innate||[];
  for(let L=1;L<=9;L++){const n=Number(innate[L-1])||0; if(n>0){innateAP+=n*(DATA.innate5x[L-1]||0);
    if(hd<DATA.hdGate[L-1]) W.push("Innate L"+L+" spell needs "+DATA.hdGate[L-1]+" Hit Dice");}}
  if(innateAP) add("Innate spells (3×, 1/rest)",innateAP);
  // summary casting stat (#9): caster -> primary discipline; cantrip-only -> INT; else none
  let castMod,castAb,hasDC;
  if(hasCaster){castMod=primaryMod;castAb=primaryAb;hasDC=true;}
  else if(dabbler>0){castMod=mod.INT;castAb="INT";hasDC=true;}
  else {castMod=0;castAb="—";hasDC=false;}
  // boons (§14): flat AP priced like features, gated by Hit Dice. DM house-rules (b.houseRules) may
  // add custom boons/drawbacks or override their AP; those overrides win over the printed values.
  const HR=b.houseRules||{}; const HRb=HR.boons||{}; const HRd=HR.draws||{};
  // Epic boons escalate (feat/epic-boon-escalating-price, owner pick S1): the Nth printed epic boon a character holds, in the order
  // bought, costs DATA.epicBoonSteps[N-1] (the last step repeats), so nobody buys all twelve cheaply. A blocked boon is not counted;
  // a DM house-rules re-price of the boon wins over the step; only printed epic boons count (a DM custom boon never does).
  let boonAP=0,_epicN=0;const _BI=[];for(const lab of (b.boons||[])){const bo=HRb[lab]||DATA.boons[lab];if(!bo){W.push(lab+" is no longer in the rules data — no cost/effect applied");continue;}let _bc=_fin(bo.ap);
    const _isEpic=!!(DATA.boons[lab]&&DATA.boons[lab].epic)&&!_blockedBoon.has(lab);
    if(_isEpic){const _st=DATA.epicBoonSteps||[];if(!HRb[lab]&&_st.length)_bc=_fin(_st[Math.min(_epicN,_st.length-1)]);_epicN++;}
    if(_blockedBoon.has(lab)){W.push('⛔ '+lab+' — blocked: needs '+(_prereqBlockedBoon.has(lab)?_boonPrereq(lab,bo).filter(function(r){return !_ownedBoonSet.has(r)||_blockedBoon.has(r);}).join(' & '):(Number(bo.hd)||1)+' Hit Dice')+' (not counted, not owned)');blockedAP+=_bc;_BLI.push([lab,_bc]);continue;}
    boonAP+=_bc;_BI.push([lab,_bc]);
    const _bms=bo.minStats||{};for(const [_ba,_bm] of Object.entries(_bms)){if((st[_ba]||10)<_bm) W.push(lab+': boon requires '+_ba+' '+_bm+'+');}
    const _bbmsa=bo.minStatsAny;if(_bbmsa&&_bbmsa.stats){const _banyMet=_bbmsa.stats.some(function(_bba){return (st[_bba]||10)>=_bbmsa.val;});if(!_banyMet)W.push(lab+': boon requires '+_bbmsa.stats.join(' or ')+' '+_bbmsa.val+'+');} }
  add("Boons",boonAP);addItems("Boons",_BI);
  addDisplay("Blocked purchases",blockedAP,_BLI.length>0);addItems("Blocked purchases",_BLI);
  // Extra Battle Master maneuvers: an escalating rung — base + step*n for the nth extra purchase, so
  // three cost 4+5+6. Priced HERE as of D-GH-2026-08-06-maneuver-afford-gate (which supersedes its own
  // first answer) so that the affordability gate, the ledger and repriceDraft() all agree on one number.
  // Before this, compute() charged nothing for maneuverBuys: the Live Sheet needed a pricing escape for
  // its gate to work at all, the ledger could not explain the spend, and repriceDraft() rewrote the
  // frozen cost to 0 while keeping the maneuvers — handing the AP back on a CharGen round-trip.
  {const _mv=b.maneuverBuys||0;
   if(_mv>0){const _mb=DATA.maneuverBuy||{base:4,step:1},_mbB=+_mb.base||0,_mbS=+_mb.step||0;
     add("Extra maneuvers",_mv*_mbB+_mbS*(_mv*(_mv-1)/2));}}
  // v0.086: DM "Tasha" house-rule — bar abilities sourced from Tasha (flagged tasha:true). Default allowed; warns only when explicitly barred.
  {const _da=(b.houseRules&&b.houseRules.dmAllows)||{};
   // In a CAMPAIGN the Tasha call is the DM's table-wide setting, and turning a call off never removes what a
   // character already owns (owner decision, D-GH-2026-10-13-campaign-house-rules), so an owned item gets an
   // explanation, not a ⛔. A NEW purchase is still refused: purchaseLegality() blocks any warning the purchase
   // newly raises that is not on SOFT_WARN, and re-labels this one with a ⛔ for the refusal (see _HR_TASHA_CAMP).
   if(_da.tasha===false){const _tb=(coll,owned)=>{(owned||[]).forEach(k=>{const it=coll[k];if(it&&it.noncore)W.push(_hrc?(String(k).split(": ")[1]||k)+_HR_TASHA_CAMP_TXT:"⛔ "+(String(k).split(": ")[1]||k)+": non-core (DM-gated) ability barred by DM house rules");});};
     _tb(DATA.features,b.features);_tb(DATA.boons,b.boons);_tb(DATA.arts,b.arts);}}
  // drawbacks
  // §14: drawbacks grant AP, capped at DATA.drawbackCap (12, the figure the Players Guide states).
  // The cap is ENFORCED when a campaign passes opts.drawbackCap and ADVISORY otherwise — see the
  // add() call below for why the two differ. The default lives in DATA so the engine, both tools
  // and the guide quote one number; it used to be a bare 14 hardcoded here, which disagreed with
  // the guide's 12 while the code enforced neither.
  // Skip unknowns, as all five sibling itemised loops do (:247 :275 :312 :441). Behaviour-identical for
  // the total (an unknown scores v=0) and for warnings (drawbackMaxStats[unknown] is {}), but it stops a
  // drawback retired from the rules rendering a phantom "<name> 0" row, and stops an all-unknown list
  // producing an itemize key with no matching ledger line (add() suppresses a zero line).
  // A drawback whose penalty can only land on a caster is worth nothing to a character who casts no
  // spells: Mana Leak (disadvantage on concentration) is pure free AP for a Fighter, and pricing cannot
  // fix that because one number has to serve both. DATA.drawbackReq gates them instead, keyed by
  // drawback so the next caster-only or class-only entry is DATA, not code. Same ⛔ HARD-violation
  // marker as the stat caps below and as reqRace/minHD.
  // Same predicate the Arts Foundation check above uses (:266) — a placeholder discipline card left on
  // its default '(none)' select is a zero-AP action CharGen's own UI labels "nothing purchased for this
  // slot yet", so it must not count as having a Foundation. An earlier version of this check used
  // `(t.disciplines||[]).length`, which a bare placeholder object satisfies with no name at all.
  const _hasDisc=(b.traditions||[]).some(function(t){return t&&(t.disciplines||[]).some(function(d){return d&&d.name&&d.name!=='(none)';});});
  // b._imposedDrawbackIdx (stamped by _replay) = positions in b.drawbacks that a DM imposed. Positional,
  // not by name, so a player-taken Peg Leg and an imposed one on the same character are told apart.
  const _impIdx=new Set(b._imposedDrawbackIdx||[]);let _dIdx=-1;
  // ONE grant per drawback name (PR #654 round-2 review, F1): no drawback can be held twice at once — CharGen's picker is a
  // checkbox, the Live Sheet lists an owned one as "Active drawback" rather than for sale, and a bought-off copy has left the
  // fold before a retake. A log that nevertheless holds two open player copies (hand-written) earned AP for each; now the
  // second copy is listed at 0. The server ledger (pact_ap_ledger_split) applies the same rule. Imposed copies grant 0 anyway
  // and do not use up the name.
  const _grantedNames=new Set();
  let drawGain=0;const _DI=[];for(const lab of (b.drawbacks||[])){_dIdx++;if(!HRd[lab]&&DATA.drawbacks[lab]===undefined){W.push(lab+" is no longer in the rules data — no cost/effect applied");continue;}const v=_drawVal(HRd,lab);
    if(!_impIdx.has(_dIdx)&&_grantedNames.has(lab)){_DI.push([lab+' (held twice — counted once)',0]);continue;}
    if(!_impIdx.has(_dIdx))_grantedNames.add(lab);
    // A DM-IMPOSED drawback grants NOTHING (fix/imposed-drawbacks-grant-no-ap). It was recorded at cost 0, so
    // economy().drawbackEarned already says 0 — but this loop derives the grant from the drawback NAMES, which
    // cannot tell imposed from chosen, so it credited the table value anyway: with four imposed drawbacks
    // (Peg Leg 4, Lame 3, Old Wound 3, One-Eyed 4 — fixture EV-025) compute().remaining read 93 against a true
    // 79 and warned "Drawbacks grant 14 AP". The marker is the one
    // _replay() stamps (b._imposedDrawbackIdx, same dmEdit && cost>=0 rule the stat-cap exemption uses). The row
    // is still listed — at 0 and labelled — so a DM can see which penalties they have imposed.
    const _imp=_impIdx.has(_dIdx);drawGain+=_imp?0:v;_DI.push([_imp?lab+' (DM imposed)':lab,_imp?0:-v]);
    // ⛔ = a HARD rules violation, the same marker reqRace/minHD use. Owner's ruling 2026-08-19: a stat
    // cap is enforced in BOTH directions — you may not take a capped drawback above the cap, and you may
    // not raise the score past it while holding one ("your score can never exceed 12"). Without the
    // second half the drawback is a loan: take Frail at CON 10, keep the AP, buy CON to 16.
    // The Live Sheet's buy() already blocks anything not matched by SOFT_WARN, so both directions were
    // already refused there; the marker makes the intent explicit and lets CharGen classify it too.
    // A DM-IMPOSED drawback is exempt from BOTH halves (owner decision J1, 2026-09-30, D-GH-2026-09-30-
    // imposed-drawback-cap-bypass). The cap exists to stop AP being taken for a stat you never use; an
    // imposed drawback pays 0 AP, so there is no loan to police — and the wound already carries its own
    // penalty. Without this a DEX 16 character imposed Peg Leg showed "⛔ … requires DEX 12 or lower".
    const _dmx=_impIdx.has(_dIdx)?{}:(DATA.drawbackMaxStats&&DATA.drawbackMaxStats[lab]||{});for(const [_da,_dm] of Object.entries(_dmx)){if((st[_da]||10)>_dm) W.push('⛔ '+lab+': drawback requires '+_da+' '+_dm+' or lower');}
    const _drq=DATA.drawbackReq&&DATA.drawbackReq[lab];if(_drq&&_drq.caster&&!_hasDisc) W.push('⛔ '+lab+': requires at least one spellcasting discipline');
    // A WOUND-ONLY drawback (DATA.wounds[name].dmOnly — 19 entries: the original four, 8 same-effect aliases and 7 newer
    // mechanics; read the data, not a list typed here) is
    // something only a DM can impose — players never see it in a picker and cannot take it. A copy that is NOT a
    // DM-imposed slot (hand-edited, or a build with no marker) is a hard violation, the same ⛔ marker as the
    // caster gate above. (feat/permanent-wounds, D-GH-2026-10-04-permanent-wounds.)
    const _wd=DATA.wounds&&DATA.wounds[lab];if(_wd&&_wd.dmOnly&&!_imp) W.push('⛔ '+lab+': a wound — only a DM can impose it');
  }
  // One wound per place on the body (DATA.wounds[name].slot): Lame + Peg Leg, or Maimed Hand + Withered Arm, would
  // stack penalties on the same limb. Only when at least one of the pair is DM-IMPOSED — two drawbacks a player
  // chose themselves are the player's own build, not a DM's story choice. Counted by POSITION so two copies of the
  // same wound (an imposed Peg Leg on a player who took Peg Leg) still count as two. A SOFT warning, not a block —
  // the DM decides (the Live Sheet lists it in SOFT_WARN) — and it names the pair.
  const _wSlots={};(b.drawbacks||[]).forEach(function(_l,_i){const _w=DATA.wounds&&DATA.wounds[_l];if(_w&&_w.slot){const _a=(_wSlots[_w.slot]=_wSlots[_w.slot]||{names:[],n:0,imp:false});_a.n++;if(_impIdx.has(_i))_a.imp=true;if(_a.names.indexOf(_l)<0)_a.names.push(_l);}});
  for(const _s of Object.keys(_wSlots)) if(_wSlots[_s].n>1&&_wSlots[_s].imp) W.push((_wSlots[_s].names.length>1?_wSlots[_s].names.join(' and ')+' both':_wSlots[_s].names[0]+' held twice — both')+" injure the same place ("+_s+") — a DM normally imposes only one");
  // Rows are NEGATIVE so they sum to the line total (-drawGain), the same relationship the other five
  // itemised lines have with theirs. `v` is the value actually charged, so a house-ruled drawback
  // (b.houseRules.draws) itemises at its overridden AP, not the printed one.
  // v0.351 (AZ1): the cap is REAL in a campaign and advisory outside one.
  //
  // The comment above this block claimed "§14: drawbacks grant AP, but no more than 14 AP total across
  // a character" and the code did not do it — it only warned. All 69 drawbacks together granted 217 AP,
  // more than a level-11 character's whole feature budget. That is now enforced when a campaign supplies
  // a cap (opts.drawbackCap), because a campaign has a DM whose ruling the number represents. A local,
  // un-bound character keeps the advisory warning and the full grant: there is nobody to adjudicate for
  // them, and silently clamping a solo build would change what people can already make offline.
  const _dCap=(opts&&Number.isFinite(opts.drawbackCap))?Math.max(0,opts.drawbackCap):null;
  const _dGranted=(_dCap!=null)?Math.min(drawGain,_dCap):drawGain;
  // v0.354 — MODEL (b). A drawback GRANTS AP; it is income, not negative spending.
  //
  // It used to be both, and so was worth double: foldBuild() sets b.budget = economy().earned, which
  // already includes drawbackEarned, and this line ALSO subtracted the grant from `total`. A level-1
  // character taking four drawbacks (26 AP) had 131 AP to spend against everyone else's 79.
  //
  // Two corrections were possible and both give the right `remaining`. (a) keep netting it out of the
  // cost and drop it from the budget; (b) leave it in the budget and stop netting it. (b) is what the
  // guide already promises — "Each drawback below grants AP up front" — and what economy() already
  // reports (earned 93 = 79 award + 14 drawback, spent 3). (a) would have made "total spent" go
  // NEGATIVE for any character whose drawbacks outweigh their purchases, which is not a number to put
  // in front of a player. See D-GH-2026-08-19-drawback-single-count.
  //
  // The line is kept at 0 AP so the ledger still SHOWS the drawbacks and their itemised detail; it just
  // no longer moves the total. `force` keeps the heading visible under its own detail (see add()).
  // The grant reaches the character through b.budget, and the cap is applied to the budget below.
  addDisplay("Drawbacks (refund)",-_dGranted,_DI.length>0);addItems("Drawbacks (refund)",_DI);
  if(_dCap!=null&&drawGain>_dCap)
    W.push("Drawbacks grant "+drawGain+" AP but this campaign caps them at "+_dCap+" — "+(drawGain-_dCap)+" AP not granted");
  else if(_dCap==null&&drawGain>DATA.drawbackCap)
    W.push("Drawbacks grant "+drawGain+" AP — the guide caps them at "+DATA.drawbackCap+" AP (check with your DM)");
  // "Chosen" means chosen: a DM-imposed drawback is not the player's pick, so it does not count toward the
  // 2–3 guideline (that guideline exists to stop a build becoming an AP farm, and an imposed drawback pays 0).
  const _nChosen=(b.drawbacks||[]).filter(function(_x,_i){return !_impIdx.has(_i);}).length;
  // A campaign DM can switch this advice off in the DM Console (opts.drawbackCountAdvice===false,
  // feat/livesheet-center-panel): it is a guideline, and the DM has made the ruling it asks for.
  if(_nChosen>3&&!(opts&&opts.drawbackCountAdvice===false)) W.push(_nChosen+" drawbacks chosen — most DMs cap this at 2–3; more may not be reasonable or approved");
  // Lost purchases (feat/ledger-show-lost-purchases, D-GH-2026-08-10): a bought-off drawback or a
  // DM-removed boon drops OUT of the fold entirely (see _replay's boughtOff/boonRemoved guards) — it's
  // absent from b.drawbacks/b.boons, so neither line above nor the Boons line below can show it. Yet the
  // AP is genuinely, permanently spent: a buyoff's cost always counts toward economy().spent, and a
  // removed boon's original purchase cost is never refunded. _replay() stamps the match (it alone knows
  // WHICH purchase a buyoff/removal actually cancelled — compute() has no log to re-derive that from,
  // only the post-fold build) onto b._lostPurchases; this just itemises it, the same add()/addItems()
  // pattern as every other ledger line. Chosen shape (owner decision, recorded in
  // decisions/2026/D-GH-2026-08-10-ledger-show-lost-purchases.md): a new line that ADDS to total, so a
  // character who bought a drawback for 2 and then bought it off for 6 shows total=6, reconciling with
  // economy().spent for that exact case (no repurchase, no price drift) — the gate this line exists to
  // satisfy. A later repurchase of the same drawback/boon is unaffected: it's a fresh, still-open
  // purchase, priced normally by the lines above; this line only ever reflects purchases that stayed lost.
  let lostAP=0;const _LI=[];
  for(const it of (b._lostPurchases||[])){
    const c=Number(it&&it.cost)||0;
    const lab=(it&&it.kind==='drawback'?'Bought off — ':'Removed by DM — ')+(it&&it.label||'?');
    lostAP+=c; _LI.push([lab,c]);
  }
  add("Lost purchases",lostAP);addItems("Lost purchases",_LI);
  // DM adjustments (D-GH-2026-10-13-campaign-house-rules): boon refunds, drawbacks taken back, and drawback
  // reprices a DM applied to this character's held purchases. DISPLAY-ONLY — none of it is a build cost: a refunded
  // boon / removed drawback has already left the fold, and the AP moves through the frozen ledger (economy()) and
  // the effective drawback value. Rows are signed by what they did to the character's AP (+ = AP given back).
  {const _adj=b._dmAdjustments||[];let _adjAP=0;const _AI=[];
   for(const a of _adj){const v=Number(a&&a.ap)||0;_adjAP+=v;
     const lab=(a&&a.kind==='boonRefunded'?'Refunded by DM — ':a&&a.kind==='drawRemoved'?'Drawback removed by DM — ':'Drawback repriced by DM — ')+(a&&a.label||'?')
       +(a&&a.kind==='drawRepriced'&&a.from!=null&&a.to!=null?' ('+a.from+' → '+a.to+')':'');
     _AI.push([lab,v]);}
   addDisplay("DM adjustments",_adjAP,_AI.length>0);addItems("DM adjustments",_AI);}
  add("Starting gold",b.gold||0);
  // --- AP composition: the two-pool model (see docs/plans/2026-07-12-campaign-ap-model-cold-review.md) ---
  // Spendable AP is composed HERE, once, from two independently-stored pools so every tool shows ONE total:
  //   • Player AP = b.budget  — the character's own `award` events; raw, player-owned. AWARDS ONLY.
  //   • DM AP     = opts.dmAp  — campaign-granted; stored server-side only, NEVER in the character's log.
  //   • Drawback grant = _dGranted — derived HERE from b.drawbacks, never supplied by the caller.
  // opts.ignorePlayerAp (a campaign toggle) drops the player pool from the ceiling but NEVER refunds or
  // rewrites it — purchases already made are grandfathered; only the ceiling changes.
  // ANTI-DOUBLE-COUNT INVARIANT: `spendable` is derived and returned on THIS result object. Callers must
  // DISPLAY it, never write it (or dmAp) back into b.budget / the award log / an export — else a reload
  // double-counts. `budget` in the return is a legacy display alias of `spendable`. `remaining` =
  // spendable − total(spent). (Two pools today; the composition is additive if more are ever added.)
  //
  // WHY THE GRANT IS DERIVED, NOT PASSED IN (v0.355, and this is the whole lesson of D-GH30 again).
  // v0.354 shipped model (b) with the grant riding in on b.budget, documented as a caller contract:
  // "b.budget is EARNED AP *including* drawback grants, exactly what foldBuild() produces". Every
  // folding caller honoured it. CharGen does not fold — readBuild() reads the form, where `budget` is
  // the award field alone — so in the app most characters are actually MADE in, drawbacks silently
  // granted nothing at all. The gates could not see it: they all fold.
  //
  // A contract a caller can quietly violate is not a contract, it is a trap. And the obvious patch —
  // have CharGen sum DATA.drawbacks itself into readBuild().budget — is re-implementing rules logic
  // in a tool, which is the one thing AGENTS.md forbids outright. So the grant is derived here, where
  // the rules live, and b.budget goes back to meaning exactly one thing: AWARDS ONLY, the player's own
  // `award` events, with no drawback AP mixed in. Both callers are then correct with no knowledge of
  // drawbacks: CharGen passes its award field, foldBuild() passes earned − drawbackEarned.
  //
  // THE GRANT SITS OUTSIDE THE ignorePlayerAp BRACKET (v0.356, owner's call — see
  // D-GH-2026-08-19-drawback-grant-vs-ignore-player-ap). A drawback is not player income; it is a TRADE
  // the character made. They accepted a permanent mechanical penalty and the AP is what they got for it.
  //
  // ignorePlayerAp means "your AP comes from me, not from your award history" — it is about awards. A
  // drawback is not an award, so the toggle does not reach it. Under the alternative (grant inside the
  // bracket, which v0.355 shipped) a character in such a campaign stayed permanently Hexed and
  // Leaden-Reflexed and got NOTHING for it, while the panel still listed both drawbacks as active and
  // the ledger still itemised them — nothing on screen said the AP had been deleted.
  //
  // The cap still applies (it caps _dGranted above), so this is not an uncapped side door: a DM who
  // wants to limit drawback AP in such a campaign sets drawbackCap, which is the control built for it.
  //
  // earnedWithDm() — the frozen-ledger AP ceiling the Live Sheet displays — carves the drawback portion
  // out of the same bracket, or the two would report different totals for one character.
  const playerAp=Math.max(0,b.budget||0); const _opts=opts||{}; const dmAp=Number(_opts.dmAp)||0;
  // DM discounts (feat/dm-ap-discount): their own pool, stamped on the build by foldBuild() (CharGen, which
  // does not fold, sets it from economy(LOG).discounted). Outside the ignorePlayerAp bracket like the
  // drawback grant — a discount is DM-given, not a player award.
  const dmDiscountAp=Math.max(0,Number(b.dmDiscount)||0);
  const spendable=(_opts.ignorePlayerAp?0:playerAp)+_dGranted+dmAp+dmDiscountAp; const remaining=spendable-total;
  if(remaining<0) W.unshift("OVER BUDGET by "+(-remaining)+" AP");
  // sheet — apply drawback stat effects (#7) and the Initiative skill (#8)
  const dset={};for(const x of (b.drawbacks||[]))dset[x]=1;
  const dexMod=mod.DEX;
  const init=(b.skills||[]).includes("Initiative")?(mod.WIS+prof+((b.expertise||[]).includes("Initiative")?prof:0)):dexMod;
  // v74: medium/heavy armour give no benefit unless STR >= 10
  const strOK=(st.STR||10)>=10;
  // ----- Armour Class (feat/livesheet-armour-ac, D-GH-2026-10-15-livesheet-armour-ac) -----
  // Three inputs, all free (cost-0) choices the player makes on the sheet: the armour WORN (b.wornArmour — an armour name, "" for
  // none, or MAGE_ARMOR while that spell is up), and whether the shield is IN HAND (b.shieldWorn). The AC is then the BEST base
  // formula that applies, plus 2 for a shield in hand, minus 1 for Thin-Skinned. The unarmoured formulas come from owned class
  // features — and "owned" means counted, exactly as the pricing loops count it: a feature blocked by its Hit-Dice gate or a missing
  // prerequisite, or the uncounted second copy of a two-door subclass ability, grants nothing.
  //   - no armour: 10 + Dex;  Mage Armor (picked on the sheet — cast by you or an ally): 13 + Dex;
  //   - Barbarian Unarmored Defense: 10 + Dex + Con (a shield is allowed);
  //   - Monk Unarmored Defense: 10 + Dex + Wis (no armour AND no shield);
  //   - Draconic Resilience: 10 + Dex + Cha (a shield is allowed).
  //   Any worn armour replaces all of these with its own base (heavy: no Dex; medium: Dex up to +2; light: full Dex).
  // b.shieldWorn: false = shield set down; absent (every save before v0.377) = carried whenever trained, so no existing
  // character's shield bonus moves. A shield gives +2 only with shield training. Nothing here adds a warning: warnings feed
  // purchaseLegality(), and owning a shield must never make buying Monk Unarmored Defense look illegal — advice goes in acInfo.notes.
  const _shieldOn=!!arm.shield&&b.shieldWorn!==false;
  const _ownsEff=lab=>(_ownedFeatSet.has(lab)&&!_blockedFeat.has(lab)&&!_dupFeat.has(lab))||(b.subAbilities||[]).some(function(k){const a=DATA.subAbilMap[k];return !!a&&_subIdent(a)===lab&&!_dupSub.has(k)&&!_subWhy(a).length;});
  var _wa=b.wornArmour&&DATA.armours&&DATA.armours[b.wornArmour];const _acC=[];const _acNotes=[];let _monkAc=null,_danceAc=null;
  if(_wa){const _dx=_wa.cat==="heavy"?0:_wa.cat==="medium"?Math.min(dexMod,2):dexMod;_acC.push({src:b.wornArmour,base:_wa.base,parts:_wa.cat==="heavy"?[]:[["Dex",_dx]]});if(!arm[_wa.cat])W.push("⛔ Wearing "+b.wornArmour+" needs "+_wa.cat+" armour proficiency");if(_wa.str&&(st.STR||10)<_wa.str)W.push("⚠ "+b.wornArmour+" needs STR "+_wa.str+" (speed penalty)");}
  else{   /* no armour worn = unarmoured, whatever you are trained in (D-GH-2026-10-12-worn-armour-none) */
    _acC.push({src:"Unarmoured",base:10,parts:[["Dex",dexMod]]});
    if(b.wornArmour===MAGE_ARMOR)_acC.push({src:"Mage Armor",base:13,parts:[["Dex",dexMod]]});
    if(_ownsEff("Barbarian: Unarmored Defense"))_acC.push({src:"Unarmored Defense (Barbarian)",base:10,parts:[["Dex",dexMod],["Con",mod.CON]]});
    if(_ownsEff("Monk: Unarmored Defense")){if(_shieldOn){_acNotes.push("Monk Unarmored Defense does not work with a shield in hand");_monkAc=10+dexMod+mod.WIS;}else _acC.push({src:"Unarmored Defense (Monk)",base:10,parts:[["Dex",dexMod],["Wis",mod.WIS]]});}
    if(_ownsEff("Sorcerer: Draconic Resilience"))_acC.push({src:"Draconic Resilience",base:10,parts:[["Dex",dexMod],["Cha",mod.CHA]]});
    // College of Dance's Dazzling Footwork (owner decision BK, 2026-10-20; 2024 PHB): Unarmored Defense 10 + Dex + Cha while wearing no
    // armour and wielding no shield — the Monk's rule, so a shield in hand gives a note and the same nudge instead.
    if(_ownsEff("Bard: Dazzling Footwork")){if(_shieldOn){_acNotes.push("Dazzling Footwork's Unarmored Defense does not work with a shield in hand");_danceAc=10+dexMod+mod.CHA;}else _acC.push({src:"Dazzling Footwork",base:10,parts:[["Dex",dexMod],["Cha",mod.CHA]]});}}
  _acC.forEach(function(c){c.ac=c.base+c.parts.reduce(function(s,p){return s+p[1];},0);});
  const _acBest=_acC.reduce(function(a,c){return c.ac>a.ac?c:a;},_acC[0]);   // ties keep the earlier (simpler) formula
  // Defense Fighting Style (owner decision AP1, 2026-10-15): +1 AC while WEARING armour (Mage Armor is not armour). Owned either as a
  // bought art (not Hit-Dice blocked) or as the style named for a counted "Fighting Style" feature slot; it never stacks with itself.
  const _fsSlots=["Fighter: Fighting Style","Paladin: Fighting Style","Ranger: Fighting Style","Fighter: Additional Fighting Style"].filter(_ownsEff).length;
  const _defense=!!_wa&&(((b.arts||[]).indexOf("Defense")>=0&&!_blockedArt.has("Defense"))||(b.fightingStyleNames||[]).slice(0,_fsSlots).indexOf("Defense")>=0);
  let ac=_acBest.ac;if(_defense)ac+=1;if(_shieldOn)ac+=2;if(dset["Thin-Skinned"])ac-=1;
  // A nudge, never a rule: the shield stays the player's choice. Shown only when setting it down would actually raise AC.
  const _nsAc=(_danceAc!=null&&(_monkAc==null||_danceAc>_monkAc))?{src:"Dazzling Footwork",ac:_danceAc}:(_monkAc!=null?{src:"Monk Unarmored Defense",ac:_monkAc}:null);
  const _nudge=(_nsAc&&_nsAc.ac>_acBest.ac+2)?("Set the shield down: "+_nsAc.src+" would give AC "+(_nsAc.ac+(dset["Thin-Skinned"]?-1:0))+" (now "+ac+")"):null;
  const acInfo={src:_acBest.src,base:_acBest.base,parts:_acBest.parts,defense:_defense?1:0,shield:_shieldOn?2:0,shieldTrained:!!arm.shield,thinSkinned:dset["Thin-Skinned"]?-1:0,
    options:_acC.map(function(c){return {src:c.src,ac:c.ac};}),notes:_acNotes,nudge:_nudge};
  // Draconic Resilience's hit points (owner decision AP1; 2024 PHB: "Your Hit Point maximum increases by 3, and it increases by 1
  // whenever you gain another Sorcerer level" — gained at Sorcerer level 3, so the bonus equals that level). PACT is classless and a
  // character's level is its Hit Dice, and the ability needs 3 Hit Dice (T3), so the bonus is +1 HP per Hit Die: +3 at 3 HD, +1 per HD after.
  const _hpDraconic=_ownsEff("Sorcerer: Draconic Resilience")?hd:0;
  // Boon of Fortitude (owner decision BK, 2026-10-20; 2024 PHB "Fortified Health"): Hit Point maximum +40. Counted only when owned and not
  // blocked (Hit Dice / prerequisite), exactly as its price is.
  const _boonOn=lab=>_ownedBoonSet.has(lab)&&!_blockedBoon.has(lab);
  const _hpFortitude=_boonOn("Boon of Fortitude")?40:0;
  if((arm.medium||arm.heavy)&&!strOK) W.push("⛔ Medium armour requires Strength 10 (STR is "+(st.STR||10)+")");
  // §14: Frail and Glass Frame are HP-reduction drawbacks that do not stack (and may not be taken together)
  if(dset["Frail"]&&dset["Glass Frame"]) W.push("Frail and Glass Frame can't be taken together — their HP penalties don't stack");
  let hp2=hp+_hpDraconic+_hpFortitude; if(dset["Frail"]||dset["Glass Frame"]){const _vg=hd*hardy+tough*4; if(_vg>0){hp2-=_vg; W.push("Frail/Glass Frame: Grit & Vigor cannot offset HP loss at creation; their HP is suppressed");}} if(dset["Frail"])hp2-=hd; else if(dset["Glass Frame"])hp2-=hd; hp2=Math.max(1,hp2);
  let _spB=DATA.speed[b.species]||30,_spF=_spB; (b.racialTraits||[]).forEach(function(rt){var rr=DATA.racial[rt]; if(rr&&rr.spdSet&&rr.spdSet>_spF)_spF=rr.spdSet;}); var _lsp=(DATA.lineageSpeed&&DATA.lineageSpeed[b.lineage]); if(_lsp&&_lsp>_spF)_spF=_lsp; let speed=_spF; (b.racialTraits||[]).forEach(function(rt){var rr=DATA.racial[rt]; if(rr&&rr.spd)speed+=rr.spd;});
  // Speed grants (owner decision BK, 2026-10-20; 2024 PHB). Monk Unarmored Movement: +10 ft, raised by its bought steps to +15/+20/+25/+30,
  // while wearing no armour and wielding no shield (Mage Armor is a spell, not armour). Barbarian Fast Movement: +10 ft unless wearing
  // heavy armour. Speedy (art): +10 ft. Boon of Speed: +30 ft. speedInfo lists each for the sheets' explanation.
  const _spParts=[],_spNotes=[];
  {let _um=0;[["Monk: Unarmored Movement",10],["Monk: Unarmored Movement (+15 ft)",15],["Monk: Unarmored Movement (+20 ft)",20],["Monk: Unarmored Movement (+25 ft)",25],["Monk: Unarmored Movement (+30 ft)",30]].forEach(function(x){if(_ownsEff(x[0])&&x[1]>_um)_um=x[1];});
   if(_um){if(_wa||_shieldOn)_spNotes.push("Unarmored Movement (+"+_um+" ft) needs no armour and no shield");else _spParts.push(["Unarmored Movement",_um]);}
   if(_ownsEff("Barbarian: Fast Movement")){if(_wa&&_wa.cat==="heavy")_spNotes.push("Fast Movement (+10 ft) does not work in heavy armour");else _spParts.push(["Fast Movement",10]);}
   if((b.arts||[]).indexOf("Speedy")>=0&&!_blockedArt.has("Speedy"))_spParts.push(["Speedy",10]);
   if(_boonOn("Boon of Speed"))_spParts.push(["Boon of Speed",30]);
   _spParts.forEach(function(x){speed+=x[1];});} if(dset["Slow-Footed"])speed-=5; if(dset["Lame"])speed-=10;
  const saveAdj=dset["Weak-Willed"]?-1:0;
  // ----- Character size (0 AP) — the rule lives in sizeOf() (fix/stored-size), so a tool saving a build can store the real size. -----
  const {size, choosable:sizeChoosable}=sizeOf(b);
  // Free features (Warden / Protector) carry no price of their own, so their itemize row reads 0 while the AP lands on the weapon /
  // armour lines. Give the row a THIRD element: what this feature adds to THIS character's total right now (total minus the total
  // without it), so a ledger can print "12*" instead of a bare 0. Display only: row[1] stays 0, so nothing that sums rows or reads
  // `lines` changes, and `total` is untouched. The inner compute() is told not to repeat this (it has no free feature left anyway).
  if(!(opts&&opts._noFreeEff)&&_ITEMS["Class features"]){
    _ITEMS["Class features"].forEach(function(row){
      const f=DATA.features[row[0]]; if(!f||!f.free) return;
      const b2=Object.assign({},b,{features:b.features.filter(function(x){return x!==row[0];})});
      row[2]=total-compute(b2,Object.assign({},opts,{_noFreeEff:true})).total;
    });
  }
  return {total,remaining,budget:spendable,playerAp,dmAp,drawbackAp:_dGranted,dmDiscountAp,spendable,lines:L,itemize:_ITEMS,warnings:W,hp:hp2,baseHP:row.baseHP,prof,tier,mods:mod,effScore,size,sizeChoosable,
    // Traits owned for free via a heritage pack — derived, never stored. See packTraitsFor().
    packTraits:packTraitsFor(b.species,b.species2),
    ac,acInfo,hpDraconic:_hpDraconic,hpFortitude:_hpFortitude,init,speed,speedInfo:{base:_spF,parts:_spParts,notes:_spNotes},castMod,castAb,hasDC,saveAdj,discInfo,tradInfo,dabbler,
    saveDC:hasDC?(8+prof+castMod):null,spellAtk:hasDC?(prof+castMod):null,hardyCap:vgcap,conMod:cm,goldGp:DATA.goldPurse+(b.gold||0)*50,
    status: remaining<0?("OVER BUDGET by "+(-remaining)+" AP"):remaining===0?"exact — fully spent":(remaining+" AP under budget")};
}

/* ==========================================================================
 * Event sourcing (Live Sheet parity)
 *
 * A character is a base build plus an append-only log of events. Each event
 * is one of:
 *   { type:'award',  amount, note, label, disc }        - grants AP (budget+)
 *   { type:'buy',    cat, payload, cost }               - applies MUT[cat]
 *   { type:'buyoff', refVal, cost }                     - removes a drawback
 *   { type:'names',  ...spell/feat name payload, cost } - folds in names
 *   { type:'name',   name }                             - sets character name
 * ========================================================================== */

// The ten single-instance proficiency lists, which never hold duplicates. Applied at the end of
// _replay() (the historical home of this code) and again per-event by repriceDraft(). Idempotent, and
// deduping early reaches the same final build as deduping once at the end — a later duplicate push
// still appends and is collapsed on the next call.
//
// unlockedClasses added (fix/engine-pricing-edge-cases, 2026-08-22): compute()'s class-unlock pricing
// reads this array's LENGTH as the unlock count (see "Class unlocks" above), with no ownership check —
// a duplicate unlockclass event for an already-unlocked class charged a full extra 8 AP even though the
// GATING logic elsewhere already treats it as one class. arts/boons/subAbilities are NOT included here:
// unlike unlockedClasses, whether a duplicate there should dedupe, refund, or be blocked outright is a
// rules question that hasn't been answered (see the NEXT-board task) — don't extend this list to them
// without that answer first.
const _PROF_LISTS = ['saves','skills','expertise','toolExpertise','tools','instruments','masteries','racialTraits','racialSpells','unlockedClasses'];
function _dedupeProfLists(b) {
  for (const k of _PROF_LISTS) if (Array.isArray(b[k]) && b[k].length > 1) b[k] = [...new Set(b[k])];
}

export function baseBuild() { return {name:'',budget:0,originClass:'Fighter',originClass2:'(none)',species:'Human',species2:'(none)',
 stats:{STR:10,DEX:10,CON:10,INT:10,WIS:10,CHA:10},hd:1,profBonus:2,hardy:0,tough:0,saves:[],skills:[],expertise:[],toolExpertise:[],
 languages:1,languageNames:[],grantNames:{},tools:[],instruments:[],customProfs:[],weaponProf:{},masteries:[],armour:{},
 arts:[],lineage:'',racialSpells:[],
 racialTraits:[],extraClasses:0,unlockedClasses:[],dabblerCantripNames:[],innateNames:[],featNames:{},features:[],traditions:[],subAbilities:[],freeSub:{},subSpellBundles:[],boons:[],innate:[],drawbacks:[],gold:0,
 attune:0,ki:0,sorcery:0,martiallyBound:'(none)',appearance:{},size:'Medium',
 lineage:'',racialSpells:[],
 inPlay:true}; }

/* mutators: apply one purchased payload to the build in place */
export const MUT = {
 create:(b,p)=>{},   // level-1 baseline (Hit Die + starting state); effect already in baseBuild
 // A copy, never the event's own objects: a later buy mutates the build in place (armour, abil, skill, rank…), so
 // assigning the patch's nested objects straight onto the build rewrote the stored creation patch on every fold,
 // and the server refused the next save of a locked character ("protected event N changed"). fix/patch-fold-aliasing.
 patch:(b,p)=>{Object.assign(b,clone(p.patch));},   // imported-from-generator bundle (a whole field set)
 names:(b,p)=>{if(p.fp)b.freeProfNames=p.fp;if(p.eb)b.epicBoonAbil=p.eb;if(p.fs)b.fightingStyleNames=p.fs;if(p.mm)b.metamagicNames=p.mm;if(p.mv)b.maneuverNames=p.mv;if(p.fsc)b.fsCantripNames=p.fsc;if(p.dab)b.dabblerCantripNames=p.dab;if(p.inn)b.innateNames=p.inn;if(p.feat)b.featNames=p.feat;if(p.lang)b.languageNames=p.lang;if(p.grants)b.grantNames=p.grants;(p.tr||[]).forEach(function(t){var d=b.traditions[t.ti]&&b.traditions[t.ti].disciplines[t.di];if(d){d.cantripNames=t.cn;d.knownNames=t.kn;if(t.an)d.arcanumNames=t.an;}});},
 hd:(b,p)=>b.hd=p.to, prof:(b,p)=>b.profBonus=p.to, abil:(b,p)=>b.stats[p.ab]=p.to,
 skill:(b,p)=>b.skills.push(p.v), expertise:(b,p)=>b.expertise.push(p.v), toolexpertise:(b,p)=>(b.toolExpertise=b.toolExpertise||[]).push(p.v), save:(b,p)=>b.saves.push(p.v),
 lineage:(b,p)=>b.lineage=p.v,wornArmour:(b,p)=>b.wornArmour=p.v,shieldWorn:(b,p)=>b.shieldWorn=!!p.v, racialspell:(b,p)=>(b.racialSpells=b.racialSpells||[]).push(p.v),
 feat:()=>0, feature:(b,p)=>{const l=FEAT_ALIAS(p.v);b.features.push(l);_noteDoor(b,l,'f');}, art:(b,p)=>(b.arts=b.arts||[]).push(p.v), boon:(b,p)=>b.boons.push(p.v), mvbuy:(b,p)=>{b.maneuverBuys=(b.maneuverBuys||0)+1;},
 tool:(b,p)=>b.tools.push(p.v), instrument:(b,p)=>b.instruments.push(p.v), mastery:(b,p)=>b.masteries.push(p.v),
 language:(b,p)=>b.languages=p.to, vigor:(b,p)=>b.hardy=p.to, grit:(b,p)=>b.tough=p.to,
 armour:(b,p)=>b.armour[p.v]=true, wprof:(b,p)=>b.weaponProf=clone(p.wp),
 species:(b,p)=>b.species=p.v, oclass:(b,p)=>b.originClass=p.v,
 racial:(b,p)=>b.racialTraits.push(p.v),   // own-species traits only (cross-race is creation-only, guide §10)
 drawback:(b,p)=>b.drawbacks.push(p.v),
 attune:(b,p)=>b.attune=p.to, ki:(b,p)=>b.ki=p.to, sorcery:(b,p)=>b.sorcery=p.to,
 mbound:(b,p)=>b.martiallyBound=p.v,
 subbundle:(b,p)=>{(b.subSpellBundles=b.subSpellBundles||[]).push(p.v);},
 unlockclass:(b,p)=>{(b.unlockedClasses=b.unlockedClasses||[]).push(p.v);},
 freesub:(b,p)=>{(b.freeSub=b.freeSub||{})[p.cls]=p.sub;},
 subabil:(b,p)=>{(b.subAbilities=b.subAbilities||[]).push(p.v);_noteDoor(b,abilityIdent(p.v),'s');},
 tasharule:(b,p)=>{(b.houseRules=b.houseRules||{}).dmAllows=Object.assign({},(b.houseRules||{}).dmAllows||{},{tasha:p.v});},
 found:(b,p)=>{const ti=p.ti??0;const newDisc={name:p.disc,bound:false,cantrips:0,slots:[0,0,0,0,0,0,0,0,0],known:[0,0,0,0,0,0,0,0,0],pactSlots:0,arcanum:[0,0,0,0]};if(ti===0&&!b.traditions.length){b.traditions=[{name:p.trad,rank:0,disciplines:[newDisc]}];}else if(!b.traditions[ti]){b.traditions[ti]={name:p.trad,rank:0,disciplines:[newDisc]};}else{(b.traditions[ti].disciplines=b.traditions[ti].disciplines||[]).push(newDisc);}},
 rank:(b,p)=>{const ti=p.ti??0;if(b.traditions[ti])b.traditions[ti].rank=p.to;},
 cantrip:(b,p)=>{const ti=p.ti??0,di=p.di??0;const d=b.traditions[ti]&&b.traditions[ti].disciplines[di];if(d)d.cantrips=p.to;},
 slot:(b,p)=>{const ti=p.ti??0,di=p.di??0;const d=b.traditions[ti]&&b.traditions[ti].disciplines[di];if(d)d.slots[p.L-1]=p.to;},
 known:(b,p)=>{const ti=p.ti??0,di=p.di??0;const d=b.traditions[ti]&&b.traditions[ti].disciplines[di];if(d)d.known[p.L-1]=p.to;},
 dbound:(b,p)=>{const ti=p.ti??0,di=p.di??0;const d=b.traditions[ti]&&b.traditions[ti].disciplines[di];if(d)d.bound=!!p.v;},
};

export function activeEvents(events) {
  const evs = (Array.isArray(events) ? events : []).filter(Boolean);
  // boughtOff: the SET of purchase-event INDICES (position within `evs`) a buyoff has cancelled — not a
  // per-VALUE flag. The old shape (`{[value]: 1}`) made ANY buyoff for a drawback suppress EVERY buy of
  // that value forever, including ones taken AFTER the buyoff, so a bought-off drawback could never be
  // taken again: the retake was silently dropped from the build and its AP never counted. See
  // D-GH-2026-08-06-buyoff-keyed-by-event.
  //
  // Resolved in one forward pass, matching each buyoff to the OLDEST not-yet-cancelled purchase of that
  // value (FIFO) — no new event field, no schema change. `seq` was considered as the match key instead
  // of array position, but the engine has no concept of `seq` at all (it's tool-side bookkeeping;
  // fixtures never carry one) — plain FIFO-by-position needs no identifier and fully covers every case
  // this bug can construct:
  //   - one buy + one buyoff (the overwhelming existing case): matches the sole open entry, reproducing
  //     today's outcome exactly — this is why existing characters' totals are unaffected.
  //   - buy, buyoff, buy again: the buyoff consumes the first entry while the queue is non-empty; the
  //     second buy arrives to a now-empty queue and stays open, uncancelled — the fix.
  //   - two buys then one buyoff: cancels the older of the two, leaving the newer active — a reasonable,
  //     deterministic default for an edge case the task doesn't require a specific answer to.
  // Do not "fix" this into a seq lookup without checking the fixtures first — they'd all lack the field.
  const boughtOff = new Set();
  // buyoffTarget (feat/campaign-house-rules-server, M4): buyoff index -> the purchase index that buyoff cancelled
  // (the same FIFO match as boughtOff, kept as a map so the server-ledger model can net out exactly that purchase).
  const buyoffTarget = new Map();
  // Null-prototype maps (PR #654 / AB1): keyed by player-typed names, so a drawback named "constructor" or "toString"
  // must not find Object.prototype's function here (it crashed every fold of that character).
  const _openDraws = Object.create(null);   // drawback value -> queue of still-open purchase indices, oldest first
  // boonRemoved (feat/dm-edit-events): a DM can remove a player-bought boon with NO refund — the
  // player already spent the AP, and _spendCost() must keep counting it (removal ≠ buyoff, which DOES
  // refund). Resolved with the exact same FIFO-by-value pattern as boughtOff above, on purpose: a boon
  // removal keyed by NAME instead of by matched purchase would reintroduce the identical bug
  // D-GH-2026-08-06-buyoff-keyed-by-event just fixed for drawbacks — a removed-then-rebought boon has
  // to stay bought, not silently vanish from the build again. `dmRemoveBoon` events carry `refVal` (the
  // boon name) exactly like `buyoff` carries it for drawbacks.
  const boonRemoved = new Set();
  const _openBoons = Object.create(null);   // boon value -> queue of still-open purchase indices, oldest first
  // lost (feat/ledger-show-lost-purchases): a bought-off drawback or DM-removed boon drops OUT of the
  // fold (see _replay's boughtOff/boonRemoved guards), so it never reaches compute() via b.drawbacks/
  // b.boons — yet the AP it cost is still real, permanent spend (a buyoff's cost always counts via
  // _spendCost; a removed boon's original purchase cost was never refunded). Built HERE, in the same
  // FIFO pass that resolves the match, because only this pass knows WHICH purchase a buyoff/removal
  // actually cancelled — compute() sees only the post-fold build and has no log to re-derive it from.
  // Only pushed when the match actually lands (`q && q.length`), same gating as boughtOff/boonRemoved
  // themselves — an unmatched buyoff/removal is a no-op the UI should never emit, and defensively
  // shouldn't manufacture a phantom ledger line either.
  const lost = [];
  // fix/engine-pricing-edge-cases (2026-08-22): a malformed event missing its value/reference field
  // (payload.v or refVal) used to key into the same `undefined` bucket as every OTHER malformed event
  // of that type, letting an unrelated buyoff/removal incorrectly cancel an unrelated drawback/boon
  // purchase. Not reachable through either shipped tool's own emit() calls today (both always populate
  // these fields) — needs an already-malformed LOG (hand-edited, or a future bug elsewhere) — but a
  // silent cross-match on `undefined` is exactly the "missing validation on event payloads" gap this
  // file's own review standard calls out. `v == null` (not `===`) catches both null and undefined.
  // unlocked (feat/dm-unlock-drawback): the SET of indices of DM-imposed, LOCKED drawback purchases that a
  // later `dmUnlockDrawback` event has released. Unlike the buyoff/removal matches above this one IS keyed by
  // `seq` — deliberately and only here. It can't be keyed by name: a character may hold a player-taken and an
  // imposed purchase of the same name, and an unlock must release exactly the imposed one. `seq` on a DM
  // purchase is stamped server-side by dm_edit_character_log and was verified unique per log in live data
  // (2026-09-30, 491 events, no duplicates); if a log ever carried two matches the unlock is ambiguous and
  // releases NOTHING (fail-safe: the drawback stays locked). The FIFO buy-off resolution above is untouched.
  // An unlock only counts when it follows its target and is itself DM-stamped (dmEdit), the same marker that
  // makes the imposed purchase an undo barrier. It moves no AP and never alters the build — it is read by
  // the Live Sheet to decide whether a locked drawback may be bought off. NOTE: advisory against a hostile
  // owner, exactly like the lock itself (see D-GH-2026-10-04-dm-unlock-drawback).
  // `unlockedBy` is the same answer as a Map (purchase index -> the unlock event that released it), so a caller
  // that wants the DM's note reads it from HERE instead of re-implementing this match. The stamps are compared
  // STRICTLY (=== true), exactly as dm_edit_character_log compares them (jsonb equality): a log whose flags are
  // 1 or "true" is neither imposed nor locked to either side, so the console never offers an unlock the server
  // would refuse.
  const unlocked = new Set();
  const unlockedBy = new Map();
  const _lockedBySeq = Object.create(null);   // `${seq}|${drawback}` -> index of the imposed locked purchase, or -1 if ambiguous
  // Campaign house rules (feat/campaign-house-rules-engine, D-GH-2026-10-13-campaign-house-rules). Three AP-moving
  // DM events, each targeting ONE purchase by `targetSeq` + name — never FIFO-by-name, because a character can hold
  // two copies and the DM's tick list is per purchase:
  //   dmRefundBoon      {refVal, targetSeq, cost:-frozen}  T2: the boon leaves the fold; its negative cost is spend.
  //   dmRemoveDrawback  {refVal, targetSeq, grantBack}      T2: the drawback leaves the fold and stops granting.
  //   dmRepriceDrawback {refVal, targetSeq, amount:Δ, from, to}  S2: the held drawback's ledger grant moves by Δ.
  // Each counts ONLY when it is DM-stamped (dmEdit === true, compared strictly as dm_edit_character_log stamps it)
  // AND it matches a still-open target that precedes it. An ambiguous seq (two candidates) matches nothing —
  // fail-safe, the same rule dmUnlockDrawback uses. A matched target is taken out of the FIFO queues so a later
  // buyoff / dmRemoveBoon can never land on it a second time.
  //   boonRefunded   Set of refunded boon-purchase indices      refundedBy  Map target index -> refund event
  //   drawRemoved    Set of removed drawback-purchase indices   drawRepriced Map target index -> ΣΔ of its reprices
  //   dmMatched      Set of indices of the DM events above that matched (economy counts only these)
  //   dmAdjustments  [{kind,label,ap}] for compute()'s display-only "DM adjustments" ledger line
  const boonRefunded = new Set(), refundedBy = new Map();
  const drawRemoved = new Set(), drawRepriced = new Map();
  const dmMatched = new Set();
  const dmAdjustments = [];
  const _refundAdj = new Map();   // refunded boon index -> its dmAdjustments entry (net of a DM discount, below)
  const _boonBySeq = Object.create(null), _drawBySeq = Object.create(null);   // `${seq}|${name}` -> purchase index, or -1 if ambiguous
  const _dqRemove = (q, idx) => { if (!q) return; const k = q.indexOf(idx); if (k >= 0) q.splice(k, 1); };
  const _seqTarget = (map, e) => {
    if (e.dmEdit !== true || e.refVal == null || e.targetSeq == null) return -1;
    // A non-finite amount (NaN/Infinity/garbage) makes the whole event inert rather than a NaN in the ledger.
    const amt = e.type === 'dmRefundBoon' ? e.cost : e.type === 'dmRemoveDrawback' ? e.grantBack : e.amount;
    if (amt != null && !Number.isFinite(Number(amt))) return -1;
    if (e.type !== 'dmRemoveDrawback' && !Number.isFinite(Number(amt))) return -1;
    const j = map[e.targetSeq + '|' + e.refVal];
    return (j != null && j >= 0) ? j : -1;
  };
  evs.forEach((e, i) => {
    if (e.type === 'buy' && e.cat === 'drawback') {
      const v = e.payload && e.payload.v;
      if (v == null) return;
      (_openDraws[v] = _openDraws[v] || []).push(i);
      if (e.dmEdit === true && e.dmLocked === true && e.seq != null) {
        const k = e.seq + '|' + v;
        _lockedBySeq[k] = (k in _lockedBySeq) ? -1 : i;
      }
      if (e.seq != null) { const k = e.seq + '|' + v; _drawBySeq[k] = (k in _drawBySeq) ? -1 : i; }
    } else if (e.type === 'dmRemoveDrawback' || e.type === 'dmRepriceDrawback') {
      const j = _seqTarget(_drawBySeq, e);
      if (j < 0 || boughtOff.has(j) || drawRemoved.has(j)) return;
      dmMatched.add(i);
      if (e.type === 'dmRemoveDrawback') {
        drawRemoved.add(j); _dqRemove(_openDraws[e.refVal], j);
        const grant = -(Number(evs[j].cost) || 0) + (drawRepriced.get(j) || 0);
        dmAdjustments.push({ kind: 'drawRemoved', label: e.refVal, ap: -grant });
      } else {
        const d = Number(e.amount);
        drawRepriced.set(j, (drawRepriced.get(j) || 0) + d);
        dmAdjustments.push({ kind: 'drawRepriced', label: e.refVal, ap: d, from: e.from, to: e.to });
      }
    } else if (e.type === 'dmRefundBoon') {
      const j = _seqTarget(_boonBySeq, e);
      if (j < 0 || boonRemoved.has(j) || boonRefunded.has(j)) return;
      dmMatched.add(i); boonRefunded.add(j); refundedBy.set(j, e); _dqRemove(_openBoons[e.refVal], j);
      const _adj = { kind: 'boonRefunded', label: e.refVal, ap: -Number(e.cost) };
      dmAdjustments.push(_adj); _refundAdj.set(j, _adj);   // ap net of any DM discount (set below, #649 merge)
    } else if (e.type === 'dmUnlockDrawback') {
      if (e.dmEdit !== true || e.refVal == null || e.targetSeq == null) return;
      const j = _lockedBySeq[e.targetSeq + '|' + e.refVal];
      if (j != null && j >= 0) { unlocked.add(j); if (!unlockedBy.has(j)) unlockedBy.set(j, e); }
    } else if (e.type === 'buyoff') {
      if (e.refVal == null) return;
      const q = _openDraws[e.refVal];
      if (q && q.length) { const _j = q.shift(); boughtOff.add(_j); buyoffTarget.set(i, _j); lost.push({ kind: 'drawback', label: e.refVal, cost: Number(e.cost) || 0 }); }
    } else if (e.type === 'buy' && e.cat === 'boon') {
      const v = e.payload && e.payload.v;
      if (v == null) return;
      (_openBoons[v] = _openBoons[v] || []).push(i);
      if (e.seq != null) { const k = e.seq + '|' + v; _boonBySeq[k] = (k in _boonBySeq) ? -1 : i; }
    } else if (e.type === 'dmRemoveBoon') {
      if (e.refVal == null) return;
      const q = _openBoons[e.refVal];
      if (q && q.length) { const _idx = q.shift(); boonRemoved.add(_idx); const _orig = evs[_idx]; lost.push({ kind: 'boon', label: e.refVal, cost: Number(_orig && _orig.cost) || 0 }); }
    }
  });
  // discounts (feat/dm-ap-discount, D-GH-2026-10-13-dm-ap-discount): a DM can take AP off one earlier
  // priced purchase with a `dmDiscount` event {targetSeq, targetCat, amount}. Keyed by `seq`, like the
  // unlock above, because a purchase has no other stable identity (payloads differ by category and many
  // carry no name at all). `targetCat` is the target's own category ('buyoff'/'names' for those types),
  // a cross-check so a wrong seq cannot land on an unrelated event. A discount counts only when:
  //   * it is DM-stamped (dmEdit === true, set server-side by dm_edit_character_log);
  //   * exactly ONE earlier event carries that seq (ambiguous -> nothing, fail-safe), its category
  //     matches, and it still costs AP (_spendCost > 0).
  // A purchase's net discount is the sum of its discounts — a NEGATIVE amount is how a DM corrects a
  // mistake, nothing is ever deleted — clamped to [0, the purchase's frozen cost]. A boon the DM later
  // removes keeps its discount: removal refunds nothing, so its cost still counts as spend, and the
  // discount against that spend stands with it. Moves AP only; never alters the build.
  const discounts = new Map();      // target index -> net discounted AP (already clamped)
  const _discRaw = new Map();       // target index -> raw sum before clamping
  const _bySeq = new Map();         // seq -> index, or -1 when more than one event carries it
  evs.forEach((e, i) => {
    if (e.type === 'dmDiscount') {
      if (e.dmEdit !== true || e.targetSeq == null) return;
      const amt = Number(e.amount);
      if (!Number.isFinite(amt)) return;
      const j = _bySeq.get(e.targetSeq);
      if (j == null || j < 0) return;
      const t = evs[j];
      const cat = t.type === 'buy' ? t.cat : t.type;
      if (cat !== e.targetCat || !(_spendCost(t) > 0)) return;
      _discRaw.set(j, (_discRaw.get(j) || 0) + amt);
      return;
    }
    if (e.seq != null) _bySeq.set(e.seq, _bySeq.has(e.seq) ? -1 : i);
  });
  _discRaw.forEach((raw, j) => {
    const net = Math.min(_spendCost(evs[j]), Math.max(0, raw));
    if (net > 0) discounts.set(j, net);
  });
  // Discount x refund (merge of #649 with campaign house rules, D-GH-2026-10-13-campaign-house-rules addendum): a
  // boon the DM REFUNDED (a matched dmRefundBoon) loses its discount, whichever came first. The refund already returns
  // the boon's full frozen cost (its event carries cost:-frozen), so keeping the discount as well would credit the
  // discounted AP twice. Net effect: the refund hands back frozen cost MINUS the discount — exactly what the player
  // paid. Order-independent on purpose: a discount (or a negative correction) written after the refund is inert too.
  // The server mirrors this (pact_ap_ledger_split's `discount` column), and so does serverApLedger().
  const refundDiscount = new Map();   // refunded boon index -> the discount it carried (dropped), for display
  boonRefunded.forEach(j => {
    const d = discounts.get(j) || 0;
    discounts.delete(j);
    if (d > 0) refundDiscount.set(j, d);
    const adj = _refundAdj.get(j);
    if (adj && d > 0) { adj.ap -= d; adj.discount = d; }
  });
  return { evs, boughtOff, buyoffTarget, boonRemoved, lost, unlocked, unlockedBy,
           boonRefunded, refundedBy, drawRemoved, drawRepriced, dmMatched, dmAdjustments, discounts, refundDiscount };
}

// AP-spend contribution of a single event — 0 for anything that isn't a spend-bearing buy/buyoff/names
// event (drawback buys never count as spend; see economy()'s drawbackEarned handling instead). Shared
// by economy() (final totals) and _replay() (D-GH34: needs the running value at each event, not just
// the final total, so it can't just call economy() once at the end).
function _spendCost(e) {
  if (e.type === 'buy' && e.cat !== 'drawback') return Number(e.cost) || 0;
  if (e.type === 'buyoff') return Number(e.cost) || 0;
  if (e.type === 'names') return Number(e.cost) || 0;
  return 0;
}

// AP tally core, over an ALREADY-resolved activeEvents() snapshot.
//
// Split out of economy() so the fold/rebuild paths can tally without a second activeEvents() pass:
// _replay() has to resolve that snapshot anyway, and both foldBuild() and rebuildStateFromEvents()
// used to call _replay(log) and then economy(log), each independently re-running activeEvents() —
// one redundant filter(Boolean) allocation plus one redundant boughtOff sweep over the whole log.
//
// economy()'s public signature and behaviour are deliberately UNCHANGED (it is bridged into all three
// tools as economy(events) — see AGENTS.md/D-GH37); this is the same function with its first line
// lifted one level out, not a new API.
//
// Reusing a snapshot taken before replay is safe because _replay() never writes to an event or to the
// log array — it only reads event fields and mutates the build `b`. boughtOff depends solely on
// e.type/e.refVal, and this tally solely on e.type/e.amount/e.cat/e.cost/e.payload.v, so a snapshot
// resolved before the replay is identical to one resolved after it.
//
// `ae` (optional, the full activeEvents() result) carries the campaign-house-rules DM events
// (D-GH-2026-10-13-campaign-house-rules). A caller that passes only (evs, boughtOff) gets exactly the old tally,
// which is what it would get anyway on a log with none of those events:
//   * a drawback a DM removed (dmRemoveDrawback) stops counting toward drawbackEarned, like a bought-off one;
//   * a held drawback's grant moves by the ΣΔ of the dmRepriceDrawback events matched to it (S2);
//   * a matched dmRefundBoon adds its own NEGATIVE cost to spent. The refunded purchase's original cost stays in
//     spent, so the net is zero — the same two sums the server's pact_ap_ledger_spend adds.
// Only MATCHED events count (ae.dmMatched: DM-stamped and landing on a real, still-open target).
//   * ae.discounts (feat/dm-ap-discount, #649) — target index -> net DM discount, already clamped and already
//     emptied of refunded boons (activeEvents()). BOTH features use this third parameter: it is ALWAYS the whole
//     `ae`, never ae.discounts on its own — passing a bare Map would silently drop every house-rules term (and
//     vice versa), with no error. economy-ae-signature checks in house-rules-ledger-ci.mjs pin this.
function _economyFrom(evs, boughtOff, ae) {
  let earned = 0, spent = 0, drawbackEarned = 0;
  const _removed = (ae && ae.drawRemoved) || null, _deltas = (ae && ae.drawRepriced) || null;
  const _matched = (ae && ae.dmMatched) || null;
  // One grant per drawback name (F1, as compute()): only the OLDEST open, non-imposed copy of a name earns.
  const _earnedNames = new Set();
  evs.forEach((e, i) => {
    if (e.type === 'award') earned += Number(e.amount) || 0;
    else if (e.type === 'buy' && e.cat === 'drawback') {
      if (!boughtOff.has(i) && !(_removed && _removed.has(i))) {
        const _imp = e.dmEdit && (Number(e.cost) || 0) >= 0, _nm = e.payload && e.payload.v;
        if (!_imp && _nm != null) { if (_earnedNames.has(String(_nm))) return; _earnedNames.add(String(_nm)); }
        drawbackEarned += (-(Number(e.cost) || 0)) + ((_deltas && _deltas.get(i)) || 0);
      }
    }
    else if (e.type === 'dmRefundBoon') {
      if (_matched && _matched.has(i)) spent += _fin(e.cost);
    }
    // LEGACY SHAPE (v0.354). Both tools now emit cat:'drawback', but older CharGen exports delivered
    // drawbacks as a coalescing PATCH whose whole cost is the grant — LS-001 carries one. Under the old
    // model that worked by accident: the grant reduced `total` directly, so it did not matter which side
    // of the ledger it sat on. Under model (b) the grant reaches the character ONLY through the budget,
    // so a patch-delivered drawback would silently vanish and the character would lose that AP. Matched
    // narrowly: a patch that changes drawbacks and NOTHING else, with a negative cost.
    else if (e.type === 'buy' && e.cat === 'patch' && (Number(e.cost) || 0) < 0
             && e.payload && e.payload.patch && Object.keys(e.payload.patch).length === 1
             && Object.prototype.hasOwnProperty.call(e.payload.patch, 'drawbacks')) {
      if (!boughtOff.has(i)) drawbackEarned += (-(Number(e.cost) || 0));
    }
    else spent += _spendCost(e);
  });
  earned += drawbackEarned;
  // DM discounts (feat/dm-ap-discount). Owner decision B1: a discounted purchase keeps its FULL price in
  // `spent` (= "AP value", what equivalent level and the creation threshold read), and the discount is
  // AP the character EARNED — so `available` comes out as what the player actually paid, and equivalent
  // level (read from earned) rises as if the AP had been awarded. apPaid = spent − discounted.
  let discounted = 0;
  const discountList = [];
  const discounts = (ae && ae.discounts) || null;
  if (discounts) discounts.forEach((amt, j) => {
    discounted += amt;
    const t = evs[j];
    discountList.push({ index: j, seq: t.seq, cat: t.type === 'buy' ? t.cat : t.type, label: t.label || '', cost: _spendCost(t), discount: amt });
  });
  earned += discounted;
  // drawbackEarned exposed (D-GH41) so a caller can isolate "raw award total" from "total earned" without
  // re-deriving drawback-bought-off filtering itself — purely additive, existing {earned,spent,available}
  // destructuring is unaffected.
  return { earned, spent, available: earned - spent, drawbackEarned,
           discounted, apValue: spent, apPaid: spent - discounted, discounts: discountList };
}

export function economy(events) {
  const ae = activeEvents(events);
  return _economyFrom(ae.evs, ae.boughtOff, ae);
}

// feat/ap-model-reconcile (D-GH-2026-08-10-ap-model-reconcile): a DM-funded character read "Earned Lv 0"
// with "0 earned" even when the DM had granted real AP, because economy().earned can only see the
// character's OWN log — DM AP is stored server-side only (characters.ap), by design (see compute()'s
// two-pool model just above baseBuild()), so economy() structurally cannot know about it.
//
// Deliberately a DISPLAY-TIME composition, not a change to economy() itself (the owner's decision:
// keeps economy() pure/log-only, preserving the anti-double-count invariant) — a small, pure, exported
// function so both tools compute "earned, accounting for DM AP" identically rather than drifting via
// two local copies. Mirrors compute()'s own spendable formula exactly:
// `(ignorePlayerAp ? 0 : playerAp) + dmAp` — same two pools, same ignore-switch semantics, just for the
// EARNED side of the ledger instead of the spendable ceiling.
//
// NOT the same figure as "AP left"/"AP Available" (compute().spendable − economy().spent, G1, #355,
// unaffected by this) — this only feeds Track-Level ("Earned Lv") and "AP to reach Earned Lv N+1" in
// both tools, which use pace-earned, not spend, as their basis.
export function earnedWithDm(eco, opts) {
  const _opts = opts || {};
  const dmAp = Number(_opts.dmAp) || 0;
  const playerEarned = (eco && Number(eco.earned)) || 0;
  // economy().earned = awards + drawbackEarned. ignorePlayerAp drops the AWARDS only: a drawback is a
  // trade the character made, not an award, so it survives the toggle (v0.356 — see the long note on
  // compute()'s AP composition). Without this carve-out the Live Sheet's frozen-ledger ceiling and
  // compute()'s spendable disagree by exactly the grant for every character in such a campaign, which
  // is the D-GH30 display-divergence failure mode all over again.
  const drawbackEarned = (eco && Number(eco.drawbackEarned)) || 0;
  // A DM discount survives the toggle too (feat/dm-ap-discount): it is DM-given, not a player award.
  const discounted = (eco && Number(eco.discounted)) || 0;
  return (_opts.ignorePlayerAp ? drawbackEarned + discounted : playerEarned) + dmAp;
}

/* creationLocked timeline — for each event in an already-resolved activeEvents() list, was the
 * creation lock ALREADY set when that event arrived?
 *
 * Extracted out of _replay()'s inner loop (feat/tool-coin-time-costs) rather than copied, because a
 * second consumer now needs the same answer: the gold-and-downtime ledger charges a purchase only if
 * it was made in play, and "in play" is defined as exactly this lock (Players Guide §2, "Gold and
 * downtime only start mattering for things you buy during play"). Duplicating the lock rules into
 * wealthLedger() would put two copies of a one-way ratchet in the engine, which is the drift AGENTS.md
 * exists to prevent — and this one is subtle enough (three interacting config fields, an explicit
 * unlock that suppresses the auto-lock, a spend threshold that is itself a function of frozen costs)
 * that the copies would not have stayed equal for long.
 *
 * A faithful extraction, not a rewrite: the lock state depends ONLY on event fields (type, payload,
 * noLock, and _spendCost's own reads), never on the build being folded, so hoisting it into a pre-pass
 * over the same `evs` array cannot change any value _replay() previously saw. The returned entry is
 * the state ENTERING each event — the same `_wasLocked` semantics compute()'s racial-trait pricing has
 * always used, i.e. a purchase made at the exact moment the threshold trips is still a creation
 * purchase, not the first in-play one.
 *
 * Takes the post-activeEvents() list, so indices line up with _replay()'s own loop and with
 * activeEvents().evs — never the raw log. */
function _lockStates(evs) {
  const out = new Array(evs.length);
  let _locked = false, _spent = 0, _campaignBound = false;
  // creationLockConfig / creationUnlocked bookkeeping (see the block comment above _replay).
  // _cfgAuto: undefined = "not configured" (legacy: campaignBound alone arms the auto-lock, which is
  // what fixtures EV-003/EV-007/EV-009 assert); true = armed even without campaignBound (a solo
  // player opting in); false = explicitly disarmed even WITH campaignBound (a DM switching it off).
  // _cfgThreshold: null/undefined = fall back to DATA.level1AP, preserving the historical anchor.
  // _explicitUnlocked: set by creationUnlocked, cleared by a later creationLocked — see below.
  let _cfgAuto, _cfgThreshold, _explicitUnlocked = false;
  for (let _i = 0; _i < evs.length; _i++) {
    const e = evs[_i];
    out[_i] = _locked;
    if (e.type === 'creationLocked') { _locked = true; _explicitUnlocked = false; }
    else if (e.type === 'creationUnlocked') { _locked = false; _explicitUnlocked = true; }
    else if (e.type === 'creationLockConfig') {
      // Last-write-wins. Only fields actually present are updated, so a config event that sets
      // just a threshold doesn't silently reset `auto` (and vice versa).
      if (e.payload && Object.prototype.hasOwnProperty.call(e.payload, 'auto')) _cfgAuto = e.payload.auto;
      if (e.payload && Object.prototype.hasOwnProperty.call(e.payload, 'threshold')) _cfgThreshold = e.payload.threshold;
      _explicitUnlocked = false;   // re-configuring re-arms: a DM setting a new threshold means "this applies again"
    }
    else if (e.type === 'campaignBound') _campaignBound = true;
    else if (!e.noLock) _spent += _spendCost(e);
    // THE AUTOMATIC THRESHOLD LOCK WAS RETIRED HERE (feat/creation-ceiling, owner decision R3).
    //
    // It used to read:  if (_autoArmed && !_explicitUnlocked && _spent > _thr) _locked = true;
    //
    // That is the bug this change exists to kill. Creation ended by INFERENCE — the first time
    // cumulative spend crossed a threshold, silently, with no user action and no way back. A player
    // experimenting in the builder could permanently lock a character that had never been played, and
    // three live characters did exactly that (Moss Stormspud, Skylar, Caspian — locked at 84, 85 and
    // 87 AP against a 79 default that was never any of their real budgets).
    //
    // Creation now ends only by an explicit `creationLocked` event — a person pressing a button. What
    // replaces the tripwire is a CEILING the player cannot cross by accident (see creationCeiling()):
    // the purchase is refused at the line and the tools offer the two real exits, rather than letting
    // them walk through it and silently changing their pricing on the other side.
    //
    // `_cfgAuto`, `_cfgThreshold` and `_campaignBound` are still tracked above: the threshold is now
    // the CEILING's figure (read via creationLockState/creationCeiling), and `campaignBound` still
    // marks real campaign membership for other callers. Only the automatic *locking* is gone.
  }
  return out;
}

/* =========================================================================
 * GOLD AND DOWNTIME — PACT's second and third currencies (Players Guide §2, §16)
 * -------------------------------------------------------------------------
 * "Talent is bought with three coins: power, gold, and the long patience of
 * practice." Every IN-PLAY purchase reads its gold price and downtime cost off
 * its AP cost, from one universal band (js/economy-bands.js). Creation purchases
 * are exempt and cost AP only.
 *
 * THREE THINGS THIS SECTION DELIBERATELY DOES NOT DO.
 *
 * 1. It does not touch compute(). Gold and downtime are a spending ledger beside
 *    the AP one, not an input to any derived statistic — no HP, AC, AP or warning
 *    depends on them. That is what keeps every function here additive and engine-
 *    parity-neutral, and it is why adding a band is not a DATA.version bump.
 *
 * 2. It does not enforce. Every function here QUOTES a price or TALLIES what was
 *    paid; none refuses a purchase. That is the owner's decision (tracked balance,
 *    soft warning) and it is also what the rules require: §16 gives the DM mentor
 *    discounts, outright waivers, and a coin-for-time trade, and §17 states plainly
 *    that "the DM can waive or reduce any cost at any time, AP, gold, or downtime".
 *    A tool that hard-blocked would be wrong about the rules, not merely strict.
 *
 * 3. It does not re-price history. A purchase's gold and downtime freeze onto its
 *    own event at the moment it is made, exactly as its AP `cost` already does —
 *    see the `gp`/`days` event fields below. §16: "Don't switch mid-game, or a
 *    purchase's price will move under the players' feet."
 *
 * GOLD AND DOWNTIME ARE NOT THE SAME SHAPE OF CURRENCY (owner, feat/tool-coin-time-costs
 * revision — the original two-pool-both-ways design below was corrected the same day it
 * first shipped, before any real campaign used it):
 *
 *   GOLD banks, per character, and is DM-authoritative in a campaign — "in a campaign
 *   world, the DM is the one who applies the money" (owner). Income lives in two places,
 *   precisely as AP does: player-side, as `wealth` events in a solo character's own LOG;
 *   or DM-side, server-only, in characters.gold, written exclusively through the
 *   award_gold() RPC and never by a player. wealthLedger() can only ever see the first,
 *   structurally — same limitation economy() has for DM-awarded AP, resolved the same
 *   way, by composing the two at display time via wealthWithDm(). Do not "fix" this by
 *   teaching wealthLedger() about the server; that would make it impure and double-count
 *   on every caller that already adds the DM pool itself (see earnedWithDm's header for
 *   the same argument made for AP).
 *
 *   DOWNTIME does not bank at all. It is a single window, declared for the WHOLE PARTY at
 *   once, that REPLACES the last declaration rather than adding to it: "the time should
 *   not keep adding up... spend it now or wait till another opportunity" (owner). So it
 *   has no per-character column on `characters` and no `award_*` RPC — see
 *   resolveDowntimeWindow() (below) for how a character's current window is resolved
 *   (campaign vs. solo), and campaign_downtime_declarations / declare_downtime() /
 *   get_downtime_window() in sql/rls-policies.sql for where and how the party-wide
 *   figure actually lives.
 * ========================================================================= */

/** Resolve the economy setting token ('off' | 'standard' | 'fast') for a campaign's
 *  `rules` object — or for a solo player's local settings object, which uses the same
 *  shape so one function serves both and the two cannot drift.
 *
 *  Unknown or absent → DATA.defaultEconomy ('off'). Deliberately fails CLOSED: a typo
 *  in a stored setting shows no prices rather than silently charging a campaign under a
 *  band nobody chose. */
export function economySetting(rules) {
  const t = rules && rules.economy && rules.economy.band;
  return Object.prototype.hasOwnProperty.call(DATA.economyBands, t) ? t : DATA.defaultEconomy;
}

/** The economy band a character carries in its OWN log, or null if it never set one.
 *
 *  A solo player has no campaign to hold the setting, and the character envelope's `rules`
 *  field is the rules-VERSION stamp, not a settings object — so the choice rides the LOG as
 *  an `econSetting` event. That makes it survive export, import, and the CharGen↔Live Sheet
 *  handoff for free, and makes it last-write-wins by replay like every other setting the log
 *  carries. The engine ignores the event everywhere else: it is not a `buy`, so it costs no
 *  AP, folds into no build, and trips no creation lock.
 *
 *  Last one wins — a player may switch bands on their own character; §16's "pick one and
 *  stick to it" is advice to a table, not something a single-player tool should enforce. */
export function logEconomySetting(events) {
  let found = null;
  (Array.isArray(events) ? events : []).forEach(e => {
    if (e && e.type === 'econSetting' && e.payload
        && Object.prototype.hasOwnProperty.call(DATA.economyBands, e.payload.band)) found = e.payload.band;
  });
  return found;
}

/** The band actually in force for a character, resolving the one precedence rule the three
 *  tools must not each invent for themselves:
 *
 *    a campaign that has resolved its rules  →  the CAMPAIGN's band, always
 *    anything else                           →  the character's own logged band, else 'off'
 *
 *  The campaign wins outright, and does so WITHOUT the character's logged setting acting as a
 *  fallback within an active campaign: the whole point of the DM's dial is that a player
 *  cannot opt their character out of the table's economy, and a stale `econSetting` from
 *  before the character joined must not resurface as a private band.
 *
 *  `campaignActive` is deliberately a caller-supplied flag rather than something inferred from
 *  campaignRules being truthy. The tools already distinguish "no campaign" from "campaign whose
 *  rules could not be read right now" (window._rulesStatus), and conflating them here would
 *  silently drop a campaign to its player's own band the moment the network hiccuped — the same
 *  failure mode the DM-AP chip's 'unavailable' state exists to prevent. When rules are
 *  unconfirmed, callers pass false and get the character's own setting, which is the honest
 *  local answer rather than a guess at the table's. */
export function resolveEconomySetting(opts) {
  const o = opts || {};
  if (o.campaignActive) return economySetting(o.campaignRules);
  return logEconomySetting(o.events) || DATA.defaultEconomy;
}

/**
 * resolveEconomyRules(opts) — the PRICING CONTEXT in force for a character: the resolved band, plus
 * this campaign's per-row cost customisation when (and only when) that campaign's rules are actually
 * in force. Pass the result anywhere a `settingOrRules` is taken — purchaseCost, priceLabel,
 * wealthLedger's `band`/`rules` — and customised prices follow automatically.
 *
 * THIS EXISTS FOR THE SAME REASON resolveEconomySetting() DOES, and was added after review found the
 * reason proving itself. That function's header calls band precedence "the one precedence rule the
 * three tools must not each invent for themselves". Per-row customisation has a second, parallel rule
 * — rowCosts apply only from a campaign that is both bound AND resolved — and this feature's first
 * revision hand-copied it into two tools instead of naming it here. The third site that needed it
 * (the DM Console's own roster ledger) was simply missed, with no error anywhere: it kept passing a
 * bare token, so a DM's roster showed a different downtime balance than the player's own sheet. One
 * owner makes that omission unrepresentable rather than merely unlikely.
 *
 * Returns a bare TOKEN when there is no customisation to apply — which is what makes "a solo player
 * cannot inherit a table's pricing" a property of the data shape rather than a check to remember.
 */
export function resolveEconomyRules(opts) {
  const o = opts || {};
  const band = resolveEconomySetting(o);
  const rc = o.campaignActive && o.campaignRules && o.campaignRules.economy
             && o.campaignRules.economy.rowCosts;
  return rc ? { economy: { band, rowCosts: rc } } : band;
}

/** The band descriptor for a setting token — {label, rows, blurb}. `rows` is null for
 *  'off'. Accepts a token OR an already-resolved rules object, so callers can pass
 *  whichever they have without each writing its own normalizing branch. */
export function economyBand(settingOrRules) {
  const t = (typeof settingOrRules === 'string') ? settingOrRules : economySetting(settingOrRules);
  return DATA.economyBands[t] || DATA.economyBands[DATA.defaultEconomy];
}

/** Is the gold-and-time economy switched on at all? The one predicate every tool should
 *  gate its price labels and wallet UI on, rather than each comparing tokens to 'off'. */
export function economyOn(settingOrRules) {
  const band = economyBand(settingOrRules);
  return !!(band && band.rows);
}

/* -------------------------------------------------------------------------
 * PER-BAND-ROW COST CUSTOMISATION  (feat/cost-customization, D-GH-2026-09-01)
 * -------------------------------------------------------------------------
 * A DM may re-price any ROW of the band their campaign plays on, independently
 * for gold and for downtime, by one of two methods (owner's choice A3/C3):
 *
 *   MULTIPLIER  {mode:'mult', value:2}    — 2x / 0.5x the row's list figure
 *   FLAT        {mode:'flat', value:500}  — an outright replacement price
 *
 * The two are mutually exclusive BY UI (a radio per row per currency), so there
 * is deliberately no precedence rule to remember here: whichever mode the stored
 * entry names is the one applied, and an absent/unknown mode falls through to
 * list price. Storing them as one {mode,value} pair rather than two nullable
 * fields is what makes "both at once" unrepresentable rather than merely
 * discouraged.
 *
 * WHERE IT LIVES.  campaigns.rules.economy.rowCosts[bandToken][rowKey], i.e.
 *
 *   economy: { band:'standard', rowCosts:{ standard:{ '15':{gp:{mode:'mult',value:2}} } } }
 *
 * Keyed by BAND TOKEN first on purpose. Standard and Fast have different
 * thresholds and different row counts (9 vs 8) and economy-bands.js is explicit
 * that one is not derivable from the other — so a DM who customises Standard and
 * later switches to Fast must not silently inherit Standard's numbers against
 * Fast's rows. No migration is needed for either: `rules` is a free-form JSON
 * column, and the `economy` block was deliberately nested (rather than a bare
 * `economyBand` key) with exactly this growth in mind.
 *
 * ROW KEY is the row's own `maxAp`, stringified, with the open-ended top row
 * keyed 'top'. Not the array index: an index would silently re-target every
 * customisation if a row were ever inserted into a band, whereas a threshold
 * that no longer exists simply stops matching, which is the safe failure.
 *
 * ROUNDING — one rule per currency, applied to both modes so a DM never has to
 * ask which mode they are in:
 *   gold  -> Math.round  (nearest gp; a flat figure is already an integer)
 *   days  -> Math.ceil   (a part-day of training still costs you the day, and
 *                         ceil never makes a multiplier cheaper than asked)
 *
 * THIS DOES NOT RE-PRICE HISTORY. Customisation feeds purchaseCost(), which is
 * the LIST price; _paidFor() still prefers the gp/days frozen onto each purchase
 * event. Changing a multiplier therefore moves future purchases only — the same
 * guarantee a band switch already carries (§16, "Don't switch mid-game, or a
 * purchase's price will move under the players' feet").
 */

/**
 * The downtime phrase for a CUSTOMISED band row, in the Players Guide's own vocabulary.
 *
 * Not formatDowntime(). That function deliberately renders anything under 60 days in weeks and days,
 * because it formats a summed BALANCE and its own comment explains why ("the same quantity in two
 * vocabularies, on the same screen"). Applied to a band row it causes precisely the clash it was
 * written to prevent: a row flat-set to 30 days would print "4 weeks 2 days" directly above Fast's
 * own 30-day row reading "1 month".
 *
 * So prefer the largest unit that divides EXACTLY, which is how every row in economy-bands.js is
 * already worded — 7→"1 week", 21→"3 weeks", 30→"1 month", 42→"6 weeks", 90→"3 months", 365→"1 year",
 * 730→"2 years" all reproduce their band's existing phrase verbatim. Anything that divides no unit
 * cleanly (a 10-day override, say) falls through to formatDowntime, which is the right voice for a
 * quantity the book has no word for.
 */
function _bandTimePhrase(days) {
  const d = Math.max(0, Math.round(Number(days) || 0));
  if (!d) return 'None';
  for (const [unit, size] of [['year', 365], ['month', 30], ['week', 7], ['day', 1]]) {
    if (d % size === 0) { const n = d / size; return n + ' ' + unit + (n === 1 ? '' : 's'); }
  }
  return formatDowntime(d);
}

/** The key a band row's customisation is stored under — its `maxAp`, or 'top'
 *  for the open-ended final row. */
export function bandRowKey(row) {
  return (row && row.maxAp != null) ? String(row.maxAp) : 'top';
}

/** The customisation map for one band token, pulled out of a rules/settings object.
 *  A bare token string carries no rules and therefore no customisation — callers
 *  that want customised prices must pass the rules object, not just the band. */
function _rowCustom(settingOrRules, token) {
  if (!settingOrRules || typeof settingOrRules === 'string') return null;
  const eco = settingOrRules.economy;
  const perBand = eco && eco.rowCosts;
  const m = perBand && perBand[token];
  return (m && typeof m === 'object') ? m : null;
}

/** Apply one currency's {mode,value} rule to a list figure. Unknown/absent mode,
 *  or a non-finite value, falls through to list — a malformed stored entry shows
 *  the book price rather than 0 gp, failing closed the same way economySetting()
 *  does on a typo'd band. Negative results clamp to 0: a purchase can be free but
 *  never pays the character. */
function _applyCostRule(listVal, rule, round) {
  if (!rule || typeof rule !== 'object') return listVal;
  // `typeof === 'number'` BEFORE any coercion, deliberately. Number(null), Number('') and Number([])
  // are all a perfectly finite 0, so a `Number.isFinite(Number(x))` guard fails OPEN on exactly the
  // malformed values a free-form JSON column is most likely to grow — a hand-edited row, or a future
  // writer using null to mean "unset" — and silently makes a whole band row free for every character
  // at that table. That is the opposite of this function's contract, and it shipped that way in this
  // feature's first revision; caught in review before merge.
  const v = rule.value;
  if (typeof v !== 'number' || !Number.isFinite(v)) return listVal;
  if (rule.mode === 'flat') return Math.max(0, round(v));
  if (rule.mode === 'mult') return Math.max(0, round((Number(listVal) || 0) * v));
  return listVal;
}

/**
 * The band's rows AS THIS CAMPAIGN PLAYS THEM — list rows with any per-row
 * customisation applied. null when the economy is off, matching economyBand().
 *
 * A customised row carries `listGp`/`listDays` (what the book says) and
 * `customised:true` alongside the effective `gp`/`days`, so a UI can show
 * "500 gp (list 350)" without re-deriving anything. Untouched rows are returned
 * BY REFERENCE, so `===` against the band table still identifies them.
 *
 * `time` is regenerated from the new `days` whenever days actually changes.
 * economy-bands.js stores the canonical integer and the guide's own phrase as two
 * separate fields, so a customised row that kept its original phrase would print
 * "6 weeks" next to a 21-day cost — the label would simply lie.
 */
export function effectiveBandRows(settingOrRules) {
  const token = (typeof settingOrRules === 'string') ? settingOrRules : economySetting(settingOrRules);
  const band = economyBand(token);   // one owner for the band lookup and its default fallback
  if (!band || !band.rows) return null;
  const custom = _rowCustom(settingOrRules, token);
  if (!custom) return band.rows;
  return band.rows.map(row => {
    const c = custom[bandRowKey(row)];
    if (!c || typeof c !== 'object') return row;
    const gp   = _applyCostRule(row.gp,   c.gp,   Math.round);
    const days = _applyCostRule(row.days, c.days, Math.ceil);
    if (gp === row.gp && days === row.days) return row;
    return Object.assign({}, row, {
      gp, days,
      time: (days === row.days) ? row.time : _bandTimePhrase(days),
      listGp: row.gp, listDays: row.days, customised: true,
    });
  });
}

/**
 * purchaseCost(ap, setting) — the gold and downtime a purchase costing `ap` AP demands.
 * The single pricing function; every tool label and every ledger charge goes through it.
 *
 * Returns null when the economy is off, which callers should read as "show no price at
 * all" — distinct from a zero-cost row, which means "this purchase is genuinely free"
 * and still prints (Tier 1 advances are free ON PURPOSE and the guide wants players to
 * see that: "Low tiers are nearly free, on purpose").
 *
 * Matching walks the rows in order and takes the first whose `maxAp` the cost does not
 * exceed; `maxAp: null` is the open-ended top row. A negative or zero AP cost — a
 * drawback's grant, a refund quote — takes the bottom row, i.e. free: you are not
 * charged coin and calendar for taking on a flaw.
 *
 * @param {number} ap      the purchase's AP cost
 * @param {string|object} settingOrRules  token, campaign rules, or local settings
 * @returns {{gp:number, days:number, time:string, row:object, band:string}|null}
 */
export function purchaseCost(ap, settingOrRules) {
  const t = (typeof settingOrRules === 'string') ? settingOrRules : economySetting(settingOrRules);
  // Rows come from effectiveBandRows(), not the raw band table, so any per-row customisation the
  // campaign has set is already folded in — see the block above. Passing a bare token yields the
  // book prices, which is what every caller that has no rules object to hand should get.
  const rows = effectiveBandRows(settingOrRules);
  if (!rows) return null;
  const n = Math.max(0, Math.ceil(Number(ap) || 0));
  const row = rows.find(r => r.maxAp === null || n <= r.maxAp) || rows[rows.length - 1];
  return {
    gp: row.gp, days: row.days, time: row.time, row, band: t,
    customised: !!row.customised,
    listGp: row.customised ? row.listGp : row.gp,
    listDays: row.customised ? row.listDays : row.days,
  };
}

/**
 * The gold and downtime actually PAID for one purchase event — the frozen figures if the
 * event carries them, otherwise today's list price for its AP cost.
 *
 * Why frozen fields win: a DM waiver, a mentor discount, or a coin-for-time trade all
 * produce a purchase that did not pay list price, and all three are explicit rules (§16).
 * Stamping the real figures onto the event is the same mechanism the AP `cost` field
 * already uses, so a later band change — or a DM switching Standard to Fast — cannot
 * retroactively rewrite what a character already spent.
 *
 * `gp`/`days` are read independently: a waived gold cost with the downtime still owed is
 * a perfectly ordinary DM ruling, so one may be frozen while the other falls through to
 * list price.
 */
function _paidFor(e, setting) {
  const list = purchaseCost(Number(e.cost) || 0, setting);
  if (!list) return null;
  const hasGp   = e && Object.prototype.hasOwnProperty.call(e, 'gp')   && e.gp   !== null && e.gp   !== undefined;
  const hasDays = e && Object.prototype.hasOwnProperty.call(e, 'days') && e.days !== null && e.days !== undefined;
  return {
    gp:   hasGp   ? (Number(e.gp)   || 0) : list.gp,
    days: hasDays ? (Number(e.days) || 0) : list.days,
    listGp: list.gp, listDays: list.days, time: list.time,
    discounted: (hasGp && (Number(e.gp) || 0) !== list.gp) || (hasDays && (Number(e.days) || 0) !== list.days),
  };
}

/**
 * wealthLedger(events, opts) — the gold-and-downtime ledger over a character's own LOG.
 * The exact counterpart of economy() for the other two currencies, and shaped to match it
 * so the tools' two ledger panels stay symmetrical.
 *
 * ONLY IN-PLAY PURCHASES ARE CHARGED. "Anything you buy when you first build your
 * character costs only AP" (§2) — so each purchase is charged if and only if the creation
 * lock was ALREADY set when it was made, read from the same _lockStates() timeline
 * _replay() folds the build with. This is why the creation exemption cannot drift out of
 * step with the rest of the engine: there is one definition of "in play", not two.
 *
 * Drawbacks are never charged. A drawback GRANTS AP rather than costing it, and coin and
 * calendar buy advancement — you do not pay a trainer to become asthmatic. Buyoffs, which
 * genuinely are in-play purchases with a real AP cost, ARE charged.
 *
 * GOLD AND DOWNTIME ARE NOT SYMMETRICAL (owner, feat/tool-coin-time-costs revision). Gold
 * banks — a `wealth` event's `gp` is player-side income and SUMS across every such event,
 * exactly like a DM's gold grant sums onto `characters.gold`. Downtime does not: "the time
 * should not keep adding up... spend it now or wait till another opportunity". So a `wealth`
 * event's `days` is NOT summed here at all — declaring a downtime window is a separate
 * concept, resolved by resolveDowntimeWindow() (below), which reads the LATEST such value
 * rather than a running total. This is the one place the same event type carries two
 * currencies with two different aggregation rules.
 *
 * @param {object[]} events   the character's LOG
 * @param {object} [opts]     {band} — setting token, campaign rules, or local settings
 * @returns {{on:boolean, band:string, gpSpent:number, daysSpent:number,
 *            gpGranted:number, entries:object[]}}
 */
export function wealthLedger(events, opts) {
  const _opts = opts || {};
  const setting = (typeof _opts.band === 'string') ? _opts.band : economySetting(_opts.band || _opts.rules);
  // PRICING CONTEXT (feat/cost-customization). `setting` is only a token, and a token carries no
  // per-row customisation — so a ledger built from one would quote book prices for a campaign that
  // has re-priced its band. Rebuild an explicit rules-shaped context instead of passing the caller's
  // object straight through: that keeps `band` authoritative on WHICH band is in force (its existing
  // precedence) while still picking up the rowCosts that came alongside it.
  const _src = (_opts.band && typeof _opts.band === 'object') ? _opts.band : _opts.rules;
  const _rc = _src && _src.economy && _src.economy.rowCosts;
  const priceCtx = _rc ? { economy: { band: setting, rowCosts: _rc } } : setting;
  const { evs, boughtOff, boonRemoved } = activeEvents(events);
  const on = economyOn(setting);
  const out = { on, band: setting, gpSpent: 0, daysSpent: 0, gpGranted: 0, entries: [] };
  if (!on) return out;

  const lockAt = _lockStates(evs);
  evs.forEach((e, i) => {
    // Player-side GOLD income only. Counted whether or not creation has ended: a starting
    // purse or a DM-blessed local adjustment is not a purchase and has no creation exemption
    // to respect. A `wealth` event's `days` (if present) is NOT read here — see the header
    // note above; resolveDowntimeWindow() handles that half of the same event.
    if (e.type === 'wealth') {
      out.gpGranted += Number(e.payload && e.payload.gp) || 0;
      return;
    }
    const isBuy = e.type === 'buy' && e.cat !== 'drawback';
    if (!isBuy && e.type !== 'buyoff') return;
    if (!lockAt[i]) return;                                     // creation purchase — AP only (§2)
    // A bought-off drawback / DM-removed boon drops out of the fold, but its coin and calendar
    // were still really spent — the same reasoning _spendCost() applies to its AP. So these are
    // charged, not skipped; the guards exist only to label the entry as lost.
    const lost = (e.type === 'buy') && ((e.cat === 'boon' && boonRemoved.has(i)) || boughtOff.has(i));
    const paid = _paidFor(e, priceCtx);
    if (!paid) return;
    out.gpSpent   += paid.gp;
    out.daysSpent += paid.days;
    // WHO READS `entries` (asked and answered 2026-08-19, so it isn't mistaken for dead weight later;
    // corrected same day once `ts` below stopped being test-only). wealthWithDm() reads it directly
    // now — `ts` is what lets it filter downtime spend to "since the current window opened" rather
    // than the ledger's all-time `daysSpent` total (see wealthWithDm's own header for why those must
    // differ). testing/scripts/economy-ui-e2e.mjs also reads it: `entries` is how the gate proves the
    // creation exemption (which purchases were charged, by name, not just how much), and `discounted`
    // is how it proves the freeze. Deleting either to tidy the API would delete both a real feature and
    // the test that guards it.
    //
    // `listGp`/`listDays` are still read by nothing but the deferred G2 task's future display — kept
    // for the same reason as before. _paidFor() has
    // to compute the list price regardless — it is both the fallback when an event carries no frozen
    // figures and the comparison that produces `discounted` — so surfacing it is two properties on an
    // object already being built, not extra work. They are the seam a "paid 175 gp (list 350)" display
    // would need, which is exactly what the deferred per-purchase-discount task (G2) would want; see
    // decisions/2026/D-GH-2026-08-19-tool-coin-time-costs.md, "Not done, deliberately". Trimming them
    // would save nothing measurable and cost that seam.
    out.entries.push({
      idx: i, cat: e.cat || e.type, label: e.label || (e.payload && e.payload.v) || e.refVal || '',
      ap: Number(e.cost) || 0, gp: paid.gp, days: paid.days, ts: Number(e.ts) || 0,
      listGp: paid.listGp, listDays: paid.listDays, discounted: paid.discounted, lost,
    });
  });
  return out;
}

/**
 * Would a purchase appended to this log RIGHT NOW be charged gold and downtime — i.e. has the
 * character finished creation?
 *
 * wealthLedger() answers this per past event; a tool's buy panel needs it for the next, not-yet-made
 * one, so it can quote a price the purchase will actually be charged (and stay silent during
 * creation, which costs AP only). Computed by running the same lock timeline over the log plus one
 * probe entry, so the quote a player sees before buying and the charge wealthLedger() applies after
 * are decided by one piece of code rather than two that agree today.
 *
 * The probe is a bare object with no type/cost, so it can neither trip the spend threshold itself nor
 * be mistaken for a real event; its only role is to give _lockStates() one more slot to report into.
 */
export function chargesGoldAndTime(events) {
  const { evs } = activeEvents(events);
  const st = _lockStates(evs.concat([{ type: '_probe', noLock: true }]));
  return !!st[st.length - 1];
}

/**
 * resolveDowntimeWindow(opts) — the downtime window in force for a character right now: how
 * many days are available, and the timestamp purchases must be made ON OR AFTER to count
 * against it. Mirrors resolveEconomySetting()'s precedence exactly, and for the identical
 * reason:
 *
 *   an active campaign with a resolved window  →  the CAMPAIGN's window, always
 *   anything else                              →  the character's own self-declared window, else none
 *
 * The campaign wins outright, without the character's own declaration acting as a fallback
 * within an active campaign — a player must not be able to sit on a bigger window than the
 * one the DM just declared for the whole party by holding onto a stale self-declaration.
 * `campaignActive` is caller-supplied for the same reason it is on resolveEconomySetting: a
 * network hiccup must fall back to the character's own honest local answer, not silently
 * read as "no window".
 *
 * CAMPAIGN: `opts.campaignWindow` is a pre-resolved {days, startTs} the caller fetched from
 * the campaign's downtime declarations — the party base plus this character's own bonus,
 * already summed. This function never talks to the network; composing that figure is the
 * DM Console's/Live Sheet's job (see js/campaign.js), exactly as dmAp/ignorePlayerAp are
 * resolved outside compute() and passed in.
 *
 * SOLO: derived from the character's own LOG — the LATEST `wealth` event that carries a
 * `days` field (present, even if 0 — see the `!= null` check below, which lets a player
 * explicitly close out a window without granting a new one). This is last-one-wins, NOT
 * summed, unlike that same event type's `gp` field (see wealthLedger()'s header for why the
 * two currencies disagree here): declaring a new window replaces the old one.
 *
 * Returns null when no window has ever been declared — nothing to spend against yet, which
 * wealthWithDm() reads as "every downtime purchase so far is an unfunded overdraft", the
 * same honest-zero-balance behaviour an unfunded gold wallet already has.
 */
export function resolveDowntimeWindow(opts) {
  const o = opts || {};
  if (o.campaignActive) return o.campaignWindow || null;
  let found = null;
  (Array.isArray(o.events) ? o.events : []).forEach(e => {
    if (e && e.type === 'wealth' && e.payload && e.payload.days != null) {
      found = { days: Number(e.payload.days) || 0, startTs: Number(e.ts) || 0 };
    }
  });
  return found;
}

/**
 * Compose a wealthLedger() with the DM-held gold pool and the resolved downtime window, for
 * display. The gold-and-downtime twin of earnedWithDm() — a campaign character's real
 * balance is server-side (characters.gold, and the campaign's downtime declarations), which
 * a pure log function structurally cannot see — but gold and downtime compose differently
 * from each other here, matching how differently they behave (owner, feat/tool-coin-time-costs
 * revision):
 *
 *   GOLD banks. `gpLeft` is ALL-TIME cumulative — (the ledger's own gpGranted, i.e. a solo
 *   player's self-declared income, plus any extra `dmGold`) minus ALL gold ever spent. This
 *   is exactly the original, unrevised behaviour; nothing about gold changed.
 *
 *   DOWNTIME does not bank. "The time should not keep adding up... spend it now or wait till
 *   another opportunity" — so `daysLeft` is `opts.window.days` minus ONLY the downtime spent
 *   ON OR AFTER `opts.window.startTs`, read from `ledger.entries` (each purchase's own `ts`),
 *   never from the ledger's all-time `daysSpent` total. That total is still returned, for
 *   history/ledger display — it is simply the wrong figure for "how much of THIS window is
 *   left", which is the only thing `daysLeft` means now.
 *
 * `opts.window` is resolveDowntimeWindow()'s return value. null (no window ever declared)
 * means `daysLeft` is 0 minus all-time downtime spend — every past downtime purchase reads
 * as an immediate, unfunded overdraft, matching how a gold wallet with nothing granted
 * already behaves.
 *
 * `gpLeft`/`daysLeft` may legitimately go NEGATIVE — that is the soft warning the tools
 * render, not an error state. A DM can hand a player an ability and settle the coin (or the
 * calendar) later, and §17 explicitly allows waiving costs after the fact; clamping to zero
 * here would hide exactly the overdraft a player needs to see.
 */
export function wealthWithDm(ledger, opts) {
  const _opts = opts || {};
  const dmGold = Number(_opts.dmGold) || 0;
  const l = ledger || {};
  const gpGranted = (Number(l.gpGranted) || 0) + dmGold;
  const gpSpent = Number(l.gpSpent) || 0;
  const daysSpent = Number(l.daysSpent) || 0;   // all-time total — history/display only, see header

  const win = _opts.window || null;
  const windowDays = win ? (Number(win.days) || 0) : 0;
  const entries = Array.isArray(l.entries) ? l.entries : [];
  const daysSpentInWindow = win
    ? entries.reduce((s, e) => s + (((Number(e.ts) || 0) >= (Number(win.startTs) || 0)) ? (Number(e.days) || 0) : 0), 0)
    : daysSpent;   // no window ever declared: every downtime purchase so far is unfunded

  return {
    gpGranted, gpSpent, gpLeft: gpGranted - gpSpent,
    windowDays, daysSpentInWindow, daysLeft: windowDays - daysSpentInWindow,
    daysSpent,
  };
}

/**
 * tradeCoinTime(cost, mode) — §16, "Trading coin for time". "Pay roughly three times the
 * gold to halve the downtime a purchase demands, or accept triple the downtime to cut its
 * gold cost by half."
 *
 * mode 'goldForTime' spends coin to buy back weeks; 'timeForGold' spends calendar to save
 * coin. Returns a fresh {gp, days} — the caller stamps it onto the purchase event as the
 * frozen `gp`/`days`, which is what makes the trade survive a later band change.
 *
 * Rounds gold UP and downtime DOWN to whole units, so the halving never hands the player a
 * fractional coin and never leaves a stray part-day on the calendar. "The rate is steep on
 * purpose: a convenience, never a shortcut" — and the guide's own framing ("roughly",
 * "the DM sets the exact exchange, and may refuse it outright") is why this returns a
 * suggestion the UI presents rather than a value it imposes.
 */
export function tradeCoinTime(cost, mode) {
  const r = DATA.economyTradeRates[mode];
  if (!r || !cost) return null;
  return {
    gp:   Math.ceil((Number(cost.gp)   || 0) * r.goldMult),
    days: Math.floor((Number(cost.days) || 0) * r.timeMult),
    mode,
  };
}

/**
 * walletState(events, o) and walletCheck(events, o) — the gold-and-downtime WALLET and the check of one purchase against it, as pure data.
 *
 * MOVED from the Live Sheet (refactor/engine-wallet-check, 2026-10-05), where it lived as _lsWallet(), _lsOfferTrade() and _lsWalletShort(), so CharGen's
 * after-lock purchases can show the same warning and trade offer from ONE implementation (plan docs/plans/2026-10-04-chargen-wallet-warning-q2.md; the same
 * move was made for priceOf and purchaseLegality, because a copy in each tool drifted both times). The tools keep only their own prompts (confirm boxes) around
 * the data. testing/scripts/engine-wallet-ci.mjs compares this with a frozen copy of the original over many wallets and quotes.
 *
 * o = { rules, campaignActive, campaignWindow, dmGold, quote }
 *   rules           the economy setting: a band token or campaign rules (what resolveEconomyRules() returns), as wealthLedger() reads it
 *   campaignActive  true only when the campaign's rules are CONFIRMED — the server-held inputs below are composed in ONLY then, because an unconfirmed
 *                   campaign must not have its gold silently counted as zero
 *   campaignWindow  {days, startTs} — the party-wide downtime window the server holds, or null
 *   dmGold          gold the DM holds for the character (characters.gold)
 *   quote           purchaseCost()'s answer {gp, days, time} for the purchase being checked (walletCheck only)
 *
 * walletState → {led, gpGranted, gpSpent, gpLeft, windowDays, daysSpentInWindow, daysLeft, daysSpent, on, band}.
 * walletCheck → {wallet, shortGold, shortTime, shortGp, shortDays, trade}:
 *   shortGold / shortTime  the quote exceeds what is left of that currency (a SOFT warning — a DM can waive or defer any cost, §17; never a block)
 *   shortGp / shortDays    by how much (0 when covered)
 *   trade                  the §16 coin-for-time offer, or null. Offered ONLY when it would help: short of exactly one currency AND the traded price would close
 *                          (the other currency can pay for it). {mode, gp, days, time}: the figures to freeze onto the purchase if the player accepts.
 * Prompt wording is deliberately not here: the data differs by nothing between tools, the words are each tool's own.
 */
export function walletState(events, o) {
  const _o = o || {};
  const led = wealthLedger(events, { band: _o.rules });
  const active = !!_o.campaignActive;
  const win = resolveDowntimeWindow({ events, campaignActive: active, campaignWindow: _o.campaignWindow || null });
  return Object.assign({ led }, wealthWithDm(led, { dmGold: active ? (_o.dmGold || 0) : 0, window: win }), { on: led.on, band: led.band });
}
export function walletCheck(events, o) {
  const _o = o || {};
  const wallet = walletState(events, _o);
  const q = _o.quote || null;
  if (!q) return { wallet, shortGold: false, shortTime: false, shortGp: 0, shortDays: 0, trade: null };
  const shortGold = q.gp > wallet.gpLeft, shortTime = q.days > wallet.daysLeft;
  let trade = null;
  if ((q.gp || q.days) && shortGold !== shortTime) {            // both fine, or both short — nothing to trade
    const mode = shortGold ? 'timeForGold' : 'goldForTime';
    const t = tradeCoinTime(q, mode);
    // the trade has to actually close, or it is worse than useless: offering "spend 3x the gold" to a player who still cannot afford it just adds a click
    if (t && !(t.gp > wallet.gpLeft || t.days > wallet.daysLeft)) trade = { mode, gp: t.gp, days: t.days, time: q.time };
  }
  return { wallet, shortGold, shortTime, shortGp: shortGold ? q.gp - wallet.gpLeft : 0, shortDays: shortTime ? q.days - wallet.daysLeft : 0, trade };
}

/**
 * formatDowntime(days) — a day count in the Players Guide's own vocabulary.
 *
 * The bands print "6 weeks", "3 months", "2 years"; a SUMMED balance rarely lands on a
 * band row, so this renders at most the two largest non-zero units (year, month, week,
 * day) — "1 year 4 months" rather than "500 days", which no player would parse at the
 * table. Month = 30 days and year = 365, matching js/economy-bands.js; the arithmetic is
 * a display convenience, not a calendar.
 */
export function formatDowntime(days) {
  const d = Math.round(Number(days) || 0);
  if (!d) return 'None';
  const sign = d < 0 ? '-' : '';
  let rem = Math.abs(d);
  const parts = [];
  // Under two months, skip the month unit entirely and render in weeks. Without this, a 42-day
  // balance printed "1 month 1 week" while the band row it came from says "6 weeks" — the same
  // quantity in two vocabularies, on the same screen. The bands themselves only reach for months
  // at 90 days, so this threshold keeps the summed balance speaking the band's own language.
  const units = rem < 60 ? [['week', 7], ['day', 1]] : [['year', 365], ['month', 30], ['week', 7], ['day', 1]];
  for (const [unit, size] of units) {
    const n = Math.floor(rem / size);
    if (n) { parts.push(n + ' ' + unit + (n === 1 ? '' : 's')); rem -= n * size; }
    if (parts.length === 2) break;
  }
  return sign + parts.join(' ');
}

/** "12 AP · 350 gp · 6 weeks" — the one-line price label every tool shows on a purchasable
 *  item, built here so the three tools cannot format it three different ways. Falls back to
 *  the AP alone when the economy is off, and omits a zero cost rather than printing
 *  "0 gp · None", which reads as missing data rather than as free. */
export function priceLabel(ap, settingOrRules) {
  const n = Number(ap) || 0;
  const bits = [n + ' AP'];
  const c = purchaseCost(n, settingOrRules);
  if (c) {
    if (c.gp) bits.push(c.gp.toLocaleString() + ' gp');
    if (c.days) bits.push(c.time);
    if (!c.gp && !c.days) bits.push('free of coin and time');
  }
  return bits.join(' · ');
}

// Replay an append-only event log onto build `b` in place (shared by foldBuild
// and rebuildStateFromEvents). Returns the activeEvents() snapshot it resolved
// ({evs, boughtOff}) so callers can tally the economy via _economyFrom() without
// making activeEvents() scan the whole log a second time.
//
// creationLocked bookkeeping (D-GH31/D-GH32): a one-way ratchet tracking whether creation
// pricing is still available at each point in the LOG, in LOG order — locked by an
// explicit `creationLocked` event (always, unconditionally — this is the primary intended
// trigger, e.g. a "Finalise character" button), or inferred once cumulative AP spend
// exceeds DATA.level1AP AND the character has a `campaignBound` event somewhere earlier
// in the LOG (D-GH32: a locally-only, never-campaign-bound character never auto-locks via
// the threshold — only an explicit creationLocked event can lock it). If `campaignBound`
// occurs AFTER spend has already crossed the threshold, it fires the automatic lock
// retroactively, right at the point of binding (not applied to purchases before it).
// Mirrors economy()'s spent accounting via the shared _spendCost() helper (drawback buys never
// count as spend); kept here, not in economy(), because economy() only returns final totals and
// this needs the running value at each event. racial-trait purchases are tagged with the locked
// state AS OF JUST BEFORE that purchase (not after), so a purchase whose own cost crosses the
// threshold still prices as the one that crossed it, not as already-locked — matching this
// codebase's existing "prices freeze at time of purchase" rule (see priceOf() in the Live Sheet
// tool). NOTE: `campaignBound` (real cloud-campaign membership, gating this mechanism) is distinct
// from campaign restrictions/rules: real campaign membership today lives only as a `campaign_id`
// column in Supabase, invisible to pure LOG replay, which is exactly why a LOG-level `campaignBound`
// event is needed here at all. (The old local `cat:'campaign'`/`b.campaign` PACTRULES code-paste
// feature was retired in refactor/retire-pactrules-code; any legacy `cat:'campaign'` event now
// replays inert via the missing-mutator no-op below.)
//
// e.noLock: an event (buy/buyoff/names) may opt its own cost OUT of the automatic
// threshold accumulation below — real AP accounting (economy()) is unaffected, this
// ONLY excludes the cost from counting toward crossing DATA.level1AP. For a one-shot
// import/creation burst (e.g. a future CharGen-style export) whose total legitimately
// exceeds the anchor (a higher-level starting character), tagging every event in that
// burst noLock:true keeps it from self-triggering the automatic lock before an
// explicit creationLocked event (or genuine later spending) actually earns it.
//
// PRECEDENCE (D-GH-2026-08-02-creation-lock-switch; documented as a hard rule so it can't drift).
// Two lock mechanisms coexist and behave differently — do not collapse them:
//   * EXPLICIT — `creationLocked` / `creationUnlocked`, resolved in LOG order, last-write-wins.
//     `creationLocked` is a one-way ratchet ONLY in the sense that nothing except a later
//     `creationUnlocked` reopens it; the pair is a two-state toggle, not an irreversible flag.
//   * AUTOMATIC — spend past a threshold. Derived fresh on every replay, so it is inherently
//     reversible: undo the purchase that crossed the threshold and it un-fires. Armed by
//     `creationLockConfig{auto:true}`, or — when no config event exists at all — by `campaignBound`
//     alone (the historical behaviour, asserted by fixtures EV-003/EV-007/EV-009; changing this
//     default would break them, so it is load-bearing, not incidental).
//   * `creationLockConfig{auto,threshold}` — last-write-wins, per-field (a config setting only
//     `threshold` leaves `auto` as it was). `threshold:null`/absent means DATA.level1AP.
//   * A `creationUnlocked` SUPPRESSES the automatic lock as well as clearing the explicit one,
//     until a later `creationLocked` or `creationLockConfig` re-arms. Without this, unlocking a
//     character already over the threshold would be a no-op — it would re-lock on the same pass.
//     This is a deliberate choice, NOT the same thing as raising the threshold: unlock grants
//     open-ended creation room; raising the threshold grants a specific amount.
// Everything above changes only WHEN the lock flips. It never changes the freeze-at-purchase
// guarantee: `_wasLocked` is still captured before the event advances state, so a purchase is
// always priced at the lock state in force at the moment it happened.
//
// Single pass: the lock/spend bookkeeping for event i never depends on anything the build-mutation
// half of the loop does, so both run interleaved per-event rather than as two separate passes over
// `evs` — `_wasLocked` is captured before advancing state for this event, same as before.
//
// `onApplied` (optional) fires once per event that actually reached the build mutators, as the last
// thing in the loop body, with (event, build, wasLocked). It exists for repriceDraft() below and is
// deliberately placed AFTER the MUT call so a caller sees the build with that event applied. Events
// `_replay` short-circuits past (name/names/non-buy/bought-off drawback) never fire it — none of them
// changes what the build COSTS, so a re-pricing caller has nothing to do for them. foldBuild() and
// rebuildStateFromEvents() pass two arguments, so this is inert for every existing caller.
//
// It is a pure observer: the return value is ignored, and `_spent` keeps accumulating the costs the
// log arrived with. That is deliberate and load-bearing for repriceDraft() — the lock position must be
// read from what was actually paid, never from what a caller is in the middle of rewriting, or the two
// chase each other (see repriceDraft's "ALL-OR-NOTHING" note for what that cost the first time).
function _replay(b, log, onApplied) {
  const ae = activeEvents(log);
  const { evs, boughtOff, boonRemoved, boonRefunded, drawRemoved } = ae;
  // Stamp the lost-purchases list straight from activeEvents()'s own FIFO match (feat/ledger-show-
  // lost-purchases) — same idea as _raceTraitLocked/_vigorRankTier just below: record log-only context
  // on the build so compute(), which only ever sees `b`, can itemize it without re-deriving anything.
  b._lostPurchases = ae.lost;
  // Same idea for the campaign-house-rules DM events (D-GH-2026-10-13-campaign-house-rules): compute() itemises
  // them on a display-only "DM adjustments" line. Only stamped when there is something to show, so a log without
  // these events folds to exactly the build it always did.
  if (ae.dmAdjustments.length) b._dmAdjustments = ae.dmAdjustments;
  // One trailing inert probe, so the slot past the last event carries the lock state AFTER the whole
  // log (the state entering each real event is unchanged by an appended probe). Same trick as
  // creationLockState() — needed because a log whose final event is `creationLocked` is locked, yet no
  // real event "enters" that state.
  const _lockAt = _lockStates(evs.concat([{ type: '_probe', noLock: true }]));
  // fix/creation-score-refund (owner rule 2026-11-26): the highest score each ability has held SINCE CREATION WAS LOCKED.
  // While a character is still being created, every score can be raised or lowered with the AP fully returned, so nothing is
  // remembered; from the lock on, a lowering pays nothing back (the score at the lock counts as held). A creationUnlocked
  // forgets it again. Kept in a local and re-stamped on the build after every event, so a `patch` event (Object.assign onto
  // the build) cannot wipe or lower it by carrying a `statsHigh` of its own.
  const _hi = {};
  const _trackHigh = (locked) => {
    for (const a of ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'])
      _hi[a] = locked ? Math.max(_hi[a] || 10, Number(b.stats && b.stats[a]) || 10) : 10;
    b.statsHigh = _hi;
  };
  for (let _i = 0; _i < evs.length; _i++) {
    const e = evs[_i];
    const _wasLocked = _lockAt[_i];
    // Before the mutator, so the score a locked event is about to lower (including one from a base snapshot) counts as held.
    _trackHigh(_wasLocked);
    // fix/creation-lock-enforcement: freeze creation-time Vigor at the lock. CharGen writes Vigor during
    // creation as a `patch` of `hardy`, not as cat:'vigor' events, so those ranks never got a
    // _vigorRankTier stamp and compute() priced them at TODAY's tier — every Hit-Dice tier gained after
    // creation re-priced Vigor the player had already paid for. A draft has no frozen prices (what you
    // pay is what it costs to build today), so unstamped ranks are left alone until the lock; from the
    // first locked event on, any rank still without a stamp is stamped at the tier it holds right now,
    // BEFORE this event's mutator runs — so an HD purchase can never raise the price of the ranks that
    // preceded it. Ranks bought through cat:'vigor' are already stamped and are not touched.
    if (_wasLocked && (b.hardy || 0) > 0) _fillVigorStamps(b);

    if (e.type === 'name') { b.name = e.name; continue; }
    if (e.type === 'names') { MUT.names(b, e); continue; }   // names take the whole event
    // dmHouseRules (D-GH-2026-10-13-campaign-house-rules): a DM's per-character house-rule OVERRIDE layer for one
    // campaign. Snapshot semantics — the last DM-stamped event for a campaignId IS that campaign's override layer.
    // It changes no field of the build directly: resolveHouseRules() reads it, and only while the character is
    // in that campaign (b._hrCtx.campaignId). A copy, never the event's own object (fix/patch-fold-aliasing).
    if (e.type === 'dmHouseRules') {
      if (e.dmEdit === true && typeof e.campaignId === 'string' && e.campaignId && !_HR_BAD_KEYS.has(e.campaignId)
          && e.overrides && typeof e.overrides === 'object' && !Array.isArray(e.overrides))
        // Copy-on-write: never write into a map someone else may hold (repriceDraft() seeds the final snapshot).
        b._dmHouseRulesByCampaign = Object.assign({}, b._dmHouseRulesByCampaign || {}, { [e.campaignId]: clone(e.overrides) });
      continue;
    }
    if (e.type !== 'buy') continue;                          // award/buyoff/dmRemoveBoon affect economy only
    if (e.cat === 'drawback' && boughtOff.has(_i)) continue;   // bought off: removed (this specific purchase, not the value)
    // Taken back by the DM (dmRemoveDrawback / dmRefundBoon, matched by seq in activeEvents()): out of the fold.
    if (e.cat === 'drawback' && drawRemoved.has(_i)) continue;
    if (e.cat === 'boon' && boonRefunded.has(_i)) continue;
    // DM-removed boon (feat/dm-edit-events): suppressed from the fold only — its cost stays counted in
    // _spendCost() above (already ran for this event, unconditionally) because removal grants no refund.
    // The mirror image of the drawback buyoff line above: THERE the AP comes back, HERE it never does.
    if (e.cat === 'boon' && boonRemoved.has(_i)) continue;
    if (e.cat === 'racial' && e.payload && e.payload.v)
      (b._raceTraitLocked = b._raceTraitLocked || {})[e.payload.v] = _wasLocked;
    // Stamp each NEW Vigor rank with the tier it was bought at, so compute() can price it at what the
    // player actually paid instead of re-pricing the whole stack at today's tier. Same idea as
    // _raceTraitLocked just above — record the purchase context on the purchase — but Vigor is a COUNT
    // rather than a list of named items, so the stamp is an array indexed by rank. Read before the
    // mutator runs, which is the only point where the previous rank total is still visible.
    if (e.cat === 'vigor' && e.payload) {
      const _from = b.hardy || 0, _to = Math.max(0, Math.floor(Number(e.payload.to)) || 0);
      const _tier = _tierForHD(b.hd || 1);
      b._vigorRankTier = (b._vigorRankTier || []).slice(0, _to);
      for (let n = _from + 1; n <= _to; n++) b._vigorRankTier[n-1] = _tier;
    }
    // Record WHICH drawback slots a DM imposed (dmEdit is stamped server-side, so the client cannot forge
    // it). MUT.drawback keeps only the name, so without this compute() cannot tell imposed from chosen.
    // Read before the mutator runs, while b.drawbacks.length is still this drawback's future index.
    // "Imposed" means dmEdit AND pays no AP (cost >= 0): the cap exemption rests on there being no AP loan
    // to police, and the server does not check a drawback's cost, so a dmEdit event that DID grant AP
    // (cost < 0) must stay capped (code review of D-GH-2026-09-30-imposed-drawback-cap-bypass).
    if (e.cat === 'drawback' && e.dmEdit && (Number(e.cost) || 0) >= 0)
      (b._imposedDrawbackIdx = b._imposedDrawbackIdx || []).push((b.drawbacks || []).length);
    // The indices are positions in b.drawbacks, so a legacy `patch` that replaces the whole list (the LS-001
    // bundle shape) invalidates them — reset rather than let them land on whatever now sits at that slot.
    if (e.cat === 'patch' && e.payload && e.payload.patch && 'drawbacks' in e.payload.patch)
      b._imposedDrawbackIdx = [];
    // A patch that LOWERS hardy drops the stamps of the ranks it removed, as the cat:'vigor' branch above
    // does — otherwise re-raising it later would inherit a stale tier for a rank bought again.
    if (e.cat === 'patch' && e.payload && e.payload.patch && 'hardy' in e.payload.patch && Array.isArray(b._vigorRankTier))
      b._vigorRankTier = b._vigorRankTier.slice(0, Math.max(0, Math.floor(Number(e.payload.patch.hardy)) || 0));
    (MUT[e.cat] || (() => {}))(b, e.payload || {});
    _trackHigh(_wasLocked);
    if (onApplied) onApplied(e, b, _wasLocked);
  }
  // Lock state after the whole log, for compute(): a cross-species trait added to a LOCKED build (the
  // candidate purchaseLegality() prices) has no _raceTraitLocked entry yet, and this is what tells
  // compute() it is being bought in play. Derived on every fold, never saved — like every `_` key here.
  b._creationLocked = !!_lockAt[evs.length];
  _trackHigh(b._creationLocked);
  if (b._creationLocked && (b.hardy || 0) > 0) _fillVigorStamps(b);
  // single-instance proficiency lists never hold duplicates. Factored into _dedupeProfLists() (just
  // above baseBuild()) so repriceDraft() can apply the SAME nine lists mid-walk — see its call site.
  // Set-based dedupe keeps the same first-occurrence-wins ORDER as the previous
  // `filter((v,i) => arr.indexOf(v) === i)` form (Set iteration order is insertion order) but runs in
  // O(n) instead of O(n²) — the old form re-scanned the whole array once per element, which dominated
  // replay cost on long logs (a 2000-event log spent most of _replay() in these nine indexOf sweeps).
  // Equivalent here because these lists hold STRINGS: the one case where the two forms differ is NaN
  // (indexOf can never match it, so the old form dropped every NaN; Set's SameValueZero keeps one),
  // which a proficiency-name list cannot contain.
  _dedupeProfLists(b);
  // half-casters can't hold cantrips
  (b.traditions || []).forEach(t => (t.disciplines || []).forEach(d => {
    if (d && (DATA.noCantrip || []).indexOf(d.name) >= 0) { d.cantrips = 0; d.cantripNames = []; }
  }));
  return ae;
}

// creationLockThreshold(campaignRules): the AP-spent figure past which the automatic creation
// lock fires for a character in this campaign. Callers stamp the result into a character's log
// as a `creationLockConfig{threshold}` event; the engine's replay never reads campaign settings
// directly (that would break pure-log-replay and make old logs re-price under today's settings).
//
// WHICH CURVE — this is the whole point of the function. The lock asks "has this character
// finished being built?", a question about SPEND, so the threshold must come from the level-BUDGET
// curve (cumulative AP a complete level-N build has spent): Standard L1 = 79, Generous L1 = 83.
// It must NOT come from the award pace (AP per SESSION, ~7 — PACT awards by the session, not by
// the level) and must NOT come from the Guide's pregen-roster totals (the twenty Emberwatch sample
// characters, "1st-level recruit (50 AP) to 20th-level archmage (491 AP)" — a cast list, not a
// curve). Those totals used to BE `DATA.apByLevel`, which is why this function was originally
// written to override a wrong default; fix/ap-budget-curve-standard replaced the ladder with the
// Standard budget curve, so `DATA.level1AP` is now 79 and the fallback below is correct by default
// rather than merely tolerable. Conflating the three is a documented trap — see
// D-GH-2026-07-14-advancement-tracks ("Conflating them was a real error in two of the reviews").
//
// This function still earns its keep: it honours a campaign that TUNED its curve (Generous → 83,
// or any custom {l1, inc}), falling back to DATA.level1AP — the Standard L1 — when there is no
// campaign or the campaign never tuned one.
export function creationLockThreshold(campaignRules) {
  const curve = campaignRules && campaignRules.levelBudgetCurve;
  const l1 = curve && Number(curve.l1);
  return (Number.isFinite(l1) && l1 > 0) ? l1 : DATA.level1AP;
}

// foldBuild(events): the Live Sheet's fold — build a character from a blank
// level-1 base by replaying the whole event log; budget = total AP earned.
export function foldBuild(events) {
  const log = (Array.isArray(events) ? events : []).filter(Boolean);
  const b = baseBuild();
  const ae = _replay(b, log);        // reuse _replay's snapshot instead of re-deriving it via economy(log)
  // AWARDS ONLY (v0.355). economy().earned = awards + drawbackEarned, and compute() derives the
  // drawback grant itself from b.drawbacks — so handing it `earned` would grant every drawback twice.
  // Subtract here rather than teaching economy() a second "earned" figure: the frozen ledger's `earned`
  // is what the DM Console and Live Sheet display and must keep meaning "everything this LOG earned".
  const _eco = _economyFrom(ae.evs, ae.boughtOff, ae);
  // DM discounts are their own pool (b.dmDiscount), like the drawback grant: compute() adds it to
  // spendable OUTSIDE the ignorePlayerAp bracket, so it must not ride in on the awards-only budget.
  b.budget = _eco.earned - _eco.drawbackEarned - _eco.discounted;
  b.dmDiscount = _eco.discounted;
  _coerceFoldedNumerics(b);
  return b;
}

// Numeric build fields are numbers by the time a UI reads them (fix/xss-unescaped-build-fields).
//
// MUT.patch is Object.assign(b, clone(p.patch)), so a hostile saved LOG can park an HTML string in any field a
// patch event may carry. compute() coerces its own COPY (the list near the top of compute()), but the build the
// tools read for display comes straight from here, and several of them concatenate hd/languages/ki/sorcery/
// hardy/tough/attune and traditions[].rank / disciplines[].slots/known/cantrips/pactSlots/arcanum[] into
// innerHTML. Coerce once, at the fold's output, with exactly the rules compute() applies — so compute() of the
// coerced build is identical to compute() of the raw one (same list, same clamp), and honest data is untouched.
// Never touches the events; b is the fold's own fresh object (patches are cloned in), so in-place is safe.
const _FOLD_NUMERIC = ['hardy','tough','gold','extraClasses','dabblerCantrips','languages','budget','profBonus','attune','ki','sorcery'];
function _coerceFoldedNumerics(b) {
  for (const k of _FOLD_NUMERIC) b[k] = Number(b[k]) || 0;
  b.hd = Math.min(20, Math.max(1, Math.floor(Number(b.hd) || 1)));
  const arr = (v, n) => { const a = Array.isArray(v) ? v : []; const o = []; for (let i = 0; i < Math.max(n, a.length); i++) o.push(Number(a[i]) || 0); return o; };
  if (Array.isArray(b.traditions)) for (const t of b.traditions) {
    if (!t || typeof t !== 'object') continue;
    if ('rank' in t) t.rank = Number(t.rank) || 0;
    if (Array.isArray(t.disciplines)) for (const d of t.disciplines) {
      if (!d || typeof d !== 'object') continue;
      if ('cantrips' in d) d.cantrips = Number(d.cantrips) || 0;
      if ('pactSlots' in d) d.pactSlots = Number(d.pactSlots) || 0;
      if ('slots' in d) d.slots = arr(d.slots, 9);
      if ('known' in d) d.known = arr(d.known, 9);
      if ('arcanum' in d) d.arcanum = arr(d.arcanum, 4);
    }
  }
}

// isCreationDraft(events): has the creation lock fired at any point in this log?
//
// "Draft" is the whole basis on which repriceDraft() decides whether it may touch anything, and it is
// derived state (D5) rather than a stored flag, so it belongs here next to _replay rather than being
// re-derived by each caller from spend and thresholds. Exported so gates can assert the reconciliation
// invariant on exactly the logs it applies to — an earlier version of the fuzzer approximated this as
// "could the lock fire", which excluded every CharGen-shaped log, since _cgEnsureLockArmed() stamps
// creationLockConfig{auto:true} into all of them.
export function isCreationDraft(events) {
  const log = (Array.isArray(events) ? events : []).filter(Boolean);
  // Read the state AFTER the last real event, via the same inert probe chargesGoldAndTime() uses.
  //
  // This used to walk _replay()'s per-event callback and ask whether any event was ENTERED already
  // locked — which cannot see a lock that is the FINAL event, because no later event exists to enter.
  // That was survivable while the automatic tripwire existed, since spend usually crossed the line
  // partway through a log. It is NOT survivable now: with the tripwire retired (feat/creation-ceiling),
  // the only way to lock is pressing "Finish creating", and that event is almost always the last one.
  // A player would finish creation, save, reload — and be a draft again, with repriceDraft() free to
  // rewrite the very prices the lock exists to freeze. Caught by CI's tool-pricing gate.
  const { evs } = activeEvents(log);
  const st = _lockStates(evs.concat([{ type: '_probe', noLock: true }]));
  return !st[st.length - 1];
}

// creationLockState(events): the creation-lock picture for one character's log, in one call —
// `{locked, armed, confirmed, threshold, spentTowardThreshold, remainingToThreshold}`.
//
// WHY THIS IS AN ENGINE EXPORT and not a third hand-written copy. CharGen and Live Sheet each carry
// their own `_creationLockState()` that scans the log for `creationLockConfig` and resolves
// armed/threshold with the same last-write-wins-per-field rule `_lockStates()` uses. Those two are
// already duplicates of each other; DM Console needing the same answer would have made three. This
// project's recurring failure is exactly that shape — a canonical rule extended once while
// hand-written mirrors of its older form quietly keep the old behaviour (see the round-6 note in
// `docs/sessions/2026-08-27-feature-hd-gate.md`, where a correct engine fix left two tool-layer copies
// stale). One export, and the two existing copies can be collapsed onto it as a follow-up.
//
// `locked` is authoritative: it comes from the same `_lockStates()` timeline compute()'s racial-trait
// pricing reads, so it can never disagree with the pricing actually applied. `threshold` is the figure
// in force (an explicit `creationLockConfig{threshold}`, else `DATA.level1AP`), and `confirmed` says
// which of those two it is — a caller can then distinguish "measured against this character's own
// number" from "measured against the engine default", which is precisely the distinction that made two
// live characters lock against 79 when their campaign's figure was 83.
//
// Pure and additive: reads only the log, changes no compute() output, so it needs no `DATA.version`
// bump.
//
// ⚠ `spentTowardThreshold` IS NOT `economy().spent`, AND MUST NOT BE DISPLAYED AS "AP spent".
// It is the lock's own accounting: the figure `_lockStates()` compares against the threshold, which
// deliberately EXCLUDES every event tagged `noLock` — and CharGen tags its entire creation burst that
// way (D-GH34, so an imported higher-budget character can't self-trip the lock partway through a
// synthetic ordering). The practical effect is stark: measured on the live character Anders Pipeleaf,
// this reads **0** while `economy().spent` reads **67**. Both are correct for their own question.
// Named the long way precisely so the two can't be confused at a call site — a number that means one
// thing being rendered as if it meant another is the exact failure this codebase keeps paying for.
export function creationLockState(events) {
  const log = (Array.isArray(events) ? events : []).filter(Boolean);
  const { evs } = activeEvents(log);
  let armed, thr = null, spent = 0;
  for (const e of evs) {
    if (e.type === 'creationLockConfig' && e.payload) {
      if (Object.prototype.hasOwnProperty.call(e.payload, 'auto')) armed = e.payload.auto;
      if (Object.prototype.hasOwnProperty.call(e.payload, 'threshold')) thr = e.payload.threshold;
    } else if (!e.noLock) spent += _spendCost(e);
  }
  const threshold = (thr == null) ? DATA.level1AP : thr;
  // `locked` is the state AFTER the last real event, obtained the way chargesGoldAndTime() already
  // does it: run the timeline over the log plus one inert probe, and read the probe's slot.
  //
  // NOT `!isCreationDraft(log)`, which was wrong here and was caught only by driving the real console:
  // _lockStates() reports the state ENTERING each event, so a log whose FINAL event is `creationLocked`
  // has no later slot carrying the lock, and isCreationDraft() reports it as still a draft. The live
  // characters that exposed nothing are the ones that happen to have purchases after their lock.
  const _st = _lockStates(evs.concat([{ type: '_probe', noLock: true }]));
  return {
    locked: !!_st[_st.length - 1],
    armed: armed === undefined ? null : !!armed,   // null = not configured (legacy campaignBound path)
    confirmed: thr != null,                        // false = falling back to the engine default
    threshold,
    spentTowardThreshold: spent,
    remainingToThreshold: threshold - spent,
  };
}

// postLockAllowance(rules) — what a character may BUY after creation that GRANTS AP.
//
// A drawback, Martial binding and Magical binding each hand the player AP, and after the creation lock only the DM is meant to award AP. So in a CAMPAIGN all three are
// refused once a character is locked, unless that campaign opts in, separately: `rules.postLockDrawbacks` for drawbacks, `rules.postLockBindings` for Martially / Magically
// Bound (owner decision 2026-10-05, option X1). Only an explicit `true` allows it; a missing key (every campaign created before this existed) means refused.
// A SOLO character (`rules` null — no campaign, so no DM to award AP or to tick the box) may take all three (owner AA2, 2026-10-05).
export function postLockAllowance(rules) {
  if (rules == null) return { drawbacks: true, bindings: true };
  const r = typeof rules === 'object' ? rules : {};
  return { drawbacks: r.postLockDrawbacks === true, bindings: r.postLockBindings === true };
}

// The 2024 PHB language list — the suggestions a language-name field offers when no campaign has set
// its own. Display-only: compute() prices the language COUNT and never reads a name, so editing this
// list is not a rules change (no DATA.version bump).
export const STANDARD_LANGUAGES = Object.freeze(["Common","Common Sign Language","Draconic","Dwarvish","Elvish",
  "Giant","Gnomish","Goblin","Halfling","Orc","Abyssal","Celestial","Deep Speech","Druidic","Infernal","Primordial",
  "Sylvan","Thieves' Cant","Undercommon"]);

// campaignLanguages(rules) — the language names a character may pick in this campaign
// (feat/campaign-language-list). The DM sets `rules.languages = {list:[...], strict:bool}` in DM Console.
//   list    — the suggestions to offer: the campaign's own list, or STANDARD_LANGUAGES when it set none.
//   custom  — true when the campaign supplied its own list.
//   strict  — the DM's "only allow languages on this list" switch: a NEWLY named off-list language is
//             refused. A name already locked into a character is never refused (a language can't be
//             unlearned, so refusing it would leave that character unable to save) — callers only flag it.
//   checked — whether off-list names are worth flagging at all: false with no campaign list and strict
//             off, which is the pre-feature behaviour (free text, no note).
//   isListed(name) — case-insensitive membership test (surrounding whitespace ignored); a blank name counts as listed. A name also counts
//             as listed when it equals a list entry with its trailing "(note)" groups removed ("Haldeni" for "Haldeni (default)").
export function campaignLanguages(rules) {
  const cfg = (rules && typeof rules === 'object' && rules.languages && typeof rules.languages === 'object') ? rules.languages : {};
  const seen = new Set(), own = [];
  (Array.isArray(cfg.list) ? cfg.list : []).forEach(n => {
    // Markup characters are stripped: these names are DM-typed and render in players' browsers (REV-12).
    const t = String(n == null ? '' : n).replace(/[<>"&]/g, '').replace(/\s+/g, ' ').trim(), k = t.toLowerCase();
    if (t && !seen.has(k)) { seen.add(k); own.push(t); }
  });
  const custom = own.length > 0, list = custom ? own : STANDARD_LANGUAGES.slice();
  const keys = new Set(list.map(n => n.toLowerCase()));
  // fix/strict-language-note-match: a list entry may carry notes in trailing brackets ("Haldeni (default)", "Aelvish (Elven dialect)
  // (Elven rule)"). The plain name a player types ("Haldeni", "Aelvish") is that language, so it is listed too. Only TRAILING bracket
  // groups come off, and an entry that is nothing but a note adds no key. The exact match above is unchanged, and whatever the player
  // typed is what gets stored.
  const plainKeys = new Set();
  list.forEach(n => { const p = n.replace(/(?:\s*\([^()]*\))+\s*$/, '').trim().toLowerCase(); if (p) plainKeys.add(p); });
  const strict = cfg.strict === true;
  return { list, custom, strict, checked: custom || strict,
    isListed: name => { const k = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().toLowerCase(); return !k || keys.has(k) || plainKeys.has(k); } };
}

// creationCeiling(events, opts) — the AP ceiling a character may not spend past while still being
// built, and where they currently stand against it.
//
// Returns {enforced, base, drawbackBonus, ceiling, spent, remaining, locked}.
//
// THE RULE (owner, R3): ceiling = the DM's assigned creation figure + the character's drawback grant.
// The DM's figure is a ONE-OFF SNAPSHOT stamped into the log as `creationLockConfig{threshold}`; it is
// deliberately NOT recomputed from current DM AP, because a later chapter award must not silently raise
// a creation budget. (That exact mistake was made against live data while designing this — a reward of
// +5 AP inflated three characters' apparent ceilings — which is the argument for freezing it.)
//
// The DRAWBACK HALF IS LIVE, not snapshotted, and that asymmetry is deliberate: a drawback is a trade
// the character makes during creation, so taking one mid-build must hand back the room it paid for
// (owner decision G2 — otherwise a player who took Soul Debt could not spend what it granted them).
// `opts.drawbackAp` is compute()'s own post-cap grant, passed in rather than re-derived here so the
// campaign's drawback cap is applied in exactly one place.
//
// `enforced` is false when the log carries NO explicit threshold. That is fail-open by design: every
// character that predates this feature has no ceiling, and a character with no DM to set one (local,
// solo, offline) must keep working exactly as before. Callers MUST check it — enforcing the
// `DATA.level1AP` fallback as if it were a real ceiling would strand every existing character at a
// number nobody chose, which is the very failure being fixed.
//
// `spent` is the REAL spend (economy().spent), not creationLockState()'s threshold accounting — a
// ceiling is about what the character has actually bought, so it must count the creation burst that
// the lock's own bookkeeping deliberately ignores. Pass it in if you already have it.
export function creationCeiling(events, opts) {
  const o = opts || {};
  const st = creationLockState(events);
  const drawbackBonus = Math.max(0, Number(o.drawbackAp) || 0);
  // Owner decision F1 (feat/dm-ap-discount): a DM discount raises the ceiling by its amount, the way a
  // drawback grant does, so a DM's gift never uses up the player's own creation budget.
  const _eco = economy(events);
  const discountBonus = _eco.discounted;
  const base = st.threshold;
  const ceiling = base + drawbackBonus + discountBonus;
  const spent = Number.isFinite(Number(o.spent)) ? Number(o.spent) : _eco.spent;
  return {
    enforced: st.confirmed,   // no explicit threshold stamped -> no ceiling, see above
    base, drawbackBonus, discountBonus, ceiling, spent,
    remaining: ceiling - spent,
    locked: st.locked,
  };
}

// wouldExceedCeiling(events, cost, opts) — the one predicate both player tools gate a purchase on, so
// "may I buy this?" is answered in the engine rather than re-implemented per tool.
//
// False for a LOCKED character (creation is over; the ceiling no longer applies and normal AP
// affordability takes over), false when nothing is enforced, and false for a refund/grant (cost <= 0 —
// a drawback must never be refused by the ceiling it raises).
export function wouldExceedCeiling(events, cost, opts) {
  const c = Number(cost) || 0;
  if (c <= 0) return false;
  const st = creationCeiling(events, opts);
  if (!st.enforced || st.locked) return false;
  return (st.spent + c) > st.ceiling;
}

// armourEligible(b, name) (feat/armour-selection-gate): can build `b` legally WEAR armour `name` right
// now — proficiency AND the STR-for-benefit rule, mirroring compute()'s own warning logic (the ⛔/⚠
// lines just above the AC block, ~line 868-869) exactly, so a picker gate and compute()'s warnings can
// never disagree about what "eligible" means. Deliberately a SEPARATE, additive export rather than a
// compute() refactor: compute()'s inline logic is untouched, so this cannot change compute()'s output
// or trip engine-parity — the two tools' "Worn armour" pickers are its only callers.
//
// Two independent STR checks compute() already makes, both surfaced here as reasons:
//   * the general v74 rule — medium/heavy armour gives no AC benefit at all below STR 10;
//   * a specific armour's own higher `.str` floor (e.g. a heavy armour needing STR 15), on top of that.
// Returns {ok, reasons} — reasons is a list of short strings (never itself escaped/HTML; callers must
// esc() before rendering), empty when ok is true. Purely a legality/benefit question, never a campaign
// ban — that is a separate concern (bannedArmours, feat/armour-campaign-banlist) callers compose with.
export function armourEligible(b, name) {
  const a = DATA.armours && DATA.armours[name];
  if (!a) return { ok: true, reasons: [] };
  const st = (b && b.stats) || {};
  const arm = profGrants(b).armour;   // owned flags + feature grants (Warden/Protector/the legacy Primal Order)
  const strScore = st.STR || 10;
  const reasons = [];
  if (!arm[a.cat]) reasons.push('no ' + a.cat + ' armour proficiency');
  if ((a.cat === 'medium' || a.cat === 'heavy') && strScore < 10) reasons.push('needs STR 10 for any AC benefit');
  if (a.str && strScore < a.str) reasons.push('needs STR ' + a.str);
  return { ok: reasons.length === 0, reasons };
}

// ---- undo barriers (feat/undo-barrier-shared) --------------------------------------------------
//
// isUndoBarrier(event) / undoFloor(events): the ONE definition of "this part of the history can no
// longer be taken back", asked by both player tools instead of each hand-writing its own copy.
//
// WHY IT LIVES HERE. Three hand-written copies of this rule already existed and two of them were
// wrong, in different directions:
//   * CharGen's undo() checked only `dmEdit` while its own comment claimed it "mirrors the Live
//     Sheet's award-event undo barrier" — so a plain `award` event (a redeemed grant code, or the
//     DM awards a clone migrates in as itemised entries) was an absolute barrier in the Live Sheet
//     and freely undoable in CharGen. Since D-GH40 gave both tools one save envelope, the same
//     character opens in either tool, so the two answers were reachable for one character.
//   * Neither tool treated `creationLocked` as a barrier at all, so the confirm dialog's promise
//     ("Only your DM can reopen creation afterwards") was false in both: one Undo click popped the
//     event straight back off. See finishCreating()/cgFinishCreating().
//
// A FLOOR, NOT A PREDICATE, and that shape is load-bearing. The Live Sheet's undo pops one event at
// a time off the tail, so a per-event "may I pop this?" test happens to behave like a floor there.
// CharGen's does not: its undo restores whole earlier SNAPSHOTS of the log (see restoreFrame), so a
// frame captured before a barrier arrived — e.g. a DM edit synced down mid-session — jumps straight
// past it and takes the barrier and everything under it with it. A count of locked leading events is
// the one form that answers both tools' question: the Live Sheet refuses to shrink LOG to below the
// floor, and CharGen refuses to restore any frame whose log is shorter than it.
//
// WHAT COUNTS AS A BARRIER:
//   * `dmEdit` — stamped SERVER-side by dm_edit_character_log (the client cannot forge it), so it
//     marks another account's edit. A player must not be able to silently erase what their DM did.
//   * `type:'award'` without `disc` — an AP award draws a line under what it was awarded against.
//     A DISCRETIONARY award (`disc:true`, the Live Sheet's "+ Discount") is deliberately exempt: it
//     is an in-play top-up the DM may well want to take straight back.
//   * `type:'creationLocked'` — creation ended by a recorded act, and the dialog tells the player in
//     advance that only their DM can reopen it. Making it a barrier is what makes that true.
//   * `type:'sessionSeal'` — a session boundary drawn deliberately, by a DM on a campaign character
//     or by the owner on a solo one (feat/session-seal, owner decision I2). Unlike the three above,
//     this one is ALSO enforced in the database, for every character. See sealedFloor() below,
//     and note that a non-disc `award` is enforced there too for a CAMPAIGN-bound character.
//
// Everything at or before the LAST barrier is frozen; anything after it undoes normally. Purely a
// history rule — it reads no prices and never touches compute(), so it cannot move a character's AP.
export function isUndoBarrier(event) {
  if (!event) return false;
  if (event.dmEdit) return true;
  // `noLock` is exempt, and that exemption is load-bearing rather than cosmetic. CharGen's budget is a
  // singleton `award` event which _cgSyncSingletonEvent() RELOCATES TO THE TAIL every time the field
  // changes (filter-out-and-append). Without this clause, editing the budget put a barrier at the end
  // of the log, undoFloor() returned LOG.length, and undo died permanently for that character — in
  // both tools, since D-GH40 gives them one envelope. CharGen's own comment above _cgSyncAward() states
  // the requirement outright ("a CharGen budget award must NOT lock undo history — budget is a freely-
  // editable creation parameter"); it was true only because no such guard existed until this rule was
  // centralised. The server's pact_enforce_locked_history() has always exempted noLock for the same
  // reason, so this also removes a client/server disagreement rather than creating one.
  if (event.type === 'award' && !event.disc && !event.noLock) return true;
  if (event.type === 'creationLocked') return true;
  if (event.type === 'sessionSeal') return true;
  return false;
}

// The number of leading events a log may never shrink below: index of the last barrier + 1, or 0 when
// there is none. `undoFloor(LOG) >= LOG.length` therefore means "nothing left to undo".
export function undoFloor(events) {
  const log = Array.isArray(events) ? events : [];
  // `creationLocked` is a TWO-STATE TOGGLE, not a one-way ratchet — _replay()'s own precedence block
  // says so, and _lockStates() honours `creationUnlocked`. Treating a stale creationLocked as a
  // permanent barrier after a DM reopened creation would leave the player unable to undo while
  // _undoBarrierMsg told them "only your DM can reopen it" — false in the opposite direction from the
  // bug this rule was written to fix.
  //
  // Written as latent ("nothing emits creationUnlocked yet") and NO LONGER latent as of the same day:
  // dm_reopen_creation() (sql/migrations/2026-09-01-dm-creation-ceiling.sql) emits it from DM Console's
  // "Reopen creation", and pact_campaign_move_clears_creation() emits it whenever a character joins,
  // leaves or changes campaign. Handling it proactively was right — this path is live, and two live
  // characters (Caspian, Moss) already carry a creationUnlocked.
  let lastLocked = -1, lastUnlocked = -1;
  for (let i = 0; i < log.length; i++) {
    if (!log[i]) continue;
    if (log[i].type === 'creationLocked') lastLocked = i;
    else if (log[i].type === 'creationUnlocked') lastUnlocked = i;
  }
  const creationBarrierLive = lastLocked > lastUnlocked;
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (!e) continue;
    if (e.type === 'creationLocked' && !creationBarrierLive) continue;
    if (isUndoBarrier(e)) return i + 1;
  }
  return 0;
}

// sealedFloor(events, opts): the floor the DATABASE will actually enforce, mirroring
// pact_enforce_locked_history() (sql/migrations/2026-08-10-campaign-ap-log-integrity.sql, extended by
// 2026-09-01-session-seal.sql). Phase 2's UI uses it to know which controls the server will refuse to
// let the player change, so it must not over- or under-report.
//
// TWO HALVES, because the server has two:
//   * the SEAL half — the last `sessionSeal` — applies to every character, campaign-bound or solo
//     (owner decision I2). Always counted.
//   * the AWARD half — the last `award` that is neither `disc` nor `noLock` — applies only to
//     campaign-bound characters, and has done since 2026-08-10. Counted only when opts.campaignBound.
//
// WHY THIS IS NOT THE SAME AS undoFloor(). undoFloor() is the CLIENT's rule and is deliberately
// broader: it also treats `dmEdit` and `creationLocked` as barriers, and (matching the Live Sheet's
// original hand-written check) it does not exempt `noLock` awards. So the client always refuses at
// least as much as the server does — the safe direction. A server floor ABOVE the client's would mean
// rejecting a save the UI had told the player was fine, which is the failure this asymmetry avoids.
// The gate asserts sealedFloor <= undoFloor.
export function sealedFloor(events, opts) {
  const log = Array.isArray(events) ? events : [];
  const o = opts || {};
  let floor = 0;
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i] && log[i].type === 'sessionSeal') { floor = i + 1; break; }
  }
  // An AP-moving DM house-rules event (dmRefundBoon / dmRemoveDrawback / dmRepriceDrawback, DM-stamped) freezes
  // everything before it, on the server too (pact_enforce_locked_history, campaign characters,
  // D-GH-2026-10-13-campaign-house-rules). Counted for every character here, not only campaign-bound ones: it keeps
  // repriceDraft() (which calls this without opts) from re-costing a purchase a DM has already refunded or
  // repriced if creation is ever reopened — that would turn the refund into a second payout.
  for (let i = log.length - 1; i >= floor; i--) {
    const e = log[i];
    if (e && e.dmEdit === true && (e.type === 'dmRefundBoon' || e.type === 'dmRemoveDrawback' || e.type === 'dmRepriceDrawback')) { floor = i + 1; break; }
  }
  if (o.campaignBound) {
    for (let i = log.length - 1; i >= 0; i--) {
      const e = log[i];
      if (e && e.type === 'award' && !e.disc && !e.noLock) { floor = Math.max(floor, i + 1); break; }
    }
  }
  return floor;
}


// ---------------------------------------------------------------------------------------------------------
// priceOf(cur, cat, payload) — the price of ONE prospective in-play purchase against the CURRENT committed build.
//
// MOVED HERE VERBATIM from tools/PACT-Live-Char-Sheet.html (refactor/engine-priceof, 2026-10-04), where it was the
// only copy. It is rules logic, so it belongs in the engine (AGENTS.md "Architecture"); CharGen now has to record a
// purchase made AFTER the lock the same way Live Sheet does (docs/plans/2026-10-04-chargen-post-lock-purchases.md),
// and two hand-written copies of this are exactly the drift the project keeps paying for. Behaviour is unchanged —
// proven by testing/scripts/engine-priceof-ci.mjs, which keeps the original tool code as a reference and compares.
//
// The tool-side signature was priceOf(cat, payload, cur?); the pre-folded build is now the FIRST argument and is
// required (callers hold one anyway). The context pricers below are the cases where a whole-build compute() delta
// would be WRONG (an unstamped Vigor/Grit stack, a retroactive discount, drawbacks that never move total) — see
// each one's comment before changing it.
// ---------------------------------------------------------------------------------------------------------
const _CTX_PRICERS={
  // Ability raise: the ABIL ladder delta from the CURRENT score to the target. A build diff here would
  // also re-price already-owned Grit, whose surcharge rides vgcap = CON mod (js/engine.js:119,123).
  abil:function(cur,p){const from=(cur.stats&&cur.stats[p.ab])||10;
    // fix/no-purchase-refunds: priced through _abilPrice() with the score's highest-ever value, so re-buying a score that was lowered
    // after being raised costs only what was not already paid, and the label matches what compute() will charge.
    const hi=(cur.statsHigh&&cur.statsHigh[p.ab])||0;
    return _abilPrice(+p.to,Math.max(hi,+p.to))-_abilPrice(from,hi);},
  // Level up: the Hit Dice cumulative step, PLUS anything that step makes legal.
  //
  // The ladder step alone is right for everything the character already owns — that independence is the
  // whole reason this escape exists, and it is load-bearing: a whole-build delta re-prices an UNSTAMPED
  // Vigor/Grit stack (one with no _vigorRankTier stamps, which is exactly what CharGen produces, since it
  // writes `hardy` as a patch slot rather than a cat:'vigor' event). Measured: removing the escape turned
  // a 2 AP level-up into 8 for such a character.
  //
  // But the ladder step alone was ALSO swallowing a real charge once the Hit-Dice gate landed
  // (D-GH-2026-08-27-feature-hd-gate). A purchase held while HD-blocked is frozen at cost 0; levelling
  // past its requirement makes it legal and owned, and charging only the ladder paid nothing for it —
  // 32 AP of unearned spending power in the frozen ledger, with no warning. js/engine.js's repriceDraft()
  // never had this bug, because it prices every event as the compute() delta.
  //
  // So: ladder step + the drop in "Blocked purchases". compute() already itemises each blocked purchase
  // at the exact cost it WOULD have, so the fall in that line across the level-up is precisely what the
  // step legalises — no more (already-owned things stay out of it) and no less.
  hd:function(cur,p){const to=Math.min(20,Math.max(1,Math.floor(+p.to)||1)),from=cur.hd||1;
    const step=(((DATA.HD[to-1]||{}).cum)||0)-(((DATA.HD[from-1]||{}).cum)||0);
    // Charging the fall in the "Blocked purchases" line alone was NOT enough: legalising a purchase also
    // moves OTHER priced lines. A blocked subclass ability is skipped by the engine's subUsed[] marking,
    // so unblocking it can add a 15 AP "Subclass unlocks" line; an unblocked invocation re-enters the
    // breadth surcharge. Measured: real delta 32, blocked-line quote 17.
    //
    // So take the difference of two deltas: the real one, and the same one on a build with every
    // currently-HD-blocked purchase stripped out. Whatever re-prices for reasons OTHER than unblocking
    // — notably an unstamped Vigor/Grit stack, which is why this escape exists at all — appears in both
    // and cancels. What survives is exactly the cost of what this level-up makes legal.
    const alias=(typeof FEAT_ALIAS==='function')?FEAT_ALIAS:function(x){return x;};
    const strip=function(b){const c=clone(b);const h=b.hd||1;
      c.features=(c.features||[]).filter(function(l){const f=DATA.features[alias(l)];return !(f&&h<requiredHD(f));});
      c.subAbilities=(c.subAbilities||[]).filter(function(k){const a=DATA.subAbilMap[k];return !(a&&h<requiredHD(a));});
      // Arts & Boons are hard-blocked the same way as features/subAbilities (D-GH-2026-08-27-feature-hd-gate
      // addendum) but were missing here: an HD-blocked Art or Boon passed through unstripped, so it appeared
      // in BOTH deltaFull and deltaStripped below and canceled out -- the level-up that legalised it quoted
      // only the ladder step and the purchase activated for free. Caught by /code-review ultra on PR #471.
      c.arts=(c.arts||[]).filter(function(l){const a=DATA.arts[l];return !(a&&h<requiredHD(a));});
      // Effective house rules (a campaign context rides on the build as b._hrCtx), the same table compute() gates on.
      const _HRb=(_effHouseRules(b,_hrCtxOf(b)).boons)||{};
      c.boons=(c.boons||[]).filter(function(l){const bo=_HRb[l]||DATA.boons[l];return !(bo&&h<(Number(bo.hd)||1));});
      return c;};
    const bump=function(b){const c=clone(b);(MUT.hd||function(){})(c,{to:to});return c;};
    const curS=strip(cur);
    const deltaFull=compute(bump(cur)).total-compute(cur).total;
    const deltaStripped=compute(bump(curS)).total-compute(curS).total;
    return step+(deltaFull-deltaStripped);},
  // Class unlock: the "Class unlocks" ladder component alone, evaluated before vs after. Mirrors the
  // engine's own cumulative window (js/engine.js:214-217) rather than re-deriving a rung, so a class
  // that is already an origin class costs 0 here exactly as it does there — which matters because the
  // buy list filters only originClass, so originClass2 is offered and the engine ignores it.
  unlockclass:function(cur,p){
    const rung=function(b){
      const has2=(b.originClass2&&b.originClass2!=="(none)");
      const start=(1+(has2?1:0))-1;
      const xc=((b.unlockedClasses||[]).filter(function(c){return c!==b.originClass&&c!==b.originClass2;}).length)||(b.extraClasses||0);
      return (DATA.unlockCum[start+xc]||0)-(DATA.unlockCum[start]||0);};
    const after=clone(cur);(MUT.unlockclass||function(){})(after,p);
    return rung(after)-rung(cur);},
  // The two bonds: a flat +2 AP gain, one-way. A build diff would additionally hand back a retroactive
  // discount on already-owned features/spells — the original refund bug these two were escaped for.
  mbound:function(){return -2;},
  dbound:function(){return -2;},
  // Drawback: DATA.drawbacks[name], negated (a drawback GRANTS AP, so it is priced as a negative cost) —
  // flat table price, same shape as mbound/dbound above. Needed for fix/livesheet-drawback-legalcheck:
  // the default whole-build-delta path below would be WRONG here regardless of context — drawbacks are
  // modeled as income since v0.354 and never move compute().total at all (js/engine.js's "MODEL (b)"
  // comment), so priceOf('drawback',...) would silently return 0 without this entry.
  //
  // Campaign house rules (D-GH-2026-10-13-campaign-house-rules): the value is the drawback's CURRENT EFFECTIVE
  // value for this character — DM pin/override, campaign value, or (solo) the character's own house-ruled value —
  // the same expression compute()'s grant uses. It used to read DATA.drawbacks alone, so a custom drawback was
  // stamped at cost 0 and a repriced one at its printed value. NOT behaviour-neutral for a SOLO character with an
  // own house-ruled drawback (cost now = their own value), which is the fix.
  drawback:function(cur,p){return -(_drawVal((_effHouseRules(cur,_hrCtxOf(cur)).draws)||{},p.v));}
};
export function priceOf(cur, cat, payload) {
  const _ctx = _CTX_PRICERS[cat];
  if (_ctx) return _ctx(cur, payload || {});
  const before = compute(cur).total;
  const cand = clone(cur); (MUT[cat] || (() => {}))(cand, payload);
  return compute(cand).total - before;
}

// purchaseLegality(cur, cat, payload) — may this purchase be made, and what must the player be told?
//
// MOVED VERBATIM from the Live Sheet (refactor/engine-purchase-legality, 2026-10-04), where it lived as legalCheck() + SOFT_WARN +
// EXPECTED_FOLLOWUP + DUP_FIELD and the hard/soft/follow-up split inside buy(). CharGen records a post-lock purchase through the same
// mutation vocabulary (docs/plans/2026-10-04-chargen-post-lock-purchases.md), and its own guard only blocked warnings that start with
// "\u26D4", which is narrower than the Live Sheet's rule — so a purchase the Live Sheet refuses (Vigor past CON mod, found by the phase-2a
// head-to-head test) went through CharGen. One copy of the rule, here, closes that. testing/scripts/engine-legality-ci.mjs compares this with
// a frozen copy of the original over every build fixture and a wide sweep of purchases.
//
// The answer, for the build BEFORE the purchase:
//   warnings  the NEW warnings the purchase would raise (by content, not count, so Vigor 1->2->3 each flag; OVER BUDGET never counts — the
//             live economy gates affordability, and a purchase you can pay for is never hard-blocked on a planning advisory)
//   followup  an expected next step, not a warning (an epic boon still needs its ability picked) — neither hard nor soft
//   rest      warnings that are not follow-ups = hard + soft
//   hard      anything in `rest` that is not on the SOFT_WARN list: the purchase is refused
//   soft      a flagged-but-allowed warning: the player is asked to confirm, and the event records it
//   dup       a single-instance proficiency the build already owns: never legal (it cannot stack)
// Uses compute() WITHOUT per-campaign options, exactly as the Live Sheet always did.
// SOFT_WARN: warnings that are advisory — the DM adjudicates (a drawback surplus is clamped, not blocked; see the drawback-cap comments in compute()).
const SOFT_WARN=/surplus charged double|most tables cap at|most DMs cap|needs DM approval|to benefit|add no benefit|no Ki-using ability|caps them at|injure the same place/i;
const EXPECTED_FOLLOWUP=/choose an ability to raise/i;
const DUP_FIELD={unlockclass:'unlockedClasses',save:'saves',skill:'skills',expertise:'expertise',toolexpertise:'toolExpertise',tool:'tools',instrument:'instruments',mastery:'masteries',racial:'racialTraits',racialspell:'racialSpells'};
// opts (optional) is compute()'s campaign options, so a DM's campaign settings (drawback cap, advice switched
// off) apply to the purchase check exactly as they do to the sheet.
export function purchaseLegality(cur, cat, payload, opts) {
  const cand = clone(cur); (MUT[cat] || (() => {}))(cand, payload);
  const seen = {}; compute(cur, opts).warnings.forEach(w => { seen[w] = (seen[w] || 0) + 1; });
  const warnings = compute(cand, opts).warnings.filter(w => { if (/OVER BUDGET/.test(w)) return false; if (seen[w] > 0) { seen[w]--; return false; } return true; })
    // A campaign's Tasha call explains an OWNED non-core item without a ⛔ (compute()); a NEW one is refused, so
    // the refusal reads as one. Not on SOFT_WARN either way, so it lands in `hard` (D-GH-2026-10-13-campaign-house-rules).
    .map(w => w.endsWith(_HR_TASHA_CAMP_TXT) ? '⛔ ' + w.slice(0, -_HR_TASHA_CAMP_TXT.length) + ': non-core (DM-gated) ability barred by your campaign\'s house rules' : w);
  const followup = warnings.filter(w => EXPECTED_FOLLOWUP.test(w));
  const rest = warnings.filter(w => !EXPECTED_FOLLOWUP.test(w));
  const hard = rest.filter(w => !SOFT_WARN.test(w));
  const soft = rest.filter(w => SOFT_WARN.test(w));
  const dup = !!(DUP_FIELD[cat] && payload && payload.v != null && (cur[DUP_FIELD[cat]] || []).indexOf(payload.v) >= 0);
  // An origin class (1st or 2nd) is already yours: "unlocking" it is a 0-AP no-op that would still leave an
  // event in the log. Refuse it as a duplicate (fix/livesheet-second-origin-class).
  const dupOrigin = cat === 'unlockclass' && !!payload && payload.v != null && payload.v !== '(none)' && (payload.v === cur.originClass || payload.v === cur.originClass2);
  return { warnings, followup, rest, hard, soft, dup: dup || dupOrigin };
}

// allNameableSlots(build) — every language and spell slot a character owns, named or blank, in the order the
// ✎ Name spells & languages dialog lists them (refactor/names-slot-helper; docs/plans/2026-10-15-names-before-spending.md).
//
// WHY ONE COPY HERE. Each tool's openNames() used to count the slots itself, so anything that needed "which slots does this
// character own, and which are still blank" (the names-before-spending gate) would have had to re-count them a third time and
// could drift from what the dialog actually shows. The dialogs now build their rows from this list, and the gate reads the same
// list. testing/scripts/names-dialog-e2e.mjs checks both tools' rows against it.
//
// SCOPE (owner decision M1, 2026-10-15): languages and spells only — language, out-of-tradition (dabbler) cantrip, innate
// spell, discipline cantrip, known spell, Mystic Arcanum. NOT here: fighting styles and the cantrips they grant, Metamagic,
// maneuvers, choice-grant spells (free, not bought) and the epic-boon ability — those rows stay in the dialogs and are not gated.
//
// Each slot: {kind, key, label, name, level, ti, di}.
//   key    the dialog's `data-k` for the row ('lang::0', 'inn::2::1', 'tr::0::1::k::3::0', …) — saveNames() reads these.
//   name   the current name, '' when blank (never null).
//   level  the spell level (0 for a cantrip; absent for a language); ti/di only on discipline slots (tradition/discipline index).
// `b.languages||1` mirrors the dialogs exactly: a character always has at least one language slot.
export const NAMEABLE_KINDS = Object.freeze(['language', 'dabbler', 'innate', 'cantrip', 'known', 'arcanum']);
export function allNameableSlots(b) {
  const out = [];
  const nm = v => (v == null ? '' : String(v));
  const nl = b.languages || 1;
  for (let i = 0; i < nl; i++) out.push({ kind: 'language', key: 'lang::' + i, label: 'Language ' + (i + 1), name: nm((b.languageNames || [])[i]) });
  const dc = b.dabblerCantrips || 0;
  for (let i = 0; i < dc; i++) out.push({ kind: 'dabbler', key: 'dab::' + i, label: 'Cantrip ' + (i + 1), name: nm((b.dabblerCantripNames || [])[i]), level: 0 });
  for (let L = 1; L <= 9; L++) {
    const ic = (b.innate || [])[L - 1] || 0;
    for (let i = 0; i < ic; i++) out.push({ kind: 'innate', key: 'inn::' + L + '::' + i, label: 'L' + L + ' spell ' + (i + 1), name: nm((((b.innateNames || [])[L - 1]) || [])[i]), level: L });
  }
  (b.traditions || []).forEach((t, ti) => {
    (t.disciplines || []).forEach((d, di) => {
      if (!d.name || d.name === '(none)') return;
      const cn = d.cantrips || 0;
      for (let i = 0; i < cn; i++) out.push({ kind: 'cantrip', key: 'tr::' + ti + '::' + di + '::c::' + i, label: 'Cantrip ' + (i + 1), name: nm((d.cantripNames || [])[i]), level: 0, ti, di });
      for (let L = 1; L <= 9; L++) {
        const kn = (d.known || [])[L - 1] || 0;
        for (let i = 0; i < kn; i++) out.push({ kind: 'known', key: 'tr::' + ti + '::' + di + '::k::' + L + '::' + i, label: 'L' + L + ' spell ' + (i + 1), name: nm((((d.knownNames || [])[L - 1]) || [])[i]), level: L, ti, di });
      }
      for (let ai = 0; ai < 4; ai++) {
        const aL = 6 + ai, ac = (d.arcanum || [])[ai] || 0;
        for (let aj = 0; aj < ac; aj++) out.push({ kind: 'arcanum', key: 'tr::' + ti + '::' + di + '::a::' + ai + '::' + aj, label: 'L' + aL + ' arcanum ' + (aj + 1), name: nm((((d.arcanumNames || [])[ai]) || [])[aj]), level: aL, ti, di });
      }
    });
  });
  return out;
}

// unnamedChoices(build, opts) — the slots from allNameableSlots() that are still blank (whitespace-only counts as blank).
//   opts.kinds     only these kinds (default: all of NAMEABLE_KINDS). Each tool passes the kinds ITS dialog can render, so a
//                  slot a tool cannot show is never counted against it (CharGen has no Arcanum rows yet — see the board task
//                  feat/chargen-names-arcanum-rows).
//   opts.poolSize  optional (slot) => number of legal names for that slot. A slot with NO legal choice (0) is skipped, so a
//                  character can never be stuck on a slot it cannot fill (owner decision I1). The tools own the spell-list
//                  logic (eligibleSpells), so they pass it in; omitted = every slot has a pool. Languages never need it: the
//                  campaign list falls back to STANDARD_LANGUAGES, so it is never empty (campaignLanguages()).
export function unnamedChoices(b, opts) {
  const o = opts || {};
  const kinds = Array.isArray(o.kinds) ? o.kinds : NAMEABLE_KINDS;
  return allNameableSlots(b).filter(s => kinds.indexOf(s.kind) >= 0 && !s.name.trim()
    && !(typeof o.poolSize === 'function' && Number(o.poolSize(s)) <= 0));
}

// ---- names before spending (feat/names-before-spending; docs/plans/2026-10-15-names-before-spending.md) ----
//
// OWNER RULE (2026-10-12, decisions C1 D1 E2 M1 I1 J1): once a character's creation is locked, it cannot SPEND AP while any language
// or spell slot it owns is still unnamed. Buying a slot is fine; the NEXT purchase waits until it is named. DM awards, drawbacks (they
// give AP) and the naming itself are never blocked. A campaign can switch the rule off with `rules.requireNames === false`; it is ON
// when the campaign never set it, in every campaign, and for a character in no campaign (no DM to ask, so I1's empty-pool skip is their
// escape). Before the lock nothing is blocked — players buy slots and name them at the end — but "Finish creating" asks for the names
// first (namesOutstanding). The server does not enforce this; like the other play-time legality rules it lives in the tools.
export function requireNamesOn(rules) {
  return !(rules && typeof rules === 'object' && rules.requireNames === false);
}

// A slot as the player would say it ("Warlock cantrip 2", "Language 2"), for the refusal text.
function _nameSlotLabel(b, s) {
  if (s.kind === 'language') return s.label;
  if (s.kind === 'dabbler') return 'Out-of-tradition ' + s.label.toLowerCase();
  if (s.kind === 'innate') return 'Innate ' + s.label;
  const t = (b.traditions || [])[s.ti], d = t && (t.disciplines || [])[s.di];
  return (d && d.name ? d.name + ' ' : '') + s.label.charAt(0).toLowerCase() + s.label.slice(1);
}

// namesOutstanding(build, opts) — the blank-slot check on its own, ignoring the lock and the campaign switch (CharGen's
// "Finish creating" uses it). opts: {kinds, poolSize} as for unnamedChoices().
// Returns {blocked, missing, first, reason}; `reason` names the first blank slot and points at the dialog.
export function namesOutstanding(build, opts) {
  const missing = unnamedChoices(build, opts);
  if (!missing.length) return { blocked: false, missing, first: null, reason: '' };
  const first = missing[0], more = missing.length - 1;
  const reason = 'Name your languages and spells first — ' + _nameSlotLabel(build, first) + ' is still blank'
    + (more > 0 ? ' (and ' + more + ' more)' : '') + '. Open ✎ Name spells & languages.';
  return { blocked: true, missing, first, reason };
}

// namesGate(events, build, opts) — may this character spend AP right now, as far as unnamed slots go?
//   events  the character's LOG; the gate only applies once creation is locked (isCreationDraft is false)
//   build   foldBuild(events) — passed in because every caller already has it
//   opts    {rules, kinds, poolSize}: rules = the campaign's rules (or undefined); kinds/poolSize as for unnamedChoices()
// Callers apply it to purchases that cost AP (cost > 0), before the purchase is recorded, so the purchase that CREATES a blank
// slot is allowed and the next one waits.
export function namesGate(events, build, opts) {
  const o = opts || {};
  if (!requireNamesOn(o.rules) || isCreationDraft(events)) return { blocked: false, missing: [], first: null, reason: '' };
  return namesOutstanding(build, o);
}

// repriceDraft(events): re-derive the frozen `cost` of every purchase in a DRAFT character's log, so
// its ledger telescopes back to compute().total.
//
// WHY THIS EXISTS (D-GH-2026-08-05-pricing-model, D2). Before the lock a character is a draft: there is
// only one pricing context, so "what was paid" and "what it costs to build today" must agree. After the
// lock, prices freeze per purchase and the two are MEANT to diverge. Nothing enforced the draft half —
// a purchase's cost was frozen at the moment it was made, and a LATER change to pricing context left it
// stale. Measured in a real browser: buy four Halfling traits (ledger 13, compute 13), then switch
// species to Dwarf — the traits become cross-race and compute jumps to 24 while the ledger stays 13;
// switch back and the identity patch quotes -4, taking the ledger to 2 against compute's 13. That
// negative quote is the same mechanism that left Anders Tealeaf's log summing to 15 against a
// compute() of 33.
//
// ALL-OR-NOTHING, AND THAT IS THE POINT. Either the log is a draft, in which case every purchase in it
// re-prices, or the lock has fired somewhere, in which case NOTHING is touched and the function returns
// its input. There is deliberately no per-event "this one was pre-lock, that one wasn't" mode.
//
// The first version had one, and it was wrong in two ways that a code review caught (see D7):
//   * The auto-lock's position is a function of cumulative spend — i.e. of the very costs this function
//     rewrites. Re-pricing moved the lock point, which changed which events were re-pricable, which
//     moved it again: the numbers kept shifting on repeated calls over the same log. A fixed-point loop
//     hid that rather than fixing it, and needed O(events after the lock) passes to settle.
//   * Worse, it broke the guarantee it claimed to keep. Edit a locked character's species and the new
//     quote lands at the old event's index, which sits BEFORE the lock — so the pass treated it as
//     draft state and re-priced downstream purchases that were bought while locked. Reproduced: a trait
//     frozen at 6 AP silently became 2.
// Deciding once, for the whole log, removes both: the lock position is read from what was actually
// paid, never from what this pass is about to write, so a second call cannot move anything. Where a
// re-price pushes a draft past its own threshold the new costs stand as that draft's final
// reconciliation, and the next call sees a locked log and leaves it alone — a fixed point after one
// pass, by construction rather than by iteration.
//
// HOW. One pass with a running build, pricing each purchase as its own sequential delta on everything
// before it. That is the basis CharGen's import burst (_buildEventBurst) already uses, so the two agree
// by construction. Riding on _replay() rather than walking the log here is load-bearing: racial-trait
// pricing depends on the per-trait `_raceTraitLocked` map that _replay stamps, and the lock bookkeeping
// is subtle enough (see the PRECEDENCE block above) that a second copy would drift — which is exactly
// how D-GH36 got its `found`/`dbound` bug.
//
// WHAT IT WILL NOT TOUCH: anything at all once the lock has fired; drawbacks, whose recorded cost is
// income rather than spend (economy() reports it under `earned`, and foldBuild feeds that into
// b.budget, so rewriting it would change how much AP the character HAS — caught by the fuzzer);
// and buy-off, award and name events, which _replay never routes here in the first place.
//
// Non-mutating: the returned log is a fresh array of fresh event objects. Callers assign the result.
//
// A log containing a buy-off will NOT telescope exactly, and that is correct rather than a gap: buying
// a drawback off costs 3x its refund (a table price for undoing something), so the AP is genuinely
// spent on nothing compute() can see. Gates asserting ledger==compute must scope to buy-off-free logs.
//
// opts (optional, D-GH-2026-10-13-campaign-house-rules): {houseRulesCtx} — a campaign draft prices its boons at the
// campaign's (and the DM override's) prices. The walk's build carries the context, and the DM override layer is the
// FINAL one in the log from the first event on: a draft has one pricing context, "what it costs today". Without
// opts (or with houseRulesCtx null) the result is byte-identical to before.
//
// DM-STAMPED BUYS ARE NEVER RE-COSTED (plan §6.5, option (a)). A DM-granted boon is a `buy` (dmEdit) paired with a
// matching DM `award`; re-costing the buy at today's price broke the pair, and a server that freezes the DM's events
// refuses the rewrite. Its delta is still walked past (prev advances), so the purchases after it price correctly.
export function repriceDraft(events, opts) {
  const log = (Array.isArray(events) ? events : []).filter(Boolean).map(e => clone(e));
  const b = baseBuild();
  const _ctx = opts && opts.houseRulesCtx;
  let _finalOv = null;
  if (_ctx) {
    b._hrCtx = _ctx;
    // The final override snapshot per campaign, so every step of the walk prices against it.
    const _probe = baseBuild(); _replay(_probe, log.filter(e => e && e.type === 'dmHouseRules'));
    _finalOv = _probe._dmHouseRulesByCampaign || null;
  }
  let prev = 0, anyLocked = false;
  const priced = [];
  _replay(b, log, (e, build, wasLocked) => {
    if (wasLocked) anyLocked = true;
    if (_ctx) { build._hrCtx = _ctx; if (_finalOv) build._dmHouseRulesByCampaign = Object.assign({}, _finalOv); }   // a fresh copy per step
    // Dedupe BEFORE pricing. _replay only collapses the proficiency lists once, at the very end, so
    // mid-walk a duplicate purchase is still sitting in the array and inflates compute() — while the
    // final build has it collapsed away. Pricing off that gap charges real AP for a purchase the
    // character never receives (the fuzzer's minimal repro: buy the CON save twice, ledger 13 against
    // a compute() of 5). Both tools guard against emitting duplicates, so this is a degenerate shape
    // rather than a routine one, but _replay repairs it silently and the pricer has to agree.
    _dedupeProfLists(build);
    const now = compute(build).total;
    if (e.type === 'buy' && e.cat !== 'drawback' && e.dmEdit !== true) priced.push([e, now - prev]);
    prev = now;
  });
  // Costs are collected first and written only here, so a lock firing late in the log still protects
  // the events before it — the decision is made on the whole log, never event by event.
  //
  // `anyLocked` comes from _replay's per-event callback, which reports the state ENTERING each event
  // and therefore cannot see a lock that is the FINAL event — the same blind spot fixed in
  // isCreationDraft(). It matters more here than anywhere: since the automatic tripwire was retired,
  // the ordinary way to lock is pressing "Finish creating", which writes that event last. Without the
  // second test below, the very next edit would re-price every purchase the lock exists to freeze.
  // Caught by CI's tool-pricing gate ("a locked log is returned untouched, even after a species edit").
  if (anyLocked || !isCreationDraft(log)) return log;
  // A sessionSeal is neither a creation lock nor a "not a draft" marker, so neither test above sees it —
  // yet `cost` IS one of the six fields the server's protected projection compares. A DM who seals at the
  // end of session 1, before the player has pressed "Finish creating" (the natural gesture), would
  // otherwise leave this function free to rewrite the frozen costs inside the sealed prefix on the next
  // rules-version bump or context edit; every save from then on would be refused by
  // pact_enforce_locked_history with no client path able to repair it. Sealed events keep the cost they
  // were sold at; anything after the seal is still an ordinary draft and still reprices.
  //
  // Seal-only floor deliberately: sealedFloor()'s award half is campaign-scoped and this function has no
  // campaign context. The client floor sitting at or below the server's is the safe direction — it can
  // refuse a write the server would allow, never the reverse.
  const _sealed = new Set(log.slice(0, sealedFloor(log)));
  for (const [e, cost] of priced) { if (!_sealed.has(e)) e.cost = cost; }
  return log;
}

// serverApLedger(events, opts?) — a JS MODEL of the server's campaign AP ledger as the campaign-house-rules migration
// (D-GH-2026-10-13-campaign-house-rules, PR3: sql/migrations/2026-10-13-campaign-house-rules-server.sql) leaves it:
// pact_ap_ledger_split()'s sums and pact_enforce_ap_budget_consistency()'s spendable. It reads ONLY frozen numbers on
// the log plus the server's own copy of the printed drawback values (AB1, pact_drawback_printed) — exactly like the SQL, so
// it is the yardstick for "do browser and server agree on AP left?".
//   spent          buy (non-patch, non-drawback) + buyoff + names costs, + a matched dmRefundBoon's (negative) cost
//   awardEarned    award amounts
//   drawbackEarned per player drawback purchase: least(−cost + ΣΔ of its matched DM reprices, its effective value) —
//                  owner decision AB1; 0 for a DM-imposed, DM-removed (matched) or TARGETED-bought-off (M4: a buyoff
//                  whose `targetSeq` is the seq of the purchase the FIFO match cancels, activeEvents().buyoffTarget)
//                  one. An UNTARGETED buyoff leaves its purchase's grant in (the old approximation) — more lenient,
//                  never a mint: the buyoff itself cost 3× the value.
//   drawbackGranted min(cap, drawbackEarned); cap = opts.drawbackCap when it is a finite number (max 0), else NO cap
//                  (owner decision Z1, 2026-10-13: the same rule js/campaign.js drawbackCapFromRules() gives compute())
//   discount       DM discounts (#649): every dmDiscount amount, minus those aimed at a refunded boon (see below)
//   spendable      dmAp + discount + (ignorePlayerAp ? 0 : awardEarned) + drawbackGranted   (X1: the grant survives the toggle)
// opts: {dmAp?, ignorePlayerAp?, drawbackCap?, houseRulesCtx?} — the same opts compute() takes. Pure; a model, not the authority:
// the database is. testing/scripts/house-rules-ledger-ci.mjs keeps an independent port to check this one, and the
// Docker harness (testing/scripts/creation-lock-guard-test/run-house-rules.sh) checks the SQL against fixed cases.
export function serverApLedger(events, opts) {
  const o = opts || {};
  const n = _fin;
  const ae = activeEvents(events);
  const evs = ae.evs;
  let spent = 0, awardEarned = 0, drawbackEarned = 0;
  for (const ev of evs) {
    const t = ev.type, cat = ev.cat || '';
    if (t === 'award') awardEarned += n(ev.amount);
    else if (t === 'buy' && cat === 'drawback') { /* per purchase, below */ }
    else if (t === 'buyoff' || t === 'names' || (t === 'buy' && cat !== 'patch')) spent += n(ev.cost);
  }
  // A DM refund counts only when it MATCHES its target (activeEvents().dmMatched) — the server does the same through
  // pact_hr_resolve(), so a mis-aimed or un-matched one moves neither side (PR #654 review).
  evs.forEach((ev, i) => { if (ae.dmMatched.has(i) && ev.type === 'dmRefundBoon') spent += n(ev.cost); });
  // M4: purchases a TARGETED buyoff cancelled (targetSeq == the seq of the purchase the FIFO match cancels) grant nothing.
  const netted = new Set();
  evs.forEach((ev, i) => {
    if (ev.type !== 'buyoff' || ev.targetSeq == null) return;
    const j = ae.buyoffTarget.get(i);
    if (j != null && evs[j].seq != null && String(evs[j].seq) === String(ev.targetSeq)) netted.add(j);
  });
  // AB1 (owner, 2026-10-13): each player drawback grants least(−cost + ΣΔ of its matched reprices, its effective value for
  // this character in its campaign) — pin > override > campaign > printed, 0 for an unknown name (drawbackValue()). An
  // imposed one (dmEdit, cost >= 0), a DM-removed one and a targeted-bought-off one grant 0; an untargeted-bought-off one
  // keeps its grant (the SQL's old approximation). opts.houseRulesCtx = the campaign context (null = printed values only).
  const ctx = o.houseRulesCtx || { campaignId: null, rules: null };
  const stub = { _dmHouseRulesByCampaign: {} };
  if (typeof ctx.campaignId === 'string' && ctx.campaignId) {
    for (const ev of evs) if (ev.type === 'dmHouseRules' && ev.dmEdit === true && ev.campaignId === ctx.campaignId
        && ev.overrides && typeof ev.overrides === 'object' && !Array.isArray(ev.overrides)) stub._dmHouseRulesByCampaign[ctx.campaignId] = ev.overrides;
  }
  // F1: one grant per name among the OPEN copies (the oldest); a copy closed by an untargeted buyoff keeps its legacy grant.
  const openNames = new Set();
  evs.forEach((ev, i) => {
    if (ev.type !== 'buy' || (ev.cat || '') !== 'drawback') return;
    if (ev.dmEdit && n(ev.cost) >= 0) return;                                  // imposed: grants 0
    const v = ev.payload && ev.payload.v;
    if (v == null) { drawbackEarned += Math.min(-n(ev.cost), 0); return; }
    if (ae.drawRemoved.has(i) || netted.has(i)) return;
    if (!ae.boughtOff.has(i)) { if (openNames.has(String(v))) return; openNames.add(String(v)); }
    drawbackEarned += Math.min(-n(ev.cost) + (ae.drawRepriced.get(i) || 0), drawbackValue(stub, v, ctx));
  });
  const capped = Number.isFinite(o.drawbackCap);
  const cap = capped ? Math.max(0, o.drawbackCap) : null;
  const drawbackGranted = capped ? Math.min(cap, drawbackEarned) : drawbackEarned;
  // DM discounts (#649, pact_ap_ledger_discount as the house-rules migration redefines it): a PLAIN sum of every
  // dmDiscount amount that is a JSON number — the RPC keeps each purchase's net within [0, cost] and only a DM can
  // write one (trg_pact_dm_discount_authorship), so the server does not re-check targets — EXCEPT a discount aimed at
  // a boon a matched dmRefundBoon refunded (by targetSeq): the refund already returned the full price, so counting the
  // discount too would credit it twice (activeEvents() drops it the same way). Outside the ignorePlayerAp switch.
  const _refundedSeq = new Set();
  evs.forEach((ev, i) => { if (ae.dmMatched.has(i) && ev.type === 'dmRefundBoon' && ev.targetSeq != null) _refundedSeq.add(String(ev.targetSeq)); });
  let discount = 0;
  for (const ev of evs) if (ev.type === 'dmDiscount' && typeof ev.amount === 'number' && Number.isFinite(ev.amount)
      && !(ev.targetSeq != null && _refundedSeq.has(String(ev.targetSeq)))) discount += ev.amount;
  const spendable = n(o.dmAp) + discount + (o.ignorePlayerAp ? 0 : awardEarned) + drawbackGranted;
  return { spent, awardEarned, drawbackEarned, drawbackGranted, cap, discount, spendable, apLeft: spendable - spent };
}

// houseRulesImpact(rows, oldCtx, newCtx) — the DM Console's preview for a house-rules change (S2/T2), with all the
// arithmetic here rather than in the tool. rows: [{id, LOG, dmAp?, ignorePlayerAp?, drawbackCap?}] — one per roster
// character, with the same AP opts the console passes compute(). oldCtx/newCtx: houseRulesCtx before/after.
// Per row:
//   {id, locked, purchases:[…], apLeft:{before, after}, serverApLeft:{before, afterIfApplied}}
//   apLeft          the browser's AP left (compute().spendable − economy().spent) under old and new rules, if the
//                   change applies to this character (no pin)
//   serverApLeft    serverApLedger() now, and after the reprice events for EVERY changed held drawback were applied
// Per held purchase (open: not bought off / removed / refunded):
//   {kind:'boon'|'drawback', name, seq, index, frozenCost, oldEffective, newEffective, valueDelta, apDelta,
//    (boons) discount, refundAp = frozenCost − discount (what a T2 refund hands back, net of a #649 DM discount),
//    imposed, dmGranted, locked, changed, barredNew, ledgerGrant?, ledgerDelta?, repriceEvent?}
//   valueDelta   newEffective − oldEffective (0 for an imposed drawback, which grants nothing either way)
//   apDelta      what this one change alone does to the browser's AP left, drawbackCap applied (M5). A boon reprice
//                never moves AP left (its spend is frozen), so 0 for boons.
//   ledgerGrant  (drawbacks) what the server ledger credits for it today: −frozenCost + ΣΔ of earlier reprices
//   ledgerDelta  (drawbacks) the dmRepriceDrawback amount that makes the ledger credit exactly newEffective:
//                newEffective − ledgerGrant. NOT valueDelta when the two sides already disagree (a CharGen cost-0
//                drawback, Y1): recording the raw ledger gap lets a ticked holder land in agreement. It is per
//                purchase and UNCAPPED — the cap is applied to the sum on both sides, which keeps them equal; a
//                per-event capped Δ would not (see the decision record).
//   repriceEvent (changed, non-imposed drawbacks with a unique seq) the event body the RPC would stamp: {type, refVal,
//                targetSeq, amount, from, to}
//   ambiguousSeq the purchase has no seq, a seq that is not a whole JSON number, a cost that is present but not a number,
//                or shares seq+name with another purchase: no DM event can target it (it would match nothing, or the RPC
//                refuses it), so the console must PIN it rather than offer a tick / refund / removal
//   barredNew    allowed to be bought under the old rules but not under the new — the T2 candidates
// row.overrides (optional, feat/campaign-house-rules-overrides): the DM's per-character override SNAPSHOT about to be
// written for this character in newCtx's campaign (DM Console's per-character editor). The NEW side is priced as if it were
// already the character's last dmHouseRules event for that campaign; the old side is the log as it stands. Absent or not an
// object = the override is unchanged. Pass the same ctx as oldCtx and newCtx to preview an override change alone.
export function houseRulesImpact(rows, oldCtx, newCtx) {
  return (Array.isArray(rows) ? rows : []).filter(Boolean).map(row => {
    const LOG = (Array.isArray(row.LOG) ? row.LOG : []).filter(Boolean);
    const opts = {};
    if (row.dmAp != null) opts.dmAp = Number(row.dmAp) || 0;
    if (row.ignorePlayerAp) opts.ignorePlayerAp = true;
    if (Number.isFinite(row.drawbackCap)) opts.drawbackCap = row.drawbackCap;
    const ae = activeEvents(LOG);
    const eco = _economyFrom(ae.evs, ae.boughtOff, ae);
    const fold = foldBuild(LOG);
    const bOld = withHouseRulesCtx(Object.assign({}, fold), oldCtx || null);
    const _cidN = (newCtx && typeof newCtx.campaignId === 'string' && newCtx.campaignId && !_HR_BAD_KEYS.has(newCtx.campaignId)) ? newCtx.campaignId : null;
    const _ovN = (_cidN && _hrObj(row.overrides)) ? clone(row.overrides) : undefined;
    const _ovEv = _ovN === undefined ? [] : [{ type: 'dmHouseRules', dmEdit: true, campaignId: _cidN, overrides: _ovN }];
    const bNew = withHouseRulesCtx(Object.assign({}, fold, _ovN === undefined ? {}
      : { _dmHouseRulesByCampaign: Object.assign({}, fold._dmHouseRulesByCampaign || {}, { [_cidN]: _ovN }) }), newCtx || null);
    const locked = creationLockState(LOG).locked;
    const tOldB = effectiveBoonTable(bOld), tNewB = effectiveBoonTable(bNew);
    const tOldD = effectiveDrawbackTable(bOld), tNewD = effectiveDrawbackTable(bNew);
    const cOld = compute(bOld, opts), cNew = compute(bNew, opts);
    const uncapped = Object.assign({}, opts); delete uncapped.drawbackCap;
    const sumOld = compute(bOld, uncapped).drawbackAp;
    const capF = x => Number.isFinite(opts.drawbackCap) ? Math.min(Math.max(0, opts.drawbackCap), x) : x;
    const purchases = [];
    const synth = [];
    // A purchase whose seq+name is shared with another purchase can't be targeted (activeEvents() matches nothing on an
    // ambiguous seq, and the RPC must refuse it), so it gets no reprice event: the DM Console must PIN it instead.
    const _seqN = {};
    ae.evs.forEach(e => { if (e.type === 'buy' && e.seq != null && e.payload && e.payload.v != null) { const k = e.cat + '|' + e.seq + '|' + e.payload.v; _seqN[k] = (_seqN[k] || 0) + 1; } });
    // Not targetable either (PR #658 review): a seq that is not a whole JSON number (the RPC takes targetSeq only as one, so a
    // string "4" is refused) or a cost that is present but not a number (the RPC refuses "cost is not a number") — the
    // whole call would fail, so these are pinned / left alone like a shared seq.
    const _targetable = e => typeof e.seq === 'number' && Number.isInteger(e.seq) && e.seq >= 0 && e.seq <= 999999999
      && (e.cost == null || typeof e.cost === 'number');
    const _amb = e => !_targetable(e) || _seqN[e.cat + '|' + e.seq + '|' + e.payload.v] > 1;
    ae.evs.forEach((e, i) => {
      if (e.type !== 'buy') return;
      const v = e.payload && e.payload.v;
      if (v == null) return;
      const frozenCost = Number(e.cost) || 0;
      if (e.cat === 'drawback') {
        if (ae.boughtOff.has(i) || ae.drawRemoved.has(i)) return;
        const imposed = !!e.dmEdit && frozenCost >= 0;
        const oldEffective = drawbackValue(bOld, v), newEffective = drawbackValue(bNew, v);
        const valueDelta = imposed ? 0 : newEffective - oldEffective;
        const ledgerGrant = -frozenCost + (ae.drawRepriced.get(i) || 0);
        const changed = !imposed && valueDelta !== 0;
        const p = { kind: 'drawback', name: v, seq: e.seq, index: i, frozenCost, oldEffective, newEffective, valueDelta,
          apDelta: imposed ? 0 : capF(sumOld + valueDelta) - capF(sumOld), imposed, dmGranted: false, locked, changed,
          barredNew: !!(tOldD[v] && tOldD[v].allowed) && !(tNewD[v] && tNewD[v].allowed),
          ledgerGrant, ledgerDelta: imposed ? 0 : newEffective - ledgerGrant, ambiguousSeq: _amb(e) };
        if (changed && !p.ambiguousSeq && p.ledgerDelta !== 0) {   // F5: a 0 delta is refused by the RPC and moves nothing
          p.repriceEvent = { type: 'dmRepriceDrawback', refVal: v, targetSeq: e.seq, amount: p.ledgerDelta, from: ledgerGrant, to: newEffective };
          synth.push(Object.assign({ dmEdit: true }, p.repriceEvent));
        }
        purchases.push(p);
      } else if (e.cat === 'boon') {
        if (ae.boonRemoved.has(i) || ae.boonRefunded.has(i)) return;
        const oldEffective = tOldB[v] ? (+tOldB[v].ap || 0) : 0, newEffective = tNewB[v] ? (+tNewB[v].ap || 0) : 0;
        // discount / refundAp (#649 merge): what a T2 refund actually hands back — the frozen cost minus the DM discount
        // already given on it (activeEvents() drops that discount once the boon is refunded, so it is not paid twice).
        const discount = (ae.discounts && ae.discounts.get(i)) || 0;
        purchases.push({ kind: 'boon', name: v, seq: e.seq, index: i, frozenCost, discount, refundAp: frozenCost - discount,
          oldEffective, newEffective,
          valueDelta: newEffective - oldEffective, apDelta: 0, imposed: false, dmGranted: e.dmEdit === true, locked,
          changed: newEffective !== oldEffective, ambiguousSeq: _amb(e),
          barredNew: !!(tOldB[v] && tOldB[v].allowed) && !(tNewB[v] && tNewB[v].allowed) });
      }
    });
    return {
      id: row.id, locked, purchases,
      apLeft: { before: cOld.spendable - eco.spent, after: cNew.spendable - eco.spent },
      serverApLeft: { before: serverApLedger(LOG, Object.assign({}, opts, { houseRulesCtx: oldCtx || null })).apLeft,
                      afterIfApplied: serverApLedger(LOG.concat(_ovEv, synth), Object.assign({}, opts, { houseRulesCtx: newCtx || null })).apLeft },
    };
  });
}

// Seed a working build from baseBuild() defaults, overlaying any provided
// snapshot, then guaranteeing the structural fields the mutators write to.
function seedBuild(baseSnapshot) {
  const b = baseBuild();
  if (baseSnapshot && typeof baseSnapshot === 'object' && !Array.isArray(baseSnapshot)) {
    for (const k in baseSnapshot) {
      const v = baseSnapshot[k];
      if (v !== undefined) b[k] = clone(v);
    }
  }
  const arrays = ['saves','skills','expertise','toolExpertise','tools','instruments',
    'masteries','racialTraits','racialSpells','features','arts','boons','drawbacks',
    'traditions','subAbilities','subSpellBundles','unlockedClasses','innate','customProfs'];
  arrays.forEach(k => { if (!Array.isArray(b[k])) b[k] = []; });
  if (!b.stats || typeof b.stats !== 'object' || Array.isArray(b.stats))
    b.stats = { STR:10, DEX:10, CON:10, INT:10, WIS:10, CHA:10 };
  ['armour','weaponProf','freeSub','houseRules','grantNames'].forEach(k => {
    if (!b[k] || typeof b[k] !== 'object' || Array.isArray(b[k])) b[k] = {};
  });
  return b;
}

/**
 * rebuildStateFromEvents(baseSnapshot, events)
 * Replays an append-only event log on top of a base snapshot and returns the
 * rebuilt state: the folded build, the priced result from compute(), and the
 * AP economy. Mirrors the Live Sheet's foldBuild()+economy()+compute() flow.
 */
export function rebuildStateFromEvents(baseSnapshot, events, opts) {
  // Resolve the working event log + base build from the shapes the runner and
  // fixtures actually use:
  //   • base + incremental events:  ({...build}, [ ...events ])
  //   • full Live Sheet export:     ({rules,name,LOG,SEQ}, [])  - LOG replayed from scratch
  //   • plain snapshot, no log:     ({...build}, [])            - just priced as-is
  // A real Live Sheet export keeps its whole history under LOG and has no base
  // snapshot, so when one is handed in (the parity runner passes the entire file
  // as baseSnapshot with events=[]) we replay that embedded log from a blank build.
  let log = (Array.isArray(events) ? events : []).filter(Boolean);
  let base = baseSnapshot;
  if (log.length === 0 && baseSnapshot && typeof baseSnapshot === 'object' && !Array.isArray(baseSnapshot)) {
    const embedded = baseSnapshot.LOG ?? baseSnapshot.events ?? baseSnapshot.event_log;
    if (Array.isArray(embedded)) {
      log = embedded.filter(Boolean);   // the export's LOG IS its history...
      base = null;                       // ...so fold it from a blank level-1 build
    }
  }
  const b = seedBuild(base);
  const ae = _replay(b, log);        // reuse _replay's snapshot instead of re-deriving it via economy(log)
  const eco = _economyFrom(ae.evs, ae.boughtOff, ae);
  // budget = whatever the base build started with, plus all AP AWARDED through the log — awards only,
  // the same meaning foldBuild() gives it (v0.355). economy().earned also carries drawback grants, and
  // compute() derives those itself from b.drawbacks, so passing `earned` straight through would grant
  // every drawback twice — which is exactly what the log fuzzer's dualEntry check caught the moment the
  // income invariant was added: this entry point and foldBuild() disagreed on any log with a drawback.
  // A base snapshot's own `budget` is awards-only under the same rule (a CharGen export's award field,
  // or a previous fold), and any drawbacks it carries are granted by compute() off b.drawbacks.
  const baseBudget = Number(base && base.budget) || 0;
  b.budget = baseBudget + eco.earned - eco.drawbackEarned - eco.discounted;
  b.dmDiscount = (Number(base && base.dmDiscount) || 0) + eco.discounted;

  const result = compute(b, opts);
  return {
    ok: result.remaining >= 0,
    version: DATA.version,
    build: b,
    result,
    economy: eco,
    budget: b.budget,
    total: result.total,
    remaining: result.remaining,
    warnings: result.warnings,
    eventsApplied: log.length
  };
}

/**
 * validate(b, rules) — check a build against a DM's campaign rules (D-GH14).
 * `rules` is the campaign's `rules` JSON column (DM-authoritative, read-only
 * to players): { bannedSpecies, bannedOriginSpecies, bannedMasteries,
 * bannedBoons, bannedDrawbacks, bannedArts, bannedArmours, bannedOriginClasses,
 * bannedOriginClasses2, multiDisciplineAllowed, houseRules }.
 * Pure and side-effect-free; does not touch compute() or pricing. Returns
 * { ok, violations: [{code, message}] } — never throws on a malformed/empty
 * rules object (every field defaults to "no restriction").
 */
export function validate(b, rules) {
  const r = rules || {};
  const violations = [];
  const has = (arr, v) => Array.isArray(arr) && v && arr.includes(v);

  for (const sp of [b.species, b.species2]) {
    if (sp && sp !== '(none)' && has(r.bannedSpecies, sp)) {
      violations.push({ code: 'bannedSpecies', message: 'Species "' + sp + '" is banned in this campaign.' });
    }
  }
  if (b.species2 && b.species2 !== '(none)' && has(r.bannedOriginSpecies, b.species2)) {
    violations.push({ code: 'bannedOriginSpecies', message: '"' + b.species2 + '" cannot be taken as a 2nd origin species in this campaign.' });
  }
  for (const cls of [b.originClass, b.originClass2]) {
    if (cls && cls !== '(none)' && has(r.bannedOriginClasses, cls)) {
      violations.push({ code: 'bannedOriginClasses', message: 'Origin class "' + cls + '" is banned in this campaign.' });
    }
  }
  // Asymmetric ban, mirroring bannedOriginSpecies above: a class may be allowed as a PRIMARY origin
  // (originClass) but banned as a stacked 2nd origin (originClass2) only. bannedOriginClasses (just
  // above) already bans a class in BOTH slots — this is a separate, narrower list, not a replacement.
  if (b.originClass2 && b.originClass2 !== '(none)' && has(r.bannedOriginClasses2, b.originClass2)) {
    violations.push({ code: 'bannedOriginClasses2', message: 'Class "' + b.originClass2 + '" cannot be taken as a 2nd origin class in this campaign.' });
  }
  for (const m of (b.masteries || [])) {
    if (has(r.bannedMasteries, m)) {
      violations.push({ code: 'bannedMasteries', message: 'Weapon mastery "' + m + '" is banned in this campaign.' });
    }
  }
  for (const bo of (b.boons || [])) {
    if (has(r.bannedBoons, bo)) {
      violations.push({ code: 'bannedBoons', message: 'Boon "' + bo + '" is banned in this campaign.' });
    }
  }
  for (const dw of (b.drawbacks || [])) {
    if (has(r.bannedDrawbacks, dw)) {
      violations.push({ code: 'bannedDrawbacks', message: 'Drawback "' + dw + '" is banned in this campaign.' });
    }
  }
  for (const ar of (b.arts || [])) {
    if (has(r.bannedArts, ar)) {
      violations.push({ code: 'bannedArts', message: 'Art "' + ar + '" is banned in this campaign.' });
    }
  }
  // feat/armour-campaign-banlist: a grandfather-clause surface, same as every other banned-X check
  // above — this does NOT strip an already-worn banned armour (see armourEligible()'s own header for
  // why choices freeze at time of purchase); it only reports the violation so a DM/player can see it.
  if (b.wornArmour && has(r.bannedArmours, b.wornArmour)) {
    violations.push({ code: 'bannedArmours', message: 'Armour "' + b.wornArmour + '" is banned in this campaign.' });
  }
  if (r.multiDisciplineAllowed === false) {
    const nDisc = (b.traditions || []).reduce((s, t) => s + ((t.disciplines || []).length), 0);
    if (nDisc > 1) {
      violations.push({ code: 'multiDisciplineAllowed', message: 'Multi-discipline spellcasting is not allowed in this campaign.' });
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Maps a live-filter "kind" (species / originSpecies / originClasses / masteries / boons — the
 * categories a tool UI can filter a picker by) to the matching field name on a campaign's `rules`
 * object, i.e. validate()'s own schema above. Exported so tool UIs derive this mapping from one
 * source instead of each hardcoding its own copy (display-only; never read by compute()).
 */
export const RULE_BAN_FIELDS = {
  species: 'bannedSpecies',
  originSpecies: 'bannedOriginSpecies',
  originClasses: 'bannedOriginClasses',
  originClasses2: 'bannedOriginClasses2',
  masteries: 'bannedMasteries',
  boons: 'bannedBoons',
  drawbacks: 'bannedDrawbacks',   // canonical kind
  draws: 'bannedDrawbacks',       // alias: the tools' live-filter vocabulary abbreviates "drawbacks" to
                                  // "draws" (e.g. HOUSE.disabled.draws). Accepting both lets
                                  // cloudRuleBarred() use ONE kind token per call site — instead of
                                  // 'draws' silently failing open here.
  arts: 'bannedArts',
  armour: 'bannedArmours',   // feat/armour-campaign-banlist
};

/* =========================================================================
 * Save-file integrity — tamper-EVIDENT signing (D-GH48, Feature B)
 * -------------------------------------------------------------------------
 * signPayload()/verifyPayload() stamp an exported/saved character file with a
 * SHA-256 digest over its own contents so a hand-edited or corrupted file is
 * DETECTED on load. This is the offline stopgap before the Supabase
 * server-side enforcement phase — being client-side, it is tamper-EVIDENT,
 * NOT tamper-proof: a determined editor who recomputes the digest can defeat
 * it (stopping that needs a secret the browser can't hold). The goal here is
 * to catch accidental edits, truncation/corruption, and casual tampering.
 *
 * Pure, synchronous, dependency-free, and works in file:// contexts too (no
 * SubtleCrypto / secure-context requirement). Additive to the public API —
 * compute() and rebuildStateFromEvents() are untouched, so engine parity is
 * unaffected. The `sig` field verifyPayload() checks is metadata the rest of
 * the engine never reads, so an unsigned or signed file both price identically.
 * ========================================================================= */

export const SIG_ALG = 'PACT-SHA256-v1';

// Deterministic, key-order-independent JSON serialization. Arrays keep their
// order (a character's LOG order is meaningful); object keys are sorted so a
// save re-serialized with a different key order still verifies. undefined and
// function values are dropped, matching JSON.stringify's own behaviour.
function _canonicalJSON(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  // Array elements that JSON.stringify serializes as `null` — undefined, holes, functions, symbols —
  // must canonicalize to `null` too, or a save (written with JSON.stringify) verifies as `tampered`
  // against its own signature after the undefined→null round-trip. Index-based iteration (not .map,
  // which skips holes) so a sparse array element is caught. Object properties with those values are
  // dropped below, matching JSON.stringify's object behaviour.
  if (Array.isArray(v)) {
    const parts = [];
    for (let i = 0; i < v.length; i++) {
      const s = _canonicalJSON(v[i]);
      parts.push(s === undefined ? 'null' : s);
    }
    return '[' + parts.join(',') + ']';
  }
  const keys = Object.keys(v).sort();
  const parts = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], val = v[k];
    if (val === undefined || typeof val === 'function') continue;
    parts.push(JSON.stringify(k) + ':' + _canonicalJSON(val));
  }
  return '{' + parts.join(',') + '}';
}

// Synchronous SHA-256 over a JS string (UTF-8 encoded) → lowercase hex.
// Self-contained standard implementation; validated against the NIST vectors
// for "", "abc", the pangram, and the 448-bit message.
function _sha256hex(msg) {
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
  const K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const enc = unescape(encodeURIComponent(msg));
  const bytes = [];
  for (let i = 0; i < enc.length; i++) bytes.push(enc.charCodeAt(i) & 0xff);
  const l = bytes.length;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const bitHi = Math.floor(l / 0x20000000);   // high 32 bits of the 64-bit bit-length (l*8 >> 32)
  const bitLo = (l * 8) >>> 0;
  bytes.push((bitHi>>>24)&0xff,(bitHi>>>16)&0xff,(bitHi>>>8)&0xff,bitHi&0xff);
  bytes.push((bitLo>>>24)&0xff,(bitLo>>>16)&0xff,(bitLo>>>8)&0xff,bitLo&0xff);
  const w = new Array(64);
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++)
      w[i] = (bytes[off+i*4]<<24)|(bytes[off+i*4+1]<<16)|(bytes[off+i*4+2]<<8)|(bytes[off+i*4+3]);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i-15],7) ^ rotr(w[i-15],18) ^ (w[i-15]>>>3);
      const s1 = rotr(w[i-2],17) ^ rotr(w[i-2],19) ^ (w[i-2]>>>10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) | 0;
    }
    let a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e,6) ^ rotr(e,11) ^ rotr(e,25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = rotr(a,2) ^ rotr(a,13) ^ rotr(a,22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
    }
    H[0]=(H[0]+a)|0; H[1]=(H[1]+b)|0; H[2]=(H[2]+c)|0; H[3]=(H[3]+d)|0;
    H[4]=(H[4]+e)|0; H[5]=(H[5]+f)|0; H[6]=(H[6]+g)|0; H[7]=(H[7]+h)|0;
  }
  let hex = '';
  for (let i = 0; i < 8; i++) hex += ('00000000' + (H[i]>>>0).toString(16)).slice(-8);
  return hex;
}

/**
 * signPayload(obj) — return a NEW object identical to `obj` but carrying a
 * `sig` field { alg, hash } whose hash is the SHA-256 of the canonical form of
 * everything EXCEPT `sig`. Never mutates the input; re-signing is deterministic.
 * Any existing `sig` is replaced (so re-saving an already-signed file re-signs it).
 */
export function signPayload(obj) {
  const out = {};
  Object.keys(obj || {}).forEach(k => { if (k !== 'sig') out[k] = obj[k]; });
  const hash = _sha256hex(_canonicalJSON(out));
  out.sig = { alg: SIG_ALG, hash };
  return out;
}

/**
 * verifyPayload(obj) — check a payload's `sig`. Never throws. Returns one of:
 *   { signed:false, valid:false, status:'unsigned'    } — no signature present
 *   { signed:true,  valid:false, status:'unknown-alg' } — signed by an alg we don't know
 *   { signed:true,  valid:true,  status:'ok'          } — digest matches, untampered
 *   { signed:true,  valid:false, status:'tampered'    } — digest mismatch (edited/corrupted)
 * Callers flag on 'tampered' (and may on 'unknown-alg'); 'unsigned' is silent —
 * an older or hand-built file is not the same as a tampered one, and flagging is
 * non-blocking either way.
 */
export function verifyPayload(obj) {
  if (!obj || typeof obj !== 'object' || !obj.sig || typeof obj.sig !== 'object')
    return { signed: false, valid: false, status: 'unsigned' };
  if (obj.sig.alg !== SIG_ALG)
    return { signed: true, valid: false, status: 'unknown-alg' };
  const payload = {};
  Object.keys(obj).forEach(k => { if (k !== 'sig') payload[k] = obj[k]; });
  const ok = _sha256hex(_canonicalJSON(payload)) === obj.sig.hash;
  return { signed: true, valid: ok, status: ok ? 'ok' : 'tampered' };
}
