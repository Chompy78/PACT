-- export-json.sql — one JSON document with the current state of every table that holds user data. READ-ONLY.
-- Used by pact-db-backup.sh (the "lighter app-level" backup). It is the same idea as Query B in sql/full-backup.sql, widened to
-- cover tables that query leaves out (gold_awards, ap_award_edits, campaign_downtime_declarations, character_dm_notes, feedback).
-- character_backups is left out on purpose (large, server-side history); the pg_dump covers it.
-- Contains players' character data and DM notes: personal data. The backup script encrypts it; never commit a copy.
select jsonb_build_object(
  'schema',      'pact-cloud-backup/2',
  'captured_at', now(),
  'counts', jsonb_build_object(
     'characters', (select count(*) from public.characters), 'campaigns', (select count(*) from public.campaigns),
     'profiles', (select count(*) from public.profiles), 'ap_awards', (select count(*) from public.ap_awards)),
  'profiles',            (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.profiles t),
  'campaigns',           (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.campaigns t),
  'campaign_dms',        (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.campaign_dms t),
  'campaign_invites',    (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.campaign_invites t),
  'characters',          (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.characters t),
  'character_dm_notes',  (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.character_dm_notes t),
  'ap_awards',           (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.ap_awards t),
  'ap_award_edits',      (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.ap_award_edits t),
  'gold_awards',         (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.gold_awards t),
  'campaign_downtime_declarations', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.campaign_downtime_declarations t),
  'feedback',            (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from public.feedback t)
)::text;
