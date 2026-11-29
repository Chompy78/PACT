// feat/primal-order-magician-warden — gate for features that hand out a proficiency, a cantrip or a skill-check bonus.
// (docs/plans/2026-10-20-primal-order-magician-warden.md)
//
// The 2024 Druid Primal Order and Cleric Divine Order each offer two options. PACT sells them as separate features:
//   Warden / Protector     no price of their own ("free":true). They switch on weapon + armour proficiency flags (grantsProf), and the
//                          EXISTING proficiency lines charge for the union, so they cost exactly what buying the same proficiencies by
//                          hand costs: Warden 15 AP (Simple 1 + all martial 8 + Light 2 + Medium 4), Protector 21 (adds Heavy 6).
//   Magician / Thaumaturge 6 AP. One cantrip (kept in b.fsCantripNames under the feature's label) and a flat skill-check bonus
//                          (checkBonus: the WIS modifier, at least +1) that skillMods() adds to Arcana + Nature / Arcana + Religion.
//   the old keys           kept as retired ("bar":true) features, so a saved purchase still prices and replays. Only the Druid one carries a
//                          grandfathered grant (martial weapons + Medium armour, NOT Simple, NOT Light — owner decision Y1/Z1): it shows on
//                          the sheet but is never priced and raises no prerequisite warning.
//
// Feats that hand out FREE tools or instruments (owner rule 2026-10-20, DATA.arts[k].freeProf): Chef gives Cook's utensils, Musician three
// instruments the player names. They are added to what the character owns and COUNT TOWARD the number owned from the start, so the tools
// bought after them cost more: the paid cost is DATA.tools[paid + free] - DATA.tools[free] ("counted first", the opposite of the Guide's
// old "counted last"). A slot counts whether or not it is named; a named pick that was also bought is priced once.
// Tavern Brawler (rules v0.390, DATA.arts[k].freeGrant) hands out improvised-weapon proficiency FREE: the art's own 4 AP is the whole price. The
// flag shows on the sheet (profGrants().weaponProf, profGrantSources()), is not charged (the flat 3 AP line drops it), a Hit-Dice-blocked art grants
// nothing, and a character who bought improvised separately keeps what the frozen ledger recorded (no refunds).
// Pure Node, no browser. Run: node testing/scripts/prof-grants-ci.mjs
import { DATA, compute, baseBuild, MUT, priceOf, profGrants, profGrantSources, freeProfs, skillMods, grantedSpells, weaponSheetDefaults, armourEligible, economy } from '../../js/engine.js';

let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };
const clone = o => JSON.parse(JSON.stringify(o));

const W = 'Druid: Primal Order (Warden)', M = 'Druid: Primal Order (Magician)', OLD_D = 'Druid: Primal Order';
const P = 'Cleric: Divine Order (Protector)', T = 'Cleric: Divine Order (Thaumaturge)', OLD_C = 'Cleric: Divine Order (Protector/Thaumaturge)';

// A build with room to spare (so OVER BUDGET never muddies a warning check).
const mk = (cls, extra) => Object.assign(baseBuild(), { originClass: cls, hd: 3, budget: 500, stats: { STR: 10, DEX: 12, CON: 14, INT: 10, WIS: 14, CHA: 10 } }, extra || {});
const druid = extra => mk('Druid', extra), cleric = extra => mk('Cleric', extra);
const total = b => compute(b).total;
const line = (b, label) => { const l = compute(b).lines.find(x => x[0] === label); return l ? l[1] : 0; };
const delta = (withFeat, without) => total(withFeat) - total(without);
const profWarn = r => r.warnings.filter(w => /Simple|Light|proficiency|prerequisite|no longer in the rules/i.test(w));

console.log('== Warden: priced by the existing proficiency lines');
{ const base = druid(), w = druid({ features: [W] });
  ok(delta(w, base) === 15, 'Warden alone adds 15 AP in total', String(delta(w, base)));
  ok(line(w, 'Weapon proficiency') === 9 && line(w, 'Armour proficiency') === 6, 'split as 9 AP weapon + 6 AP armour', line(w, 'Weapon proficiency') + '/' + line(w, 'Armour proficiency'));
  ok(profWarn(compute(w)).length === 0, 'no "needs Simple first" or other proficiency warning', JSON.stringify(profWarn(compute(w))));
  ok(priceOf(base, 'feature', { v: W }) === 15, 'priceOf (the frozen cost the tools record) is 15');
  const x = mk('Fighter', { features: [W] });
  ok(delta(x, mk('Fighter')) === 15, 'a cross-class buyer also pays 15 (the feature itself never costs the floor of 1)', String(delta(x, mk('Fighter'))));
  const mb = mk('Druid', { features: [W], martiallyBound: 'Druid' });
  ok(delta(mb, mk('Druid', { martiallyBound: 'Druid' })) === 15, 'a Martially Bound Druid also pays 15 (the 1 AP floor of the Martially Bound discount does not apply to a free feature)', String(delta(mb, mk('Druid', { martiallyBound: 'Druid' })))); }

