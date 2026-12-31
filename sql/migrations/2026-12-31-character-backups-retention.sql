-- fix/character-backups-retention (drafted 2026-12-31) — a retention rule for public.character_backups.
-- STATUS: DRAFT, not applied. Rollback: 2026-12-31-character-backups-retention-rollback.sql.
-- Review source: cm-pact-campaign/plans/2026-12-31-review-pact-data-and-security.md (finding R3).
--
-- WHAT IS TRUE TODAY (read from the live snapshot_character() and table, 2026-12-31)
--   * A trigger copies a character's OLD row into character_backups on every real change ('update') and on delete ('delete').
--   * It trims to the newest 50 'update' snapshots only for characters NOT in a campaign. Campaign characters are never trimmed.
--   * There is no foreign key (on purpose, so a backup survives the character's deletion), so the 'delete' snapshot of a
--     removed character, and all its older snapshots, stay forever. RLS is on with no policies: no client can read the table.
--   * Size on 2026-12-31: about 1,100 rows, ~6 MB. Growth is slow; the problem is that nothing ever shrinks.
-- WHAT THIS ADDS
--   public.pact_purge_character_backups(p_keep, p_deleted_after, p_dry_run)
--     1. For every character that still exists, keeps the newest p_keep 'update' snapshots (default 100) and deletes older ones.
--        This covers campaign characters too. Snapshots with reason 'delete' are not touched by this rule.
--     2. For characters that no longer exist in public.characters, deletes ALL their snapshots once the newest one is older than
--        p_deleted_after (default 30 days). So there is a 30-day window in which a deleted character can still be restored by
--        hand from the dashboard, then the data is gone (this is also the privacy erase path for a removed player/character).
--     p_dry_run defaults to TRUE: it only counts. Nothing is deleted until you call it with p_dry_run := false.
--   The function is SECURITY DEFINER with a fixed search_path, and is NOT executable by anon or authenticated.
-- TO TRY IT BY HAND (SQL editor):   select * from public.pact_purge_character_backups();                       -- dry run: counts only
--                                   select * from public.pact_purge_character_backups(100, interval '30 days', false);   -- really delete
-- TO RUN IT ON A SCHEDULE: 2026-12-31-character-backups-retention-schedule.sql (pg_cron is installed on the project).
-- LEAVES ALONE: snapshot_character() and its own 50-snapshot trim for solo characters.

create or replace function public.pact_purge_character_backups(
    p_keep          integer  default 100,
    p_deleted_after interval default interval '30 days',
    p_dry_run       boolean  default true)
 returns table(extra_update_rows bigint, removed_character_rows bigint, dry_run boolean)
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_extra   bigint;
  v_removed bigint;
begin
  if p_keep is null or p_keep < 5 then
    raise exception 'p_keep must be at least 5';
  end if;
  if p_deleted_after is null or p_deleted_after < interval '1 day' then
    raise exception 'p_deleted_after must be at least 1 day';
  end if;

  -- Rule 1: surplus 'update' snapshots of characters that still exist.
  -- Rule 2: every snapshot of a character that no longer exists, once its newest snapshot is old enough.
  -- (Written as CTEs, not temp tables, so the function can be called twice in one transaction.)
  select count(*) into v_extra from (
    select b.id,
           row_number() over (partition by b.character_id order by b.captured_at desc, b.id desc) as rn
      from public.character_backups b
     where b.reason = 'update'
       and exists (select 1 from public.characters c where c.id = b.character_id)) x
   where x.rn > p_keep;

  select count(*) into v_removed
    from public.character_backups b
   where not exists (select 1 from public.characters c where c.id = b.character_id)
     and b.character_id in (select character_id from public.character_backups
                             group by character_id
                            having max(captured_at) < now() - p_deleted_after);

  if not p_dry_run then
    delete from public.character_backups
     where id in (select id from (
                    select b.id,
                           row_number() over (partition by b.character_id order by b.captured_at desc, b.id desc) as rn
                      from public.character_backups b
                     where b.reason = 'update'
                       and exists (select 1 from public.characters c where c.id = b.character_id)) x
                   where x.rn > p_keep);
    delete from public.character_backups b
     where not exists (select 1 from public.characters c where c.id = b.character_id)
       and b.character_id in (select character_id from public.character_backups
                               group by character_id
                              having max(captured_at) < now() - p_deleted_after);
  end if;

  return query select v_extra, v_removed, p_dry_run;
end;
$function$;

revoke execute on function public.pact_purge_character_backups(integer, interval, boolean) from public, anon, authenticated;
comment on function public.pact_purge_character_backups(integer, interval, boolean) is
  'Retention for character_backups: keep the newest p_keep update snapshots per existing character; delete all snapshots of a deleted character once the newest is older than p_deleted_after. Dry run by default.';
