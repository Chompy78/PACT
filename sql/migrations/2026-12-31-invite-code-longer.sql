-- OPTIONAL companion to 2026-12-31-invite-rate-limit.sql (drafted 2026-12-31): lengthen NEW campaign invite codes.
-- STATUS: DRAFT, not applied. Rollback: 2026-12-31-invite-code-longer-rollback.sql.
--
-- WHAT EXISTS TODAY (read from the live gen_invite_code() and the campaigns CHECK, 2026-12-31)
--   alphabet 'A-Z0-9' (36 characters), length 6, from a CSPRNG (gen_random_bytes), CHECK invite_code ~ '^[A-Z0-9]{6}$'.
--   6 characters of 36 = about 2.2 billion possible codes. With only a handful of campaigns that is hard to hit by
--   luck, but it is the one guessable secret in the app, and a hit joins the guesser to the campaign.
-- WHAT THIS DOES
--   * New codes are 10 characters from a 32-character alphabet that drops look-alikes (no 0 O 1 I): about 1.1e15 codes.
--   * The CHECK is widened to accept 6 to 12 characters, so EXISTING 6-character codes stay valid.
-- WHAT IT DOES NOT DO
--   It does not change existing codes. A DM replaces a short code with the "regenerate" button in DM Console
--   (regenerate_invite_code -> gen_invite_code). Ask each DM to do that once after applying; an old code stops working
--   the moment it is regenerated, so tell players the new one.
-- CLIENT: the CharGen join box has maxlength="6"; this branch raises it to 12 (tools/PACT-CharGen-Webtool.html). Ship
--   that BEFORE applying, or players cannot type a new code in full.

alter table public.campaigns drop constraint if exists campaigns_invite_code_check;
alter table public.campaigns add constraint campaigns_invite_code_check check (invite_code ~ '^[A-Z0-9]{6,12}$');

create or replace function public.gen_invite_code()
 returns text
 language plpgsql
 set search_path to 'public'
as $function$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- 32 characters, so byte % 32 has no bias
  code text;
  raw  bytea;
begin
  loop
    raw := extensions.gen_random_bytes(10);
    code := '';
    for i in 0..9 loop
      code := code || substr(alphabet, 1 + (get_byte(raw, i) % 32), 1);
    end loop;
    exit when not exists (select 1 from public.campaigns where invite_code = code);
  end loop;
  return code;
end;
$function$;
