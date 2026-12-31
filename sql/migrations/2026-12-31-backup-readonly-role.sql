-- OPTIONAL (drafted 2026-12-31): a read-only database login for the nightly backup, instead of using the `postgres` password.
-- STATUS: DRAFT, not applied. Rollback: 2026-12-31-backup-readonly-role-rollback.sql. See docs/BACKUP-AND-RESTORE.md.
-- The role can read (never write) schema public and four columns of auth.users. NO PASSWORD IS SET HERE: after running this, set it
-- yourself in the SQL editor (`alter role pact_backup_ro password '<something long>'`) and build the connection string from it.
-- WHY BYPASSRLS: every table in public has row-level security and no policy for this role would let it see rows, so the role needs
-- BYPASSRLS to dump them. On Supabase the `postgres` role holds BYPASSRLS and CREATEROLE (checked read-only on 2026-12-31:
-- rolcreaterole = true, rolbypassrls = true), which in Postgres 16+ is what is needed to hand that attribute on. If the statement
-- below is refused on the real project, do not widen anything: use the postgres connection string instead. [VERIFY on the real project.]
-- The role is not exposed through the API (it is not `anon`/`authenticated`, and PostgREST only switches to those roles).

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'pact_backup_ro') then
    create role pact_backup_ro login bypassrls nosuperuser nocreatedb nocreaterole noinherit;
  end if;
end $$;

grant usage on schema public to pact_backup_ro;
grant select on all tables in schema public to pact_backup_ro;
grant select on all sequences in schema public to pact_backup_ro;
alter default privileges in schema public grant select on tables to pact_backup_ro;   -- future tables are covered too

grant usage on schema auth to pact_backup_ro;
grant select (id, email, created_at, raw_user_meta_data) on auth.users to pact_backup_ro;   -- only what the backup script copies

alter role pact_backup_ro set statement_timeout = '120s';
alter role pact_backup_ro set default_transaction_read_only = on;   -- belt and braces: a mistaken write is refused
