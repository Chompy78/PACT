-- perf/rls-initplan (drafted 2026-12-31) — wrap auth.uid() as (select auth.uid()) in the 16 RLS policies the performance advisor flagged
-- (lint 0003 auth_rls_initplan). STATUS: DRAFT, not applied. Rollback: 2026-12-31-rls-initplan-auth-uid-rollback.sql.
--
-- WHY: a bare auth.uid() in a policy is re-evaluated for every row scanned; (select auth.uid()) is evaluated once per query.
-- SAME RESULTS: the expressions below are copied from pg_policies on the live project (2026-12-31) with the only edit being
--   auth.uid()  ->  (select auth.uid()).
-- ALTER POLICY changes only the expression: the policy name, command, roles ({public} for 15 of them, {anon,authenticated}
-- for feedback_insert) and PERMISSIVE kind stay as they are, and nothing is dropped, so there is no moment without a policy.
-- Safe to re-run. The other 4 policies (campaigns_update, character_dm_notes_all, ...) have no bare auth.uid() and are untouched.
-- Verify after applying (should return 0 rows):
--   select tablename, policyname from pg_policies where schemaname = 'public'
--     and (qual ~ 'auth\.uid\(\)' and qual !~ 'SELECT auth\.uid\(\)'  or with_check ~ 'auth\.uid\(\)' and with_check !~ 'SELECT auth\.uid\(\)');

alter policy ap_award_edits_select on public.ap_award_edits
  using ((is_campaign_dm(campaign_id) OR (EXISTS ( SELECT 1
   FROM characters c
  WHERE ((c.id = ap_award_edits.character_id) AND (c.owner_id = (select auth.uid())))))));

alter policy ap_awards_select on public.ap_awards
  using ((is_campaign_dm(campaign_id) OR (EXISTS ( SELECT 1
   FROM characters c
  WHERE ((c.id = ap_awards.character_id) AND (c.owner_id = (select auth.uid())))))));

alter policy campaign_invite_redemptions_select on public.campaign_invite_redemptions
  using (((redeemed_by = (select auth.uid())) OR (EXISTS ( SELECT 1
   FROM campaign_invites i
  WHERE ((i.id = campaign_invite_redemptions.invite_id) AND is_campaign_dm(i.campaign_id))))));

alter policy campaign_invites_select on public.campaign_invites
  using ((is_campaign_dm(campaign_id) OR (redeemed_by = (select auth.uid()))));

alter policy campaigns_delete on public.campaigns
  using ((dm_id = (select auth.uid())));

alter policy campaigns_insert on public.campaigns
  with check ((dm_id = (select auth.uid())));

alter policy campaigns_select on public.campaigns
  using (((dm_id = (select auth.uid())) OR is_campaign_dm(id) OR is_campaign_member(id)));

alter policy characters_delete on public.characters
  using (((owner_id = (select auth.uid())) OR is_campaign_dm_and_active(campaign_id)));

alter policy characters_insert on public.characters
  with check (((owner_id = (select auth.uid())) AND (campaign_id IS NULL) AND (ap = 0)));

alter policy characters_select on public.characters
  using (((owner_id = (select auth.uid())) OR is_campaign_dm(campaign_id)));

alter policy characters_update on public.characters
  using ((owner_id = (select auth.uid())))
  with check ((owner_id = (select auth.uid())));

alter policy feedback_insert on public.feedback
  with check (((char_length(message) between 1 and 2000) AND ((user_id IS NULL) OR (user_id = (select auth.uid())))));

alter policy gold_awards_select on public.gold_awards
  using ((is_campaign_dm(campaign_id) OR (EXISTS ( SELECT 1
   FROM characters c
  WHERE ((c.id = gold_awards.character_id) AND (c.owner_id = (select auth.uid())))))));

alter policy profiles_insert on public.profiles
  with check ((id = (select auth.uid())));

alter policy profiles_select on public.profiles
  using (((id = (select auth.uid())) OR shares_campaign(id)));

alter policy profiles_update on public.profiles
  using ((id = (select auth.uid())))
  with check ((id = (select auth.uid())));
