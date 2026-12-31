-- feat/invite-rate-limiting (drafted 2026-12-31) — limit failed invite/code attempts per signed-in user.
-- STATUS: DRAFT. Not applied to production. John applies it (SQL editor, one run). Rollback: 2026-12-31-invite-rate-limit-rollback.sql.
-- Review source: cm-pact-campaign/plans/2026-12-31-review-pact-data-and-security.md (finding S1).
-- Task: docs/TASK_BOARD_NEXT.md `feat/invite-rate-limiting`; decision D-GH-2026-08-09-harden-invitation-system.
--
-- WHAT IT DOES
--   * Adds public.invite_attempts (user, kind, time) — no client can read or write it.
--   * Adds two helpers: pact_invite_guard() raises once the caller has 10 failed attempts in the last hour;
--     pact_invite_fail(kind) records one failed attempt (and prunes that user's rows older than a day).
--   * Rebuilds six functions with the SAME signatures, SECURITY DEFINER and `search_path = public, pg_temp`:
--     join_campaign, bind_character_to_campaign, redeem_player_invite, redeem_dm_invite,
--     redeem_character_claim, peek_player_invite. Each now (1) calls the guard, (2) records a failure when the
--     code/token does not match.
--
-- THE ONE BEHAVIOUR CHANGE YOU MUST KNOW ABOUT
--   A PostgreSQL function that raises an error rolls back everything it did in that call — including a row it
--   just inserted to count the failure. So "record the failure, then raise" would count nothing. To make the
--   count stick, a FAILED lookup now RETURNS NORMALLY instead of raising:
--       join_campaign / bind_character_to_campaign  -> return NULL
--       redeem_player_invite / redeem_dm_invite / redeem_character_claim -> return zero rows
--       peek_player_invite -> unchanged (it already returned valid=false and never raised)
--   Only the "too many attempts" block raises (that rollback is harmless). Every other error (not signed in,
--   already joined, character not found, name clash ...) still raises exactly as before.
--   js/campaign.js on this branch already turns NULL / zero rows into the same error text the server used to
--   send. SHIP AND PROMOTE THAT CLIENT CHANGE BEFORE APPLYING THIS FILE; it works against the old functions too.
--
-- Rebuilt from the LIVE definitions read on 2026-12-31 (pg_get_functiondef), NOT from an older migration
-- (sql/migrations/README.md explains why). If a function has changed since, re-read it before applying.
-- find_campaign_by_invite_code() is left alone (still revoked from every client role).

create table if not exists public.invite_attempts (
  id           bigint generated always as identity primary key,
  user_id      uuid        not null,
  kind         text        not null,
  attempted_at timestamptz not null default now()
);
create index if not exists idx_invite_attempts_user_time on public.invite_attempts (user_id, attempted_at desc);
alter table public.invite_attempts enable row level security;   -- no policies: clients get nothing
revoke all on public.invite_attempts from public, anon, authenticated;
comment on table public.invite_attempts is
  'Failed invite-code / invite-token attempts, one row each. Written only by pact_invite_fail() (inside the invite RPCs), read only by pact_invite_guard(). A user''s rows older than a day are pruned on their next failure.';

create or replace function public.pact_invite_guard()
 returns void language plpgsql set search_path to 'public', 'pg_temp'
as $function$
declare v_n integer;
begin
  select count(*) into v_n from public.invite_attempts
   where user_id = auth.uid() and attempted_at > now() - interval '1 hour';
  if v_n >= 10 then
    raise exception 'Too many failed invite attempts. Please wait an hour and try again.';
  end if;
end;
$function$;

create or replace function public.pact_invite_fail(p_kind text)
 returns void language plpgsql set search_path to 'public', 'pg_temp'
as $function$
begin
  insert into public.invite_attempts (user_id, kind) values (auth.uid(), p_kind);
  delete from public.invite_attempts where user_id = auth.uid() and attempted_at < now() - interval '1 day';
end;
$function$;

-- Supabase's default privileges grant EXECUTE to anon/authenticated on new functions, so revoke by name.
revoke execute on function public.pact_invite_guard()          from public, anon, authenticated;
revoke execute on function public.pact_invite_fail(text)       from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
create or replace function public.join_campaign(p_code text)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_campaign campaigns%rowtype;
  v_char_id  uuid;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  perform public.pact_invite_guard();

  select * into v_campaign from campaigns where invite_code = upper(p_code);
  if not found then
    perform public.pact_invite_fail('join_campaign');
    return null;   -- NOT an exception: a raise would roll back the failure record. Client reads null as "no such code".
  end if;

  if is_campaign_member(v_campaign.id) then
    raise exception 'You have already joined this campaign';
  end if;

  begin
    insert into characters (owner_id, campaign_id, name)
    values (auth.uid(), v_campaign.id, 'New Character')
    returning id into v_char_id;
  exception when unique_violation then
    raise exception 'You have already joined this campaign';
  end;

  return v_campaign.id;
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------
create or replace function public.bind_character_to_campaign(p_character_id uuid, p_code text)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_campaign campaigns%rowtype;
  v_char     characters%rowtype;
  v_start_txt text;
  v_start     integer;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_char from characters where id = p_character_id and owner_id = auth.uid();
  if not found then
    raise exception 'Character not found';
  end if;

  perform public.pact_invite_guard();

  select * into v_campaign from campaigns where invite_code = upper(p_code);
  if not found then
    perform public.pact_invite_fail('bind_character_to_campaign');
    return null;   -- see join_campaign
  end if;

  if v_char.campaign_id = v_campaign.id then
    return v_campaign.id;
  end if;
  if v_char.campaign_id is not null then
    raise exception 'This character is already bound to a different campaign';
  end if;

  if is_campaign_member(v_campaign.id) then
    raise exception 'You have already joined this campaign with another character';
  end if;

  begin
    update characters set campaign_id = v_campaign.id where id = p_character_id;
  exception when unique_violation then
    raise exception 'You have already joined this campaign with another character';
  end;

  -- absent / empty / malformed all grant 0; only a saved, plainly-numeric, in-range figure pays out.
  -- The length bound keeps ::integer from overflowing and aborting the join on a junk rules blob.
  v_start_txt := nullif(trim(coalesce(v_campaign.rules -> 'startingTier' ->> 'ap', '')), '');
  if v_start_txt is not null and v_start_txt ~ '^[0-9]{1,7}$' then
    v_start := v_start_txt::integer;
  else
    v_start := 0;
  end if;

  if v_start > 0
     and not exists (select 1 from ap_awards
                      where character_id = p_character_id and campaign_id = v_campaign.id) then
    update characters set ap = ap + v_start where id = p_character_id;
    insert into ap_awards (character_id, dm_id, campaign_id, amount, note)
      values (p_character_id, v_campaign.dm_id, v_campaign.id, v_start,
              'Starting AP (joined by campaign code)');
  end if;

  return v_campaign.id;
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------
create or replace function public.peek_player_invite(p_token text)
 returns table(campaign_name text, valid boolean)
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_invite campaign_invites%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  perform public.pact_invite_guard();

  select * into v_invite from campaign_invites
    where token = p_token and type = 'player';

  if not found then
    perform public.pact_invite_fail('peek_player_invite');
    return query select null::text, false;
    return;
  end if;

  return query
    select c.name,
      (v_invite.redeemed_by is null and v_invite.revoked_at is null
       and (v_invite.expires_at is null or v_invite.expires_at > now()))
    from campaigns c where c.id = v_invite.campaign_id;
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------
create or replace function public.redeem_player_invite(p_token text, p_name text DEFAULT NULL::text)
 returns table(character_id uuid, starting_ap integer, starting_budget integer, campaign_id uuid, is_new boolean)
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_invite  campaign_invites%rowtype;
  v_char_id uuid;
  v_name    text;
  v_grant   integer;
  v_con     text;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  perform public.pact_invite_guard();

  update campaign_invites
    set redeemed_by = auth.uid(), redeemed_at = now()
    where token = p_token and type = 'player' and redeemed_by is null and revoked_at is null
      and (expires_at is null or expires_at > now())
    returning * into v_invite;

  if found then
    if is_campaign_member(v_invite.campaign_id) then
      raise exception 'You have already joined this campaign';
    end if;

    v_grant := coalesce(v_invite.starting_ap, 0) + coalesce(v_invite.starting_budget, 0);

    v_name := nullif(trim(coalesce(p_name, '')), '');
    if v_name is null then v_name := 'New Character'; end if;
    if length(v_name) > 100 then v_name := left(v_name, 100); end if;

    begin
      insert into characters (owner_id, campaign_id, name, kind, ap)
        values (auth.uid(), v_invite.campaign_id, v_name, 'chargen', v_grant)
        returning id into v_char_id;
    exception when unique_violation then
      -- feat/unique-character-names: the same insert can now also hit uq_characters_owner_active_name.
      get stacked diagnostics v_con = constraint_name;
      if v_con = 'uq_characters_owner_active_name' then
        raise exception 'PACT: you already have a character named "%" — choose a different name', v_name;
      end if;
      raise exception 'You have already joined this campaign';
    end;

    if v_grant <> 0 then
      insert into ap_awards (character_id, dm_id, campaign_id, amount, note)
        values (v_char_id, v_invite.created_by, v_invite.campaign_id, v_grant,
                coalesce(nullif(trim(v_invite.note), ''), 'Starting AP (campaign invite)'));
    end if;

    return query select v_char_id, v_grant, 0, v_invite.campaign_id, true;
    return;
  end if;

  -- Not claimed by the UPDATE above. Idempotent re-return for the original redeemer; the identical
  -- generic outcome for everything else (Security Invariant 8).
  select * into v_invite from campaign_invites where token = p_token and type = 'player' and redeemed_by = auth.uid();
  if not found then
    perform public.pact_invite_fail('redeem_player_invite');
    return;   -- zero rows, NOT an exception (see header); js/campaign.js raises "Invite is invalid or already redeemed"
  end if;

  select id into v_char_id from characters
    where owner_id = auth.uid() and campaign_id = v_invite.campaign_id and not is_npc
    limit 1;
  if v_char_id is null then
    raise exception 'Invite already redeemed but character not found';
  end if;

  v_grant := coalesce(v_invite.starting_ap, 0) + coalesce(v_invite.starting_budget, 0);
  return query select v_char_id, v_grant, 0, v_invite.campaign_id, false;
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------
create or replace function public.redeem_dm_invite(p_token text)
 returns table(campaign_id uuid, already_member boolean)
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_hash   text;
  v_invite campaign_invites%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  perform public.pact_invite_guard();

  v_hash := encode(extensions.digest(p_token, 'sha256'), 'hex');

  select * into v_invite from campaign_invites where token_hash = v_hash and type = 'dm' for update;

  if not found then
    perform public.pact_invite_fail('redeem_dm_invite');
    return;   -- zero rows (see header)
  end if;

  if (v_invite.mode = 'single_use' and v_invite.redeemed_by = auth.uid())
     or (v_invite.mode = 'reusable' and exists (
           select 1 from campaign_invite_redemptions r
           where r.invite_id = v_invite.id and r.redeemed_by = auth.uid()))
     or is_campaign_dm(v_invite.campaign_id)
  then
    return query select v_invite.campaign_id, true;
    return;
  end if;

  if v_invite.revoked_at is not null
     or (v_invite.expires_at is not null and v_invite.expires_at <= now())
     or (v_invite.mode = 'single_use' and v_invite.redeemed_by is not null)
     or (v_invite.mode = 'reusable' and v_invite.redeemed_count >= v_invite.max_redemptions)
  then
    perform public.pact_invite_fail('redeem_dm_invite');
    return;   -- zero rows (see header)
  end if;

  if v_invite.mode = 'single_use' then
    update campaign_invites set redeemed_by = auth.uid(), redeemed_at = now() where id = v_invite.id;
  else
    update campaign_invites set redeemed_count = redeemed_count + 1 where id = v_invite.id;
    insert into campaign_invite_redemptions (invite_id, redeemed_by) values (v_invite.id, auth.uid())
      on conflict do nothing;
  end if;

  insert into campaign_dms (campaign_id, dm_id, added_by)
    values (v_invite.campaign_id, auth.uid(), auth.uid())
    on conflict do nothing;

  return query select v_invite.campaign_id, false;
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------
create or replace function public.redeem_character_claim(p_token text)
 returns table(character_id uuid, campaign_id uuid, is_new boolean)
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_invite campaign_invites%rowtype;
  v_source characters%rowtype;
  v_new_id uuid;
  v_stats  jsonb;
  v_con    text;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  perform public.pact_invite_guard();

  -- FOR UPDATE serializes concurrent redemption attempts against this exact invite row.
  select * into v_invite from campaign_invites where token = p_token and type = 'character_claim' for update;

  if not found then
    perform public.pact_invite_fail('redeem_character_claim');
    return;   -- zero rows (see header)
  end if;

  -- Idempotency FIRST (Security Invariant 10): a repeat call from the original redeemer returns the
  -- same copy instead of erroring or creating a second one. The one-character-per-player-per-campaign
  -- unique index means that copy is unambiguously identifiable by (owner, campaign), same lookup
  -- redeem_player_invite() already uses for its own idempotent branch.
  if v_invite.redeemed_by = auth.uid() then
    select id into v_new_id from characters
      where owner_id = auth.uid() and campaign_id = v_invite.campaign_id and not is_npc limit 1;
    if v_new_id is null then
      raise exception 'Claim link already redeemed but the resulting character was not found';
    end if;
    return query select v_new_id, v_invite.campaign_id, false;
    return;
  end if;

  -- Generic validity check (Security Invariant 8): nonexistent (handled above), expired, revoked, or
  -- already redeemed by someone else all produce the same outcome.
  if v_invite.revoked_at is not null
     or (v_invite.expires_at is not null and v_invite.expires_at <= now())
     or v_invite.redeemed_by is not null
  then
    perform public.pact_invite_fail('redeem_character_claim');
    return;   -- zero rows (see header)
  end if;

  if is_campaign_member(v_invite.campaign_id) then
    raise exception 'You already have a character in this campaign';
  end if;

  select * into v_source from characters where id = v_invite.source_character_id;
  if not found then
    raise exception 'The source character no longer exists';
  end if;

  -- The copy gets its own fresh id -- the source's stats envelope carries its OWN id inline (D-GH40's
  -- unified save format), so that has to be rewritten to the new row's id or the copy would boot
  -- pointing at the wrong character (same hazard _cgDeriveCopyId()'s DM-copy path in CharGen guards
  -- against client-side; here it's server-side and unconditional, so there is nothing to assert).
  v_new_id := gen_random_uuid();
  v_stats  := coalesce(v_source.stats, '{}'::jsonb) || jsonb_build_object('id', v_new_id);

  begin
    insert into characters (id, owner_id, campaign_id, name, kind, stats, ap)
      values (v_new_id, auth.uid(), v_invite.campaign_id, v_source.name, v_source.kind, v_stats, v_source.ap);
  exception when unique_violation then
    -- feat/unique-character-names: the copied name can now also hit uq_characters_owner_active_name.
    get stacked diagnostics v_con = constraint_name;
    if v_con = 'uq_characters_owner_active_name' then
      raise exception 'PACT: you already have a character named "%" — rename or archive it, then use this link again', v_source.name;
    end if;
    raise exception 'You already have a character in this campaign';
  end;

  -- AP carries over (design decision: the player inherits the character as built, awards included) --
  -- recorded as its own ap_awards row for provenance, same "why does this already have AP" trail any
  -- other grant leaves, not silently folded into the insert alone.
  if v_source.ap <> 0 then
    insert into ap_awards (character_id, dm_id, campaign_id, amount, note)
      values (v_new_id, v_invite.created_by, v_invite.campaign_id, v_source.ap, 'Carried over from claimed character');
  end if;

  update campaign_invites set redeemed_by = auth.uid(), redeemed_at = now() where id = v_invite.id;

  return query select v_new_id, v_invite.campaign_id, true;
end;
$function$;
