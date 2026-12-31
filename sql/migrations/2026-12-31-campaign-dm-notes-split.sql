-- fix/campaign-dm-notes-private, STEP A of 2 (drafted 2026-12-31) — move the campaign-wide DM notes out of campaigns.rules.
-- STATUS: DRAFT, not applied. Rollback: 2026-12-31-campaign-dm-notes-split-rollback.sql.
-- Review source: cm-pact-campaign/plans/2026-12-31-review-pact-data-and-security.md (finding S2).
--
-- THE PROBLEM
--   Every campaign member can SELECT campaigns.rules (players need most of it: house rules, starting tier, AP rules).
--   DM Console stores the DM's private campaign notes in that same blob under the key `dmNotes`, so every player in the
--   campaign can read them with a plain table read. (I saw the key name; I did not read any note's contents.)
-- WHAT THIS DOES
--   1. New table campaign_dm_notes (one row per campaign): a DM of the campaign can read it; clients can write it only
--      while the campaign is active (same rule as writing campaigns.rules today); players get nothing.
--   2. Copies each existing rules->>'dmNotes' into it, then removes the key from campaigns.rules.
--   3. A BEFORE INSERT/UPDATE trigger on campaigns that strips `dmNotes` from any rules blob written from now on. If a
--      stale browser tab or old build still saves notes the old way, a NON-EMPTY note is redirected into the new table
--      (never an empty one, so an old build's blank box cannot wipe the real notes) and the key is dropped from rules.
-- ORDER OF WORK: ship the DM Console change first (read/write campaign_dm_notes instead of rules.dmNotes — see
--   docs/plans/2026-12-31-campaign-private-columns.md), then apply this. Applied before the client ships, DMs see an
--   empty notes box until it does (their notes are safe in the new table).
-- NOT in this file: hidden custom-field LABELS and the player invite code are still readable by players. That needs
--   STEP B (2026-12-31-campaign-private-columns-rpc.sql), which breaks old clients, so it is separate.

create table if not exists public.campaign_dm_notes (
  campaign_id uuid primary key references public.campaigns(id) on delete cascade,
  notes       text not null default '',
  updated_at  timestamptz not null default now()
);
alter table public.campaign_dm_notes enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='campaign_dm_notes' and policyname='campaign_dm_notes_select') then
    create policy campaign_dm_notes_select on public.campaign_dm_notes for select to authenticated
      using (public.is_campaign_dm(campaign_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='campaign_dm_notes' and policyname='campaign_dm_notes_insert') then
    create policy campaign_dm_notes_insert on public.campaign_dm_notes for insert to authenticated
      with check (public.is_campaign_dm_and_active(campaign_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='campaign_dm_notes' and policyname='campaign_dm_notes_update') then
    create policy campaign_dm_notes_update on public.campaign_dm_notes for update to authenticated
      using (public.is_campaign_dm_and_active(campaign_id)) with check (public.is_campaign_dm_and_active(campaign_id));
  end if;
end $$;

revoke all on public.campaign_dm_notes from public, anon;
grant select, insert, update on public.campaign_dm_notes to authenticated;

-- Copy existing notes across, then drop the key. Run from the SQL editor (no JWT), so pact_guard_char_house_rules and
-- the other campaigns triggers treat it as an admin session. Safe to re-run: the copy only inserts missing rows.
insert into public.campaign_dm_notes (campaign_id, notes)
  select id, rules ->> 'dmNotes' from public.campaigns
   where jsonb_typeof(rules) = 'object' and coalesce(rules ->> 'dmNotes', '') <> ''
  on conflict (campaign_id) do nothing;

create or replace function public.pact_split_campaign_dm_notes()
 returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
begin
  if NEW.rules is null or jsonb_typeof(NEW.rules) <> 'object' or not (NEW.rules ? 'dmNotes') then
    return NEW;
  end if;
  if TG_OP = 'UPDATE' and jsonb_typeof(NEW.rules -> 'dmNotes') = 'string' and coalesce(NEW.rules ->> 'dmNotes', '') <> '' then
    insert into public.campaign_dm_notes (campaign_id, notes) values (NEW.id, NEW.rules ->> 'dmNotes')
      on conflict (campaign_id) do update set notes = excluded.notes, updated_at = now();
  end if;
  NEW.rules := NEW.rules - 'dmNotes';
  return NEW;
end;
$function$;
revoke execute on function public.pact_split_campaign_dm_notes() from public, anon, authenticated;

drop trigger if exists trg_campaigns_dmnotes_split on public.campaigns;
create trigger trg_campaigns_dmnotes_split before insert or update on public.campaigns
  for each row execute function public.pact_split_campaign_dm_notes();

-- Remove the key from rows that still carry it (the trigger strips it on this update; the copy above already ran).
update public.campaigns set rules = rules where jsonb_typeof(rules) = 'object' and rules ? 'dmNotes';
