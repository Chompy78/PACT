-- OPTIONAL, SUPABASE ONLY (pg_cron is installed on the project; it does not exist on the plain Postgres the test harnesses use,
-- so this file is kept out of every harness, like 2026-10-10-blank-row-purge-schedule.sql).
-- Requires 2026-12-31-character-backups-retention.sql first. STATUS: DRAFT, not applied.
-- Runs the purge for real, Sundays 03:30 UTC (half an hour after the blank-character purge). Run the dry run by hand first and
-- check the counts look sane.
-- Inspect:  select * from cron.job where jobname = 'pact-purge-character-backups';
--           select * from cron.job_run_details order by start_time desc limit 5;
-- Remove:   select cron.unschedule('pact-purge-character-backups');

create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job where jobname = 'pact-purge-character-backups';
select cron.schedule('pact-purge-character-backups', '30 3 * * 0',
                     $$select public.pact_purge_character_backups(100, interval '30 days', false)$$);
