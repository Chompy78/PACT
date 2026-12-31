-- ROLLBACK for 2026-12-31-campaign-dm-notes-split.sql: put the notes back into campaigns.rules.dmNotes, then remove
-- the trigger, function and table. Run it BEFORE reverting the client, or DMs' notes boxes go blank.
drop trigger if exists trg_campaigns_dmnotes_split on public.campaigns;   -- first, so the next update does not strip the key again
update public.campaigns c
   set rules = jsonb_set(case when jsonb_typeof(c.rules) = 'object' then c.rules else '{}'::jsonb end, '{dmNotes}', to_jsonb(n.notes))
  from public.campaign_dm_notes n
 where n.campaign_id = c.id and n.notes <> '';
drop function if exists public.pact_split_campaign_dm_notes();
drop table if exists public.campaign_dm_notes;
