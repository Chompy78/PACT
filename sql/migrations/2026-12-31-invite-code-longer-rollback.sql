-- ROLLBACK for 2026-12-31-invite-code-longer.sql.
-- The CHECK can only go back to "exactly 6" if no 7-12 character code exists. This file refuses (the ADD CONSTRAINT fails)
-- while one does; there is no safe way to shorten a code players already hold, so leave the wider CHECK in that case
-- and only restore the function.
create or replace function public.gen_invite_code()
 returns text
 language plpgsql
 set search_path to 'public'
as $function$
declare
  alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  code text;
  raw  bytea;
begin
  loop
    raw := extensions.gen_random_bytes(6);
    code := '';
    for i in 0..5 loop
      code := code || substr(alphabet, 1 + (get_byte(raw, i) % 36), 1);
    end loop;
    exit when not exists (select 1 from public.campaigns where invite_code = code);
  end loop;
  return code;
end;
$function$;
alter table public.campaigns drop constraint if exists campaigns_invite_code_check;
alter table public.campaigns add constraint campaigns_invite_code_check check (invite_code ~ '^[A-Z0-9]{6}$');