console.log('== Warden: never charges twice');
{ const own = druid({ weaponProf: { simple: true }, armour: { light: true } });
  ok(delta(druid({ features: [W], weaponProf: { simple: true }, armour: { light: true } }), own) === 12, 'after Simple + Light it adds only the remaining 12');
  const all = druid({ weaponProf: { simple: true, allMartial: true }, armour: { light: true, medium: true } });
  ok(delta(druid({ features: [W], weaponProf: { simple: true, allMartial: true }, armour: { light: true, medium: true } }), all) === 0, 'after buying all four by hand it adds 0');
  ok(delta(druid({ weaponProf: { simple: true, allMartial: true }, armour: { light: true, medium: true } }), druid({ features: [W] })) === 0, 'buying the four by hand after Warden costs 0 more (same total)');
  ok(total(druid({ weaponProf: { simple: true }, armour: { light: true } })) === total(druid()) + 3, 'control: without Warden the bought flags are still priced (Simple 1 + Light 2)'); }

console.log('== Protector');
{ ok(delta(cleric({ features: [P] }), cleric()) === 21, 'Protector adds 21 AP (Simple 1 + all martial 8 + Light 2 + Medium 4 + Heavy 6)', String(delta(cleric({ features: [P] }), cleric())));
  ok(armourEligible(cleric({ features: [P] }), 'Plate').ok === true || armourEligible(cleric({ features: [P] }), 'Plate').reasons.every(r => !/proficiency/.test(r)), 'Protector shows heavy armour proficiency on the sheet');
  ok(delta(cleric({ features: [P, W] }), cleric({ features: [P] })) === 0, 'Protector + Warden together cost the same as Protector alone (the flags overlap)'); }

console.log('== Magician and Thaumturge');
{ ok(delta(druid({ features: [M] }), druid()) === 6, 'Magician costs 6 AP for an origin Druid', String(delta(druid({ features: [M] }), druid())));
  ok(delta(mk('Fighter', { features: [M] }), mk('Fighter')) === 7, 'Magician costs 7 AP cross-class');
  ok(delta(cleric({ features: [T] }), cleric()) === 6, 'Thaumaturge costs 6 AP for an origin Cleric');
  ok(delta(druid({ features: [M, W] }), druid()) === 21, 'Magician + Warden are not exclusive: 6 + 15');
  const sm = (b, s) => skillMods(b).find(x => x.skill === s);
  ok(sm(druid({ features: [M] }), 'Arcana').bonus === 2 && sm(druid({ features: [M] }), 'Nature').bonus === 2, 'Magician adds the WIS modifier (+2 at WIS 14) to Arcana and Nature');
  ok(sm(druid({ features: [M] }), 'Religion').bonus === 0 && sm(druid({ features: [M] }), 'History').bonus === 0, 'no bonus to other skills');
  ok(sm(druid({ features: [M], stats: { STR: 10, DEX: 12, CON: 14, INT: 10, WIS: 8, CHA: 10 } }), 'Arcana').bonus === 1, 'a negative WIS modifier still gives the minimum +1');
  ok(sm(cleric({ features: [T] }), 'Religion').bonus === 2 && sm(cleric({ features: [T] }), 'Nature').bonus === 0, 'Thaumaturge: Arcana + Religion, not Nature');
  ok(sm(druid({ features: [M] }), 'Arcana').total === sm(druid(), 'Arcana').total + 2, 'the bonus is in the skill total');
  ok(sm(druid({ features: [M], skills: ['Arcana'] }), 'Arcana').total === sm(druid({ skills: ['Arcana'] }), 'Arcana').total + 2, 'it stacks with proficiency');
  ok(skillMods(druid()).every(s => s.bonus === 0), 'a build with neither feature has bonus 0 everywhere (nothing else changed)');
  const gs = b => grantedSpells(b).filter(s => s.kind === 'feature');
  ok(gs(druid({ features: [M], fsCantripNames: { [M]: ['Druidcraft'] } })).length === 1, 'the named cantrip appears in the spell list');
  ok(gs(druid({ features: [M], fsCantripNames: { [M]: ['Druidcraft', 'Guidance'] } })).length === 1, 'at most one cantrip counts');
  ok(gs(druid({ fsCantripNames: { [M]: ['Druidcraft'] } })).length === 0, 'a named cantrip without the feature grants nothing'); }

