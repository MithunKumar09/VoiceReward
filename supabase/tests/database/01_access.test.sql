-- DB01-DB08, DB14, AMT-12: schemas, ownership, invoker functions, RLS and effective grants.
begin;
create extension if not exists pgtap with schema extensions;
select plan(55);

-- Schemas: browser roles have no usage or creation. The service role has usage only.
select is(has_schema_privilege(r, s, p), false, format('%s lacks %s on %s', r, p, s))
  from unnest(array['anon', 'authenticated']) r,
       unnest(array['vr_private', 'vr_api']) s,
       unnest(array['USAGE', 'CREATE']) p;
select is(has_schema_privilege('service_role', 'vr_private', 'USAGE'), true, 'service_role uses vr_private');
select is(has_schema_privilege('service_role', 'vr_api', 'USAGE'), true, 'service_role uses vr_api');
select is(has_schema_privilege('service_role', 'vr_api', 'CREATE'), false, 'service_role cannot create in vr_api');
select is(has_schema_privilege('vr_rpc_owner', 'vr_api', 'CREATE'), false, 'temporary creation right was removed');
select is((select nspacl::text from pg_namespace where nspname = 'vr_private'),
          '{postgres=UC/postgres,service_role=U/postgres}', 'vr_private ACL is exact, PUBLIC has nothing');
select is((select nspacl::text from pg_namespace where nspname = 'vr_api'),
          '{postgres=UC/postgres,service_role=U/postgres}', 'vr_api ACL is exact, PUBLIC has nothing');

-- Tables: browser roles have no table or column privileges.
select is(has_any_column_privilege(r, t, p), false, format('%s has no %s on %s', r, p, t))
  from unnest(array['anon', 'authenticated']) r,
       unnest(array['vr_private.challenges', 'vr_private.submissions']) t,
       unnest(array['SELECT', 'INSERT', 'UPDATE']) p;
select is(has_table_privilege('service_role', 'vr_private.challenges', 'SELECT'), true, 'service_role reads challenges');
select is(has_any_column_privilege('service_role', 'vr_private.challenges', 'INSERT, UPDATE'), false,
          'service_role cannot change the catalogue');
select is(has_table_privilege('service_role', 'vr_private.submissions', 'DELETE, TRUNCATE'), false,
          'service_role cannot delete or truncate submissions');
select is(has_table_privilege('service_role', 'vr_private.submissions', 'UPDATE'), false,
          'service_role has no table-wide update');
select is(array(select a.attname::text from pg_attribute a
                 where a.attrelid = 'vr_private.submissions'::regclass and a.attnum > 0 and not a.attisdropped
                   and has_column_privilege('service_role', a.attrelid, a.attnum, 'UPDATE') order by 1),
          array['audio_data', 'audio_deleted_at'], 'service_role updates only the two audio columns');

-- RLS without browser policies.
select is((select count(*)::integer from pg_class
            where relnamespace = 'vr_private'::regnamespace and relkind = 'r' and relrowsecurity), 2,
          'RLS enabled on both tables');
select is((select count(*)::integer from pg_policies where schemaname in ('vr_private', 'vr_api')), 0, 'no policies');

-- Functions: exactly three RPCs, owned by vr_rpc_owner, invoker, fixed search path.
select is(array(select p.oid::regprocedure::text from pg_proc p
                 where p.pronamespace = 'vr_api'::regnamespace order by 1),
          array['vr_api.accept_submission(uuid,uuid,date,smallint,text,text,integer,text)',
                'vr_api.delete_submission_audio(uuid,uuid)',
                'vr_api.get_dashboard(uuid,date,uuid)'], 'exactly the approved RPC signatures');
select is((select count(*)::integer from pg_proc p where p.pronamespace = 'vr_api'::regnamespace
            and pg_get_userbyid(p.proowner) = 'vr_rpc_owner' and not p.prosecdef and p.provolatile = 'v'
            and 'search_path=pg_catalog, pg_temp' = any (p.proconfig)), 3,
          'owner, invoker mode, volatility and search path');
select is(has_function_privilege(r, f, 'EXECUTE'), false, format('%s cannot execute %s', r, f))
  from unnest(array['anon', 'authenticated']) r,
       unnest(array['vr_api.get_dashboard(uuid,date,uuid)',
                    'vr_api.accept_submission(uuid,uuid,date,smallint,text,text,integer,text)',
                    'vr_api.delete_submission_audio(uuid,uuid)']) f;
select is((select count(*)::integer from pg_proc p where p.pronamespace = 'vr_api'::regnamespace
            and has_function_privilege('service_role', p.oid, 'EXECUTE')), 3, 'service_role executes the three RPCs');
select is((select count(*)::integer from pg_proc p, aclexplode(p.proacl) a
            where p.pronamespace = 'vr_api'::regnamespace and a.grantee = 0), 0, 'PUBLIC has no RPC execution');
select is(has_function_privilege('service_role', 'vr_private.guard_submission_write()', 'EXECUTE'), false,
          'trigger function is not callable by the service role');

-- The function owner is inert: no login, inheritance, elevated attributes or memberships.
select is((select row(rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls)::text
             from pg_roles where rolname = 'vr_rpc_owner'), '(f,f,f,f,f,f,f)', 'vr_rpc_owner attributes');
select is((select count(*)::integer from pg_auth_members where member = 'vr_rpc_owner'::regrole), 0,
          'vr_rpc_owner belongs to no role');
select is(pg_has_role('postgres', 'vr_rpc_owner', 'SET'), true, 'administrator can assume vr_rpc_owner');
select is(pg_has_role('postgres', 'vr_rpc_owner', 'USAGE'), false, 'administrator does not inherit vr_rpc_owner');
select is(pg_has_role(r, 'vr_rpc_owner', 'MEMBER'), false, format('%s cannot assume vr_rpc_owner', r))
  from unnest(array['anon', 'authenticated', 'service_role']) r;

-- Restrictive defaults: a disposable future function created by the owner is not executable.
set local role vr_rpc_owner;
create function pg_temp.vr_probe_default() returns integer language sql as 'select 1';
reset role;
select is((select count(*)::integer from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.oid = 'pg_temp.vr_probe_default()'::regprocedure and a.grantee <> p.proowner), 0,
          'future owner function has no default execute grant');

-- Restrictive defaults: a disposable future table created by the administrator has no grants.
create table vr_private.vr_probe_future (id integer);
select is(has_any_column_privilege(r, 'vr_private.vr_probe_future', 'SELECT, INSERT, UPDATE'), false,
          format('future table grants nothing to %s', r))
  from unnest(array['anon', 'authenticated', 'service_role']) r;

select * from finish();
rollback;
