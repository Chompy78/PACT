# D-GH-2026-11-29-tavern-brawler-improvised — Tavern Brawler is unbarred and grants improvised weapons free (rules v0.390)

**Context.** Tavern Brawler (a 4 AP art) was barred on 2026-10-20 (v0.382, item 10 of the barred-abilities review) because its data text claimed improvised-weapon proficiency while the engine never applied it (`weaponProf` stayed empty) and the Guide sold improvised weapons separately at 3 AP. Owner (2026-11-29, AQ): "fix and make it give the proficiency as well as fix text."

**Options.**
- Remove the claim from the text and unbar (the board's simplest fix).
- Make the art grant the proficiency, free, and fix the text to say so (owner's choice).
- Make it grant the proficiency but still charge the 3 AP (a feat whose text promises a thing you then pay for again).

**Decision (owner).** The art grants improvised-weapon proficiency and it is free: the art's 4 AP is the whole price, the same owner rule that made Chef and Musician's tools free (D-GH-2026-10-20-feat-free-proficiency).
- `DATA.arts['Tavern Brawler']`: `bar` removed, `freeGrant: {weapons:['improvised']}` added, text now says "(free with this art)". New data key `freeGrant`, same shape as a feature's `grandfather` but live.
- `profGrants(b, owned, blocked, blockedArts)` adds the art's flags to the display `weaponProf` (not to `priced`) and returns `free` naming them. `compute()` skips the flat 3 AP for improvised when `free.weaponProf.improvised`. A Hit-Dice-blocked art (`_blockedArt`) grants nothing, so the separately bought flag is charged again.
- `profGrantSources()` names the art, so Live Sheet shows "Improvised weapons — from Tavern Brawler" owned instead of a buy button, its Proficiencies line lists it, and CharGen's note and sheet line do the same. The DM Console still lists only the flags a character bought (it does not show Warden or Protector grants either).
- Guide (served copy and `pact-guide` master): the improvised paragraph, the art's row, the "allowed" sentence and the "Barred while under review" paragraph ("Nine abilities" is now "Eight").

**No refunds.** A character that bought improvised weapons separately keeps what its ledger recorded (frozen costs, `economy()`); only a build that is recomputed before its creation lock stops being charged. Pinned in `prof-grants-ci.mjs` and parity EV-050.

**Blast radius (live Supabase, read-only, 2026-11-29).** Four characters own the art: three Bram Cotter copies (the Ch4-end NPC, the Ch8-12 NPC and Paul Terry's player copy) and Bryn Marsh (not in a campaign, rules v0.341). All three Brams bought improvised weapons separately, so their ledgers keep the 3 AP; nobody gains or loses AP. Nothing was written to the database.

**Not done.** `docs/TASK_BOARD_NEXT.md` item 10 and the `fix/audit-text-only-grants` entry still list Tavern Brawler; they are for the board's single writer to graduate.

**Status.** Accepted. Supersedes the Tavern Brawler part of D-GH-2026-10-20-bar-unreviewed-grants.