console.log('== the retired Druid Primal Order (grandfathered, one live character)');
{ const base = druid(), L = druid({ features: [OLD_D] });
  ok(delta(L, base) === 5, 'it still prices at its recorded 5 AP', String(delta(L, base)));
  ok(profWarn(compute(L)).length === 0, 'no proficiency warning (martial without Simple, Medium without Light, raise none)', JSON.stringify(profWarn(compute(L))));
  const g = profGrants(L);
  ok(g.weaponProf.allMartial === true && !g.weaponProf.simple, 'sheet: all martial weapons yes, Simple no');
  ok(g.armour.medium === true && !g.armour.light && !g.armour.heavy, 'sheet: Medium armour yes, Light no, Heavy no');
  ok(Object.keys(g.priced.weaponProf).length === 0 && Object.keys(g.priced.armour).length === 0, 'none of it is priced');
  ok(weaponSheetDefaults({ cat: 'martial', id: 'longsword', props: [] }, L).prof === true && weaponSheetDefaults({ cat: 'simple', id: 'club', props: [] }, L).prof === false, 'weapon list: martial proficient, simple not');
  ok(armourEligible(L, 'Half Plate').ok === true && armourEligible(L, 'Leather').ok === false, 'armour list: Half Plate ok, Leather not');
  // does not leak
  ok(Object.keys(profGrants(druid({ features: [W] })).priced.weaponProf).length === 2, 'control: Warden alone still sets simple + allMartial as priced');
  ok(profGrants(druid({ features: [M] })).weaponProf.allMartial === undefined, 'the new Magician key gets no grant');
  ok(profGrants(cleric({ features: [OLD_C] })).weaponProf.allMartial === undefined && profGrants(cleric({ features: [OLD_C] })).armour.medium === undefined, 'the retired Cleric key grants nothing');
  ok(delta(druid({ features: [OLD_D, W] }), druid({ features: [W] })) === 5, 'retired key + Warden: the 5 AP is added, the proficiency lines are charged once (Warden\'s)');
  // replays
  const b2 = druid(); MUT.feature(b2, { v: OLD_D });
  ok(b2.features.includes(OLD_D) && total(b2) - total(base) === 5, 'replaying a saved "buy feature" event for the old key still works and prices 5');
  ok(!compute(b2).warnings.some(w => /no longer in the rules data/.test(w)), 'no "no longer in the rules data" warning'); }

console.log('== data integrity');
{ const F = DATA.features;
  ok(F[OLD_D].bar === true && F[OLD_C].bar === true, 'both retired keys carry bar:true');
  ok(!(DATA.featureList || []).includes(OLD_D) && !(DATA.featureList || []).includes(OLD_C), 'neither retired key is in the purchase list');
  ok([W, M, P, T].every(k => (DATA.featureList || []).includes(k)), 'all four new keys are in the purchase list');
  ok(F[W].free === true && F[P].free === true && F[W].origin === 0 && F[P].cross === 0, 'Warden and Protector are free:true with 0/0 data prices');
  ok([M, T].every(k => F[k].origin === 6 && F[k].cross === 7), 'Magician and Thaumaturge are 6 origin / 7 cross');
  const flags = { weapons: ['simple', 'martial', 'allMartial', 'improvised'], armour: ['light', 'medium', 'heavy', 'shield'] };
  const bad = [];
  for (const [k, f] of Object.entries(F)) for (const key of ['grantsProf', 'grandfather']) if (f[key]) {
    for (const x of (f[key].weapons || [])) if (!flags.weapons.includes(x)) bad.push(k + ' weapon ' + x);
    for (const x of (f[key].armour || [])) if (!flags.armour.includes(x)) bad.push(k + ' armour ' + x);
  }
  ok(bad.length === 0, 'every proficiency flag a feature grants is a real flag', bad.join(' | '));
  const skills = (DATA.skillList || []).map(s => s[0]), badCb = [];
  for (const [k, f] of Object.entries(F)) if (f.checkBonus) for (const s of f.checkBonus.skills) if (!skills.includes(s)) badCb.push(k + ' ' + s);
  ok(badCb.length === 0, 'every skill a checkBonus names is a real skill', badCb.join(' | '));
  const free = Object.entries(F).filter(([, f]) => f.free).map(([k]) => k).sort().join(',');
  ok(free === [P, W].sort().join(','), 'exactly Warden and Protector are free:true (a stray free flag would give a feature away)', free); }


