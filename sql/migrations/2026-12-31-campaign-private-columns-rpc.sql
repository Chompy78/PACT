-- fix/campaign-dm-notes-private, STEP B of 2 (drafted 2026-12-31) — players stop reading campaigns.invite_code and the
-- full campaigns.rules blob directly; they get a filtered copy from one RPC. DM sees everything, as now.
-- STATUS: DRAFT, not applied. BREAKS any client that still selects `rules` or `invite_code` from campaigns.
-- DO NOT APPLY until js/campaign.js ships the change list in docs/plans/2026-12-31-campaign-private-columns.md and has
-- been promoted to main (GitHub Pages + service worker cache: allow a day for stale tabs). Rollback: ...-rollback.sql.
-- Review source: cm-pact-campaign/plans/2026-12-31-review-pact-data-and-security.md (finding S2). Apply STEP A first.
--
-- WHAT IT DOES
--   * get_my_campaign_private(): one row per campaign the caller can see (same rule as campaigns_select).
--       DM of the campaign : rules as stored, and the invite_code.
--       Player (member)    : rules WITHOUT `dmNotes`, with `customFields` cut down to the entries whose visible = 'true'
--                            (the same test get_character_visible_fields uses), and invite_code NULL.
--   * campaigns: table-level SELECT is replaced by SELECT on every column EXCEPT rules and invite_code. (Today the grant
--     is table-wide, so a column-level REVOKE alone would do nothing.) UPDATE stays column-level on ignore_player_ap and
--     rules; INSERT unchanged.
-- WHAT IT CHECKED (live, 2026-12-31): policies on campaigns do not mention rules or invite_code; the three triggers on
--   campaigns are SECURITY DEFINER or set_updated_at (no column reads as the caller); the only non-definer functions that
--   mention these columns are find_campaign_by_invite_code (already revoked from clients) and gen_invite_code.
-- FUTURE COLUMNS: with a column-level SELECT grant, a new column on campaigns is invisible to clients until it is granted
--   (`grant select (new_col) on public.campaigns to authenticated`). That is the point, but remember it.
-- ALSO: `select *` on campaigns now fails for signed-in users (permission denied for column). The app never does it;
--   check ad-hoc scripts and testing/ fakes before applying.

create or replace function public.get_my_campaign_private()
 returns table(campaign_id uuid, rules jsonb, invite_code text)
 language plpgsql stable security definer set search_path to 'public', 'pg_temp'
as $function$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  return query
    select c.id,
           case when public.is_campaign_dm(c.id) then c.rules
                else
                  case when jsonb_typeof(c.rules) = 'object' then
                    (c.rules - 'dmNotes' - 'customFields')
                    || case when jsonb_typeof(c.rules -> 'customFields') = 'object' then
                         jsonb_build_object('customFields', coalesce(
                           (select jsonb_object_agg(e.key, e.value)
                              from jsonb_each(c.rules -> 'customFields') e
                             where (e.value ->> 'visible') = 'true'), '{}'::jsonb))
                       else '{}'::jsonb end
                  else c.rules end
           end,
           case when public.is_campaign_dm(c.id) then c.invite_code else null end
      from public.campaigns c
     where c.dm_id = auth.uid() or public.is_campaign_dm(c.id) or public.is_campaign_member(c.id);
end;
$function$;
revoke execute on function public.get_my_campaign_private() from public, anon;
grant  execute on function public.get_my_campaign_private() to authenticated;

revoke select on public.campaigns from authenticated;
grant  select (id, name, dm_id, ignore_player_ap, archived_at, created_at, updated_at) on public.campaigns to authenticated;
