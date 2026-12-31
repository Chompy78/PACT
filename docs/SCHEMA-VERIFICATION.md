# Does the repo's SQL reproduce the live database? What is verified, and how to check again

Written 31 December 2026. This replaces the old claim in `supabase/config.toml` ("verified 2026-08-03 ... 8 tables, every column,
25 functions"), which is out of date: production now has 13 tables and 90 functions.

## What the repo claims to be

`sql/schema.sql` + `sql/rls-policies.sql` are the fresh-install path (and what the CI test database is built from).
`sql/migrations/` are the dated changes applied to production. Nothing in CI compares either against the live database.

## What I checked on 2026-12-31 (read-only catalogue queries on the live project; a throwaway Postgres 17 built from the two files)

| Check | Live | Fresh build from the repo | Result |
|---|---|---|---|
| Tables in `public` | 13 | 13 | same |
| Policies | 20 | 20 | same, and the policy fingerprint (name, command, roles, USING, WITH CHECK) is identical |
| Triggers | 21 | 21 | same count |
| Functions | 90 | 88 | **differ**: live has `dm_reopen_creation(uuid, text)` and `dm_set_creation_ceiling(uuid, integer)`, which exist only in `sql/migrations/` (2026-09-01 and later) and were never folded into `rls-policies.sql` |
| 10 invite/backup functions compared by text fingerprint | | | 5 identical (`find_campaign_by_invite_code`, `gen_invite_code`, `peek_player_invite`, `redeem_character_claim`, `redeem_player_invite`). 5 differ in text: `join_campaign` and `redeem_dm_invite` differ in comments only (read side by side); `bind_character_to_campaign`, `regenerate_invite_code` (live copy has Windows line endings) and `snapshot_character` differ in text and I did not diff them line by line |

## What I did NOT verify

- Column-by-column equality of all 13 tables, indexes, constraints, grants, storage policies, extensions, cron jobs.
- The other 80 function bodies (only the 10 above were fingerprinted).
- That the repo files produce the same result as running every migration in order.
- I did not make a schema dump (`pg_dump`) of production; nothing here is a dump.

So the honest statement today is: tables, policy and trigger counts match, policy text matches, and the fresh-install path is
**missing two live functions**. Fix that by folding those two into `rls-policies.sql` (copy from the live definition, not from the old migration).

## How to re-verify (read-only, about 5 minutes)

1. Production: Supabase dashboard, SQL editor, paste `sql/verify-schema-counts.sql`, run, save the four result sets.
   (It reads only the system catalogues, never a player table.)
2. Reference build, on any machine with Docker (touches no real database):
   ```
   cd testing/scripts/creation-lock-guard-test
   docker run -d --name pact-verify -e POSTGRES_PASSWORD=pw postgres:17-alpine
   sleep 5
   cat award-shims.sql ../../../sql/schema.sql ../../../sql/rls-policies.sql \
     | docker exec -i pact-verify psql -U postgres -v ON_ERROR_STOP=1 -q
   docker exec -i pact-verify psql -U postgres -f - < ../../../sql/verify-schema-counts.sql
   docker rm -f pact-verify
   ```
   (`award-shims.sql` stands in for Supabase's `auth` schema and roles.)
3. Compare: counts and the policy fingerprint should match. Then compare the function fingerprints: any difference means "look",
   not "broken" (comments and line endings change the value). Use `select pg_get_functiondef(oid) ...` for the two sides and diff.
4. Update the table above and the date.

## Suggested follow-up (not done)

A weekly CI job that does step 2 and compares to a stored list of expected counts would catch drift automatically; comparing against
production needs a read-only database role and a secret, so it is a decision for John (see `docs/BACKUP-AND-RESTORE.md`, which needs the same secret).