console.log('== free tools and instruments from feats (counted first)');
{ const T = DATA.tools, bard = extra => mk('Bard', Object.assign({ hd: 5 }, extra || {}));
  const toolLine = b => { const l = compute(b).lines.find(x => x[0] === 'Tools & instruments'); return l ? l[1] : 0; };
  const bought = n => ['Alchemist\'s supplies', 'Brewer\'s supplies', 'Calligrapher\'s supplies', 'Carpenter\'s tools', 'Cartographer\'s tools', 'Cobbler\'s tools'].slice(0, n);
  const M = 'Musician', C = 'Chef';
  ok(delta(bard({ arts: [M] }), bard()) === DATA.arts[M].ap, 'Musician alone costs only its own ' + DATA.arts[M].ap + ' AP (three free instruments, nothing to pay for)', String(delta(bard({ arts: [M] }), bard())));
  for (let n = 0; n <= 4; n++) ok(toolLine(bard({ arts: [M], tools: bought(n) })) === (T[n + 3] || 0) - (T[3] || 0), 'Musician + ' + n + ' bought tool(s): the line is table[' + (n + 3) + '] - table[3]', toolLine(bard({ arts: [M], tools: bought(n) })) + ' vs ' + ((T[n + 3] || 0) - (T[3] || 0)));
  ok(toolLine(bard({ arts: [M], tools: bought(1) })) > toolLine(bard({ tools: bought(1) })), 'the first tool bought after Musician costs MORE than it would without the feat (the free ones count first)', toolLine(bard({ arts: [M], tools: bought(1) })) + ' vs ' + toolLine(bard({ tools: bought(1) })));
  for (let n = 0; n <= 4; n++) ok(toolLine(bard({ tools: bought(n) })) === (T[n] || 0), 'no feat, ' + n + ' bought: the line is exactly table[' + n + '] (byte-identical to before)');
  const named = { Musician: ['Lute', 'Flute', 'Drum'] };
  ok(toolLine(bard({ arts: [M], freeProfNames: named, tools: bought(2) })) === toolLine(bard({ arts: [M], tools: bought(2) })), 'naming the three instruments changes no price (the slots count either way)');
  ok(toolLine(bard({ arts: [M], freeProfNames: named, instruments: ['Lute'] })) === 0, 'an instrument that is both a free pick and bought is priced once (the bought copy adds nothing)', String(toolLine(bard({ arts: [M], freeProfNames: named, instruments: ['Lute'] }))));
  ok(toolLine(bard({ arts: [M], freeProfNames: named, instruments: ['Viol'] })) === (T[4] || 0) - (T[3] || 0), 'a bought instrument that is NOT one of the picks is paid for normally');
  const fp = freeProfs(bard({ arts: [M, C], freeProfNames: named }));
  ok(fp.slots === 4 && fp.names.length === 4 && fp.names.includes('Lute') && fp.names.includes('Cook\'s utensils'), 'freeProfs lists 3 picks + Cook\'s utensils', JSON.stringify(fp));
  ok(freeProfs(bard({ arts: [M] })).slots === 3 && freeProfs(bard({ arts: [M] })).names.length === 0, 'unnamed picks still count as slots but list no names');
  ok(freeProfs(bard({ arts: [M], freeProfNames: { Musician: ['A', 'B', 'C', 'D', 'E'] } })).names.length === 3, 'only as many picks as the feat gives are used');
  ok(toolLine(bard({ arts: [C], tools: bought(1) })) === (T[2] || 0) - (T[1] || 0), 'Chef: one fixed free tool, counted first');
  ok(freeProfs(bard({ hd: 3, arts: [C] }), new Set([C])).slots === 0 && toolLine(bard({ hd: 3, arts: [C], tools: bought(1) })) === (T[1] || 0), 'Chef below its Hit-Dice gate grants nothing (the line is as if the feat were absent)');
  ok(delta(bard({ hd: 3, arts: [C] }), bard({ hd: 3 })) === 0, 'a Hit-Dice-blocked Chef also costs nothing');
  // replay path
  const b2 = bard(); MUT.art(b2, { v: M }); MUT.names(b2, { fp: named });
  ok(JSON.stringify(b2.freeProfNames) === JSON.stringify(named) && freeProfs(b2).names.length === 3, 'the names event key fp (MUT.names) stores the picks'); }

