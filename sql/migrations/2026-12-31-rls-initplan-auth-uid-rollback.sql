-- ROLLBACK for 2026-12-31-rls-initplan-auth-uid.sql: the 16 policy expressions exactly as they were on the live project, 2026-12-31.

alter policy ap_award_edits_select on public.ap_award_edits
  using ((is_campaign_dm(campaign_id) OR (EXISTS ( SELECT 1
   FROM characters c
  WHERE ((c.id = ap_award_edits.character_id) AND (c.owner_id = auth.uid()))))));

alter policy ap_awards_select on public.ap_awards
  using ((is_campaign_dm(campaign_id) OR (EXISTS ( SELECT 1
   FROM characters c
  WHERE ((c.id = ap_awards.character_id) AND (c.owner_id = auth.uid()))))));

alter policy campaign_invite_redemptions_select on public.campaign_invite_redemptions
  using (((redeemed_by = auth.uid()) OR (EXISTS ( SELECT 1
   FROM campaign_invites i
  WHERE ((i.id = campaign_invite_redemptions.invite_id) AND is_campaign_dm(i.campaign_id))))));

alter policy campaign_invites_select on public.campaign_invites
  using ((is_campaign_dm(campaign_id) OR (redeemed_by = auth.uid())));

alter policy campaigns_delete on public.campaigns
  using ((dm_id = auth.uid()));

alter policy campaigns_insert on public.campaigns
  with check ((dm_id = auth.uid()));

alter policy campaigns_select on public.campaigns
  using (((dm_id = auth.uid()) OR is_campaign_dm(id) OR is_campaign_member(id)));

alter policy characters_delete on public.characters
  using (((owner_id = auth.uid()) OR is_campaign_dm_and_active(campaign_id)));

alter policy characters_insert on public.characters
  with check (((owner_id = auth.uid()) AND (campaign_id IS NULL) AND (ap = 0)));

alter policy characters_select on public.characters
  using (((owner_id = auth.uid()) OR is_campaign_dm(campaign_id)));

alter policy characters_update on public.characters
  using ((owner_id = auth.uid()))
  with check ((owner_id = auth.uid()));

alter policy feedback_insert on public.feedback
  with check (((char_length(message) between 1 and 2000) AND ((user_id IS NULL) OR (user_id = auth.uid()))));

alter policy gold_awards_select on public.gold_awards
  using ((is_campaign_dm(campaign_id) OR (EXISTS ( SELECT 1
   FROM characters c
  WHERE ((c.id = gold_awards.character_id) AND (c.owner_id = auth.uid()))))));

alter policy profiles_insert on public.profiles
  with check ((id = auth.uid()));

alter policy profiles_select on public.profiles
  using (((id = auth.uid()) OR shares_campaign(id)));

alter policy profiles_update on public.profiles
  using ((id = auth.uid()))
  with check ((id = auth.uid()));
