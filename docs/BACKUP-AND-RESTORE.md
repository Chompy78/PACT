# PACT backup and restore plan

Written 31 December 2026. Status: PLAN plus a tested script. Nothing here is switched on; the GitHub Action is a disabled draft.

## The assumption, and what happens if it is wrong

John believes the Supabase project is on the **free plan**. I could not confirm it (the tools I used do not show the plan).
**[VERIFY]**: Supabase dashboard, Organization, Billing. Evidence that supports it: `.github/workflows/supabase-keepalive.yml` says
the project is on the free tier and it auto-paused on 25 July 2026.

Working assumption: free plan means **no managed daily backups and no point-in-time recovery**. If the project is on Pro, you
get daily backups for 7 days in the dashboard, which makes this plan a second, independent copy rather than the only one. Either way
the plan below is worth doing: a managed backup lives in the same account as the database.

## What protects the data today (read from the repo and the live database, 2026-12-31)

| Layer | Covers | Gap |
|---|---|---|
| `character_backups` table (trigger) | every change and delete of a character | same database: lost with it. No client can read it. Unbounded for campaign characters (retention draft: `sql/migrations/2026-12-31-character-backups-retention.sql`) |
| Players' "Export backup" button | one player's own characters | depends on each player pressing it |
| `sql/full-backup.sql` (manual, dashboard) | current rows of 6 tables | manual; misses `gold_awards`, `ap_award_edits`, `character_dm_notes`, `campaign_downtime_declarations`, `feedback`; its text still says "6 of 15 characters" (live had 41 in the 2026-12-31 review) |
| Supabase managed backup | Pro plan only | none on the free plan (assumed) |

Live database size on 2026-12-31: 20 MB total (Postgres 17.12). A nightly compressed dump is well under 1 MB of real data, so storage is not a cost issue.

## The plan

Nightly encrypted logical dump, copied off-site, kept 14 daily + 8 weekly, with a monthly restore drill.

1. **Where it runs. Recommended: the home server (cron).** The connection string stays on a machine you control, retention is a simple file prune,
   and nothing sensitive touches a public repository. **Alternative: GitHub Actions** (`.github/workflows/db-backup-draft.yml`, disabled). This repository is
   PUBLIC (checked with `gh repo view`, 2026-12-31), so artifacts and logs may be readable by anyone: the file is encrypted before it leaves the runner. Pick one; do not run both at first.
2. **What it takes.** `pg_dump` of schema `public` (structure and data, custom format), a CSV of who the accounts are (`id, email, created_at, signup metadata`; **no password hashes**),
   per-table row counts, and a readable JSON export (`scripts/db-backup/export-json.sql`: the "lighter app-level" copy, useful for rescuing one character by eye).
3. **Encryption.** The archive is encrypted with a GPG **public** key. The private key lives only with you (offline or on the machine where you do the restore drill), never on the backup machine or in GitHub.
   The dump contains every player's characters, DM notes and email addresses: treat it as personal data. Nothing is ever committed.
4. **Off-site copy.** `rclone` to a cloud folder you already use (the script reads `PACT_RCLONE_REMOTE`; same 14/8 retention remotely). With the Action, the artifact is the off-site copy (14 days daily, 56 days weekly).
5. **Retention.** 14 daily files + 8 weekly (Sunday) files. Files are about 50 KB to a few hundred KB each.
6. **Monthly restore drill** into a throwaway local Postgres (`scripts/db-backup/pact-db-restore-test.sh`). A backup you have not restored is a guess.

### The secret (name only; you add it yourself, it never goes in the repo)

`PACT_DB_URL` — a Postgres connection string for the Supabase project. In the Supabase dashboard (Connect), choose the **Session pooler** string
(the direct `db.<ref>.supabase.co` host is IPv6-only on the free plan, and many home networks and GitHub runners have no IPv6). Its user is `postgres.<project-ref>`.
Put it in `~/.config/pact-backup/env` on the home server (mode 600), or in GitHub as the repository secret `PACT_DB_URL`.

