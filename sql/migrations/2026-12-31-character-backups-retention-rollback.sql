-- ROLLBACK for 2026-12-31-character-backups-retention.sql (and its schedule file). Rows already purged cannot be brought back
-- by this script: that is why the function defaults to a dry run.
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'pact-purge-character-backups';
  end if;
end $$;
drop function if exists public.pact_purge_character_backups(integer, interval, boolean);