console.log('== data integrity (feats)');
{ const bad = [];
  for (const [k, a] of Object.entries(DATA.arts)) if (a.freeProf) {
    for (const x of (a.freeProf.tools || [])) if (!DATA.toolList.includes(x)) bad.push(k + ' tool ' + x);
    if ((a.freeProf.instruments || 0) < 0 || (a.freeProf.toolPicks || 0) < 0) bad.push(k + ' negative picks');
  }
  ok(bad.length === 0, 'every fixed free tool a feat names is in the tool list', bad.join(' | '));
  const withFree = Object.entries(DATA.arts).filter(([, a]) => a.freeProf).map(([k]) => k).sort().join(',');
  ok(withFree === 'Chef,Musician', 'exactly Chef and Musician carry freeProf (a stray one would give a feat away)', withFree); }

console.log('== Tavern Brawler hands out improvised weapons free (v0.390)');
{ const TB = 'Tavern Brawler', IMP = { simple: false, martial: 0, allMartial: false, improvised: true };
  const fighter = extra => mk('Fighter', Object.assign({ hd: 5, stats: { STR: 16, DEX: 10, CON: 14, INT: 10, WIS: 10, CHA: 10 } }, extra || {}));
  const total = b => compute(b).total, base = total(fighter());
  ok(!DATA.arts[TB].bar, 'Tavern Brawler is no longer barred');
  ok(/free with this art/.test(DATA.arts[TB].fx), 'its text says the improvised proficiency is free');
  ok(total(fighter({ arts: [TB] })) - base === 4, 'the art alone costs its 4 AP', String(total(fighter({ arts: [TB] })) - base));
  ok(total(fighter({ weaponProf: IMP })) - base === 3, 'control: improvised bought by itself still costs 3 AP', String(total(fighter({ weaponProf: IMP })) - base));
  ok(total(fighter({ arts: [TB], weaponProf: IMP })) - base === 4, 'art + improvised bought separately: improvised is not charged twice (4 AP in all)', String(total(fighter({ arts: [TB], weaponProf: IMP })) - base));
  const g = profGrants(fighter({ arts: [TB] }));
  ok(g.weaponProf.improvised === true && g.priced.weaponProf.improvised === undefined && g.free.weaponProf.improvised === true, 'the flag shows (weaponProf), is not priced, and is named free');
  ok(JSON.stringify(profGrantSources(fighter({ arts: [TB] })).weapons.improvised) === JSON.stringify([TB]), 'profGrantSources names Tavern Brawler for the improvised flag');
  ok(profGrants(fighter()).weaponProf.improvised === undefined, 'control: no art, no grant');
  ok(compute(fighter({ arts: [TB] })).warnings.length === 0, 'no warning for owning it');
  { const saved = DATA.arts[TB].hd; DATA.arts[TB].hd = 9;   // a Hit-Dice-blocked art grants nothing (mutation: the art needs 9 Hit Dice here)
    const b = fighter({ hd: 2, arts: [TB], weaponProf: IMP });
    ok(profGrants(b, null, null, new Set([TB])).weaponProf.improvised === true && profGrants(b, null, null, new Set([TB])).free.weaponProf.improvised === undefined, 'blockedArts: a blocked art grants nothing free');
    ok(total(b) - total(fighter({ hd: 2 })) === 3, 'blocked art: the separately bought improvised is charged its 3 AP again (the art is not counted)', String(total(b) - total(fighter({ hd: 2 }))));
    DATA.arts[TB].hd = saved; }
  // no refunds: a purchase made before the art keeps the cost its event recorded
  { const L = [
      { type: 'award', amount: 60, seq: 1 },
      { type: 'buy', cat: 'wprof', payload: { wp: IMP }, cost: 3, seq: 2 },
      { type: 'buy', cat: 'art', payload: { v: TB }, cost: 4, seq: 3 } ];
    ok(economy(L).spent === 7, 'frozen ledger: the 3 AP paid for improvised stays recorded next to the art (7 spent, no refund)', String(economy(L).spent)); }
  const gr = Object.entries(DATA.arts).filter(([, a]) => a.freeGrant).map(([k]) => k).sort().join(',');
  ok(gr === 'Tavern Brawler', 'exactly Tavern Brawler carries freeGrant (a stray one would give a proficiency away)', gr); }

console.log('\n' + (fail ? '✗' : '✓') + ' ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);
