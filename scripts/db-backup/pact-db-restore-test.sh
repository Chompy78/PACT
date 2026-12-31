#!/usr/bin/env bash
# pact-db-restore-test.sh <archive.tar.gpg> — monthly restore drill. Restores a backup into a THROWAWAY local Postgres (Docker) and
# compares row counts with the counts taken at dump time. Touches no real database. Needs docker and the gpg PRIVATE key
# (so run it where that key lives, not on the machine that makes the backups). Plan: docs/BACKUP-AND-RESTORE.md.
set -euo pipefail
umask 077
ARCH="${1:?usage: $0 <pact-YYYY-MM-DD.tar.gpg>}"
IMG="${PACT_PG_IMAGE:-postgres:17-alpine}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SHIMS="$HERE/../../testing/scripts/creation-lock-guard-test/award-shims.sql"   # stands in for Supabase's auth schema and roles
C="pact-restore-test-$$"; W="$(mktemp -d)"
trap 'docker rm -f "$C" >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
gpg --batch --decrypt "$ARCH" | tar -C "$W" -xf -
[ -s "$W/public.dump" ] || { echo "this archive has no public.dump (JSON-only backup?)"; exit 2; }
docker run -d --name "$C" -e POSTGRES_PASSWORD=pw "$IMG" >/dev/null
for i in $(seq 1 30); do docker exec "$C" pg_isready -U postgres -q && break; sleep 1; done; sleep 2
psqlc() { docker exec -i "$C" psql -U postgres -v ON_ERROR_STOP=1 -q -At "$@"; }
psqlc < "$SHIMS" >/dev/null
psqlc -c "drop schema public cascade"   # the dump recreates it
docker cp "$W/public.dump" "$C:/tmp/public.dump"
# pre-data (tables), data (triggers off so foreign keys to auth.users do not block), stub accounts, post-data (constraints, indexes, policies)
docker exec "$C" pg_restore -U postgres -d postgres --no-owner --section=pre-data /tmp/public.dump
docker exec "$C" pg_restore -U postgres -d postgres --no-owner --section=data --disable-triggers /tmp/public.dump
psqlc -c "insert into auth.users(id) select id from public.profiles on conflict do nothing"
docker exec "$C" pg_restore -U postgres -d postgres --no-owner --section=post-data /tmp/public.dump
# compare
fail=0
while IFS=, read -r tbl want; do
  got=$(psqlc -c "select count(*) from public.\"$tbl\"" </dev/null)
  if [ "$got" = "$want" ]; then echo "ok    $tbl $got"; else echo "DIFF  $tbl dump-time=$want restored=$got"; fail=1; fi
done < "$W/row_counts.csv"
echo "functions restored: $(psqlc -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'")  policies: $(psqlc -c "select count(*) from pg_policies where schemaname='public'")"
echo "NOTE: counts are taken a moment before/after the dump, so a difference of a row or two on a busy night is normal; a big gap is not."
exit $fail
