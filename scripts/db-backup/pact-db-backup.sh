#!/usr/bin/env bash
# pact-db-backup.sh — nightly encrypted logical backup of the PACT Supabase database. Plan: docs/BACKUP-AND-RESTORE.md.
# Run from cron on the home server (or by hand). READ-ONLY against the database: pg_dump and SELECTs only.
#
# Needs: bash, docker (the postgres:17 image supplies pg_dump/psql, matching Supabase's Postgres 17), gpg, and optionally rclone.
# Config comes from an env file OUTSIDE the repo (default ~/.config/pact-backup/env, mode 600) that you create yourself:
#   PACT_DB_URL=postgresql://...        # the database connection string (see the doc for which one). NEVER commit it.
#   PACT_GPG_RECIPIENT=<key id/email>   # a public key you have imported; keep the PRIVATE key off this machine
#   PACT_BACKUP_DIR=$HOME/pact-backups  # optional
#   PACT_RCLONE_REMOTE=gdrive:pact-backups   # optional off-site copy (rclone remote you have already configured)
#   PACT_BACKUP_DUMP=1                  # 1 = pg_dump of schema public (default); 0 = skip it
#   PACT_BACKUP_JSON=1                  # 1 = also write a readable JSON export of the key tables (default 1)
# The connection string is passed to docker by NAME (-e PACT_DB_URL), so it never appears in a process list or in this script's output.
set -euo pipefail
umask 077

ENV_FILE="${PACT_BACKUP_ENV:-$HOME/.config/pact-backup/env}"
if [ -r "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
: "${PACT_DB_URL:?PACT_DB_URL is not set (put it in $ENV_FILE)}"
: "${PACT_GPG_RECIPIENT:?PACT_GPG_RECIPIENT is not set (put it in $ENV_FILE)}"
DIR="${PACT_BACKUP_DIR:-$HOME/pact-backups}"
IMG="${PACT_PG_IMAGE:-postgres:17-alpine}"
DO_DUMP="${PACT_BACKUP_DUMP:-1}"; DO_JSON="${PACT_BACKUP_JSON:-1}"
HERE="$(cd "$(dirname "$0")" && pwd)"
DAY="$(date -u +%F)"; DOW="$(date -u +%u)"   # %u: 7 = Sunday
mkdir -p "$DIR/daily" "$DIR/weekly"
TMP="$(mktemp -d "$DIR/.tmp.XXXXXX")"; trap 'rm -rf "$TMP"' EXIT
export PACT_DB_URL

pg() { docker run --rm -i -e PACT_DB_URL "$IMG" "$@"; }

if [ "$DO_DUMP" = 1 ]; then
  # Structure + data of schema public (custom format = compressed, restorable table by table).
  pg sh -c 'pg_dump --format=custom --no-owner --no-privileges --schema=public "$PACT_DB_URL"' > "$TMP/public.dump"
  # Who the accounts are (id, email, created, signup metadata). NO password hashes: after a restore people use "forgot password".
  pg sh -c 'psql "$PACT_DB_URL" -v ON_ERROR_STOP=1 -At -c "\copy (select id, email, created_at, raw_user_meta_data from auth.users order by created_at) to stdout with csv header"' > "$TMP/auth_users.csv"
  # Row counts per table at dump time, used by the restore test.
  pg sh -c 'psql "$PACT_DB_URL" -v ON_ERROR_STOP=1 -At -F "," -c "select table_name, (xpath(\$\$/row/c/text()\$\$, query_to_xml(format(\$\$select count(*) as c from %I.%I\$\$, table_schema, table_name), false, true, \$\$\$\$)))[1]::text::bigint from information_schema.tables where table_schema = \$\$public\$\$ and table_type = \$\$BASE TABLE\$\$ order by 1"' > "$TMP/row_counts.csv"
fi
if [ "$DO_JSON" = 1 ]; then
  pg sh -c 'psql "$PACT_DB_URL" -v ON_ERROR_STOP=1 -At -f -' < "$HERE/export-json.sql" > "$TMP/pact-export.json"
fi
[ -n "$(ls -A "$TMP")" ] || { echo "nothing was written; check PACT_BACKUP_DUMP / PACT_BACKUP_JSON" >&2; exit 1; }
date -u +%FT%TZ > "$TMP/taken_at_utc.txt"

OUT="$DIR/daily/pact-$DAY.tar.gpg"
tar -C "$TMP" -cf - . | gpg --batch --yes --trust-model always --encrypt --recipient "$PACT_GPG_RECIPIENT" --output "$OUT"
[ -s "$OUT" ] || { echo "encrypted archive is empty" >&2; exit 1; }
( cd "$DIR/daily" && sha256sum "pact-$DAY.tar.gpg" > "pact-$DAY.tar.gpg.sha256" )
[ "$DOW" = 7 ] && cp -p "$OUT" "$DIR/weekly/pact-$DAY.tar.gpg"

# Retention on this machine: 14 daily, 8 weekly.
find "$DIR/daily"  -name 'pact-*.tar.gpg*' -mtime +13 -delete
find "$DIR/weekly" -name 'pact-*.tar.gpg*' -mtime +55 -delete

# Off-site copy (optional). Same retention remotely.
if [ -n "${PACT_RCLONE_REMOTE:-}" ]; then
  rclone copyto "$OUT" "$PACT_RCLONE_REMOTE/daily/pact-$DAY.tar.gpg"
  [ "$DOW" = 7 ] && rclone copyto "$OUT" "$PACT_RCLONE_REMOTE/weekly/pact-$DAY.tar.gpg"
  rclone delete --min-age 14d "$PACT_RCLONE_REMOTE/daily"
  rclone delete --min-age 56d "$PACT_RCLONE_REMOTE/weekly"
fi
echo "backup ok: $OUT ($(du -h "$OUT" | cut -f1))"
