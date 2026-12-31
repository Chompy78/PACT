-- ROLLBACK for 2026-12-31-campaign-private-columns-rpc.sql: restore the table-wide SELECT grant and drop the RPC.
revoke select (id, name, dm_id, ignore_player_ap, archived_at, created_at, updated_at) on public.campaigns from authenticated;
grant  select on public.campaigns to authenticated;
drop function if exists public.get_my_campaign_private();
