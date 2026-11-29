# D-GH-2026-11-29-keep-name-on-blank-save — a stand-in name never replaces a real one on save

**Context.** On 2026-11-27 an Amble player's sheet (Anders Pipeleaf) came back from a save named "Character". Its history has no name event, so the build's name is blank and both tools save with `name: build.name || 'Character'` (Live Sheet twice, CharGen four times). `saveCharacter()` wrote that straight over the cloud `name` column. Three older sheets show the same blank-name state. The DM restored the name by hand the same day.

**Options.**
- Patch each call site (six places in two tools) to fall back to the record's existing name.
- Make `saveCharacter()` itself refuse to let a stand-in replace a real name.
- Add a name event to every old history (a data migration on live characters).

**Decision.** The second. One place covers every caller, including future ones, and it touches no stored history. A name is a stand-in when it is blank or `Character` or `New Character`. A stand-in never replaces a real name; a real name always replaces anything, so renaming still works. When there is no real name to keep (a new character), the incoming value is stored as before.

**Not changed.** No rules, no `DATA.version`, no stored history. A user cannot deliberately rename a character back to the bare word "Character" while it has a real name; judged not worth supporting. The Live Sheet still builds a blank name for such a sheet; only the cloud name is protected.

**Test.** `testing/scripts/sync-keep-name-ci.mjs`, differential against a reverted copy.

**Status.** Accepted.
