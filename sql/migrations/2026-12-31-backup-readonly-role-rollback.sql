-- ROLLBACK for 2026-12-31-backup-readonly-role.sql
alter default privileges in schema public revoke select on tables from pact_backup_ro;
revoke all on all tables in schema public from pact_backup_ro;
revoke all on all sequences in schema public from pact_backup_ro;
revoke all on schema public from pact_backup_ro;
revoke all on auth.users from pact_backup_ro;
revoke all on schema auth from pact_backup_ro;
drop role if exists pact_backup_ro;
