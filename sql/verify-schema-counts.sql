-- verify-schema-counts.sql — READ-ONLY. Run in the Supabase SQL editor (production) AND in a database built from
-- sql/schema.sql + sql/rls-policies.sql (see docs/SCHEMA-VERIFICATION.md), then compare the two outputs.
-- It only reads the system catalogues. It does not read any table in `public`, so it exposes no player data.
-- Added 2026-12-31 to replace the old "verified identical, 8 tables, 25 functions" claim.

-- 1. Headline counts.
select
  (select count(*) from pg_tables  where schemaname = 'public')                                   as tables,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public')                                                                    as functions,
  (select count(*) from pg_policies where schemaname = 'public')                                   as policies,
  (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and not t.tgisinternal)                                             as triggers;

-- 2. One fingerprint for all policies (name, command, roles, USING, WITH CHECK). Equal fingerprints = identical policies.
select md5(string_agg(tablename || '.' || policyname || '|' || cmd || '|' || roles::text || '|'
                      || coalesce(qual, '') || '|' || coalesce(with_check, ''),
                      E'\n' order by tablename, policyname)) as policy_fingerprint
  from pg_policies where schemaname = 'public';

-- 3. Per-function fingerprint. A different value means the text differs (comments and line endings count);
--    diff the two definitions with pg_get_functiondef(oid) before deciding whether the logic differs.
select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as function,
       md5(pg_get_functiondef(p.oid)) as fingerprint
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.prokind = 'f'
 order by 1;

-- 4. Column fingerprint per table (names, types, nullability, defaults).
select table_name,
       md5(string_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''),
                      ',' order by ordinal_position)) as column_fingerprint
  from information_schema.columns where table_schema = 'public'
 group by table_name order by 1;
