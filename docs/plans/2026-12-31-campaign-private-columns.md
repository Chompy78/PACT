# Campaign private data: stop players reading DM notes, hidden labels and the invite code

Date: 31 December 2026. Status: DRAFT. Nothing here has been applied to the live database.
Source: `cm-pact-campaign/plans/2026-12-31-review-pact-data-and-security.md`, finding S2.

## What players can read today (verified from live grants and policies, 2026-12-31)

- `campaigns_select` lets any member of a campaign read the campaign row, and `authenticated` has table-wide SELECT.
  So a player can read `rules` (whole blob) and `invite_code`.
- Inside `rules`: `dmNotes` (the DM's private campaign notes; I saw the key, not the contents) and
  `customFields` (label, type and a `visible` flag for each of four slots, including slots marked hidden).
  Custom-field VALUES are safe: they live in `character_dm_notes` (DM-only) and `get_character_visible_fields` only returns visible ones.
- `invite_code` is the shared player code, so any player can pass it on. Players do not need it in the app.
- Players DO need the rest of `rules` (house rules, starting tier, AP rules, drawback cap) and the visible custom-field
  definitions (Live Sheet `tools/PACT-Live-Char-Sheet.html` ~line 2310 reads `_cloudCampaignRules.customFields` to label visible fields).

## The smallest safe change: two steps

**Step A** (`sql/migrations/2026-12-31-campaign-dm-notes-split.sql`): move `dmNotes` into a DM-only table `campaign_dm_notes`,
strip it from `rules`, and add a trigger that redirects a stale client's non-empty notes into the table. Fixes the DM-notes leak only.
Low risk. Needs a small client change first (below).

**Step B** (`sql/migrations/2026-12-31-campaign-private-columns-rpc.sql`): players lose direct SELECT on `rules` and `invite_code`;
a new RPC `get_my_campaign_private()` returns, per visible campaign, the full rules + code to a DM, and to a player the rules
without `dmNotes` and with only `visible = true` custom fields, and no code. Fixes the hidden-label and invite-code leaks.
Breaks any client that selects those two columns directly, so it ships only after the client change.

Why not a view: a view over `campaigns` either runs as its owner (bypasses the row rules) or needs the caller to hold the column
rights it is meant to hide. Why not a trigger that strips `rules` for players: a trigger cannot change what a SELECT returns.

## Every place the client reads `campaigns.rules` or `invite_code` (grep of js/, tools/, root pages, 2026-12-31)

All table reads go through three functions in `js/campaign.js`, all using `CAMPAIGN_COLS` (line 20: `'id, name, invite_code, ignore_player_ap, rules, dm_id, archived_at'`):

| Function | Line | Callers |
|---|---|---|
| `createCampaign` (`.insert().select(CAMPAIGN_COLS)`) | ~51 | DM Console create |
| `listMyCampaigns` | ~408 | `tools/characters.html:153`; Live Sheet 3610, 3822; CharGen 707; DM Console 6341 |
| `getCampaign` | ~431 | Live Sheet 993, 3662, 3706, 3896; CharGen 823, 1388, 1581; DM Console 5618 |

Direct consumers of the fields after those calls: `camp.invite_code` only in `tools/DM-Console.html:6384`; `camp.rules` in the Live Sheet
(3663, 3707, 3824, 3897) and CharGen/DM Console (many; they all read the object the three functions return, so they need no change if
the functions keep returning `rules`). Writes: `setCampaignRules` uses `.update({ rules })` with a literal value (fine under Step B:
a column UPDATE does not need SELECT unless the SET or WHERE reads the column), `regenerate_invite_code` is an RPC (fine).

## Client change list

Step A (before applying A), about 25 lines, all in the DM Console path:
1. `js/campaign.js`: add `getCampaignDmNotes(id)` (`from('campaign_dm_notes').select('notes').eq('campaign_id', id).maybeSingle()`) and
   `setCampaignDmNotes(id, text)` (`upsert({ campaign_id: id, notes: text, updated_at: new Date().toISOString() })`).
2. `tools/DM-Console.html` ~5861: delete the `dmNotes: dmNotesText.value` line (and its comment) from the rules blob built by Save rules.
3. `tools/DM-Console.html` ~5901-5911: the "Save notes" handler calls `setCampaignDmNotes` instead of `setCampaignRules`.
4. `tools/DM-Console.html` ~6430: load the textarea from `getCampaignDmNotes(currentCampId)` instead of `camp.rules.dmNotes`.
5. Check `_rulesBlobForSave` does not re-add `dmNotes`; update `testing/scripts/dm-console-ui-e2e.mjs` and fakes that stub the notes path.

Step B (before applying B), about 30 lines, all in `js/campaign.js`:
1. `CAMPAIGN_COLS` becomes `'id, name, ignore_player_ap, dm_id, archived_at'`.
2. A helper `attachPrivate(rows)` calls `supabase.rpc('get_my_campaign_private')` once and merges `rules` and `invite_code` onto each row by id
   (a row missing from the RPC result gets `rules: {}` and `invite_code: null`). Call it from `listMyCampaigns` and `getCampaign`
   (for `getCampaign`, filter the RPC rows by id), and after `createCampaign`'s insert.
3. Make it tolerant: if the RPC is missing (older database), fall back to selecting `rules, invite_code` directly, so the client can ship before B.
4. `tools/DM-Console.html:6384` needs no change (it still reads `camp.invite_code`; it is just empty for a non-DM, who never sees that panel).
5. Test fakes that answer `from('campaigns')` (`testing/scripts/cloud-e2e.mjs`, `dm-console-ui-e2e.mjs`, `lib/house-rules-fake-server.mjs`) need an RPC route.
I did not make these client changes on the branch: Step A is just over the 20-line limit I set and touches UI tests I cannot run here; Step B needs fake-server work.

## Risks to weigh before applying
- A: DMs see a blank notes box until the new client is live; their notes are safe in `campaign_dm_notes`. Rollback copies them back into `rules`.
- B: any stale browser tab or home-screen copy of the old app gets "permission denied for column rules" on every campaign load. Promote the
  client, wait a day, then apply. Rollback is one statement (restores the table-wide grant).
- B: future columns added to `campaigns` need an explicit `grant select (col)`.
- I tested both steps and both rollbacks on a throwaway Postgres built from `schema.sql` + `rls-policies.sql` (role switching, row-level rules and column grants
  exercised). I could not test against Supabase/PostgREST itself.