Two more values, not secret: `PACT_GPG_RECIPIENT` (the key's email or fingerprint) and, optionally, `PACT_RCLONE_REMOTE` (for example `gdrive:pact-backups`).

Least privilege (optional): `sql/migrations/2026-12-31-backup-readonly-role.sql` creates a read-only login `pact_backup_ro`, so the backup does not need the `postgres` password.
You set that role's password yourself. Whether Supabase lets you grant it BYPASSRLS is **[VERIFY]** (the `postgres` role holds the attribute, which should be enough). If refused, use the `postgres` string.

## Set-up, step by step (home server)

```bash
# 1. One-time: make a key pair on a machine that is NOT the backup machine, export the PUBLIC half, import it on the backup machine
gpg --quick-generate-key "PACT backups <you@example>" default default 2y
gpg --armor --export "you@example" > pact-backup-public.asc            # on the key machine
gpg --import pact-backup-public.asc                                    # on the backup machine (public key only)

# 2. The env file (you type the real values; never paste them into chat or the repo)
mkdir -p ~/.config/pact-backup && chmod 700 ~/.config/pact-backup
cat > ~/.config/pact-backup/env <<'ENV'
PACT_DB_URL=<session pooler connection string>
PACT_GPG_RECIPIENT=you@example
PACT_BACKUP_DIR=/data/backups/pact
# PACT_RCLONE_REMOTE=gdrive:pact-backups
ENV
chmod 600 ~/.config/pact-backup/env

# 3. Try it once by hand, then check the file
/data/projects/creative/pact/scripts/db-backup/pact-db-backup.sh
ls -l /data/backups/pact/daily

# 4. Schedule it (crontab -e): 03:15 server time every day, output to a log
15 3 * * * /data/projects/creative/pact/scripts/db-backup/pact-db-backup.sh >> /data/backups/pact/backup.log 2>&1
```

The lighter app-level option on its own (no pg_dump, JSON only): add `PACT_BACKUP_DUMP=0` to the env file.

### Monthly restore drill (do this on the machine that holds the private key)

```bash
scripts/db-backup/pact-db-restore-test.sh /data/backups/pact/daily/pact-2027-01-31.tar.gpg
```
It decrypts, starts a throwaway Postgres in Docker, restores, and prints `ok` or `DIFF` per table against the counts taken at dump time, plus the function and policy counts.
A difference of a row or two on a busy night is normal. Put the date and result in `CHANGELOG.md` or the task board. Delete nothing by hand: the container removes itself.

## Restore scenarios

- **One character overwritten or deleted, project fine:** use `character_backups` (server-side) with the recipes in `sql/migrations/2026-08-07-character-backups.sql`, from the dashboard SQL editor. Fastest, no file needed.
- **A player lost a character and `character_backups` has nothing:** open `pact-export.json` from the latest archive (decrypt, untar), find the character by id or name, paste its `stats` into a new row or hand the player the JSON to import.
- **Whole project lost (deleted, corrupted, or paused and unrecoverable):** new Supabase project, then (a) `pg_restore --no-owner` the `public.dump` (pre-data, data, post-data, as the drill script does);
  (b) re-run `sql/rls-policies.sql` (declared safe to re-run) to put grants, policies and functions back, because the dump is taken with `--no-privileges`;
  (c) recreate the accounts from `auth_users.csv` with the same ids (Auth admin API), then ask people to use "forgot password"; (d) point `js/supabase-client.js` at the new project.
  **Not rehearsed on a real Supabase project** and step (c) has no script yet. This is the weakest part of the plan; the drill proves (a) only.

## What I verified and what I could not test

Verified (by running it): the dump, archive, checksum, decrypt and restore-drill scripts end to end on this server, against a throwaway Postgres 17 built from `schema.sql` + `rls-policies.sql` with a few test rows
and a throwaway test GPG key: all 13 tables restored with matching counts, 88 functions and 20 policies present. The read-only role file applies, re-applies and rolls back, and cannot write.
Verified by reading: Postgres 17.12 and 20 MB size on the live project; `postgres` can create roles and bypass RLS; the repo is public; the existing backup layers above.

Could NOT test: any connection to the real Supabase project (I was told never to use or print its connection string); the session-pooler string; `pg_dump` against Supabase's managed Postgres
(version 17 client matches server 17.12, but Supabase-specific objects were not exercised); `rclone` upload; the GitHub Action; the read-only role on Supabase; a restore into a real Supabase project; cron timing.
First real run: run `pact-db-backup.sh` by hand, then the restore drill, before trusting the schedule.

## Risks to weigh

- The backup machine holds a connection string with read access to every player's data. Protect the env file (mode 600) and use the read-only role if Supabase allows.
- If you lose the GPG private key, every backup is unreadable. Store it in two places.
- Free-plan pausing is a separate risk (the project pauses after about 7 days idle; the GitHub keep-alive ping runs every 3 days, and GitHub switches scheduled workflows off after 60 days without repository activity). A home-server cron that calls the same health endpoint would be a second ping.
- The Action's artifacts sit on GitHub's servers for 14 or 56 days; encrypted, but it is still personal data on a third party. The home-server route avoids that.
