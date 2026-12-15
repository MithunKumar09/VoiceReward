-- M01: application schemas, dedicated function owner and restrictive defaults.
-- Runs as the migration administrator (postgres). No application objects are placed in public.

-- Dedicated function creator and owner: no login, no inheritance, no elevated attributes.
-- An existing role with any other shape stops the migration visibly instead of being altered.
do $$
declare
  v_role pg_catalog.pg_roles%rowtype;
begin
  select * into v_role from pg_catalog.pg_roles where rolname = 'vr_rpc_owner';
  if not found then
    create role vr_rpc_owner nologin noinherit;
  elsif v_role.rolcanlogin or v_role.rolinherit or v_role.rolsuper or v_role.rolcreatedb
     or v_role.rolcreaterole or v_role.rolreplication or v_role.rolbypassrls then
    raise exception 'vr_rpc_owner exists with unexpected attributes';
  end if;
  if exists (select 1 from pg_catalog.pg_auth_members m
             join pg_catalog.pg_roles r on r.oid = m.member
             where r.rolname = 'vr_rpc_owner') then
    raise exception 'vr_rpc_owner must not be a member of other roles';
  end if;
end
$$;

-- The administrator may assume the owner explicitly but never inherits its rights.
grant vr_rpc_owner to postgres with inherit false, set true;

create schema vr_private;
create schema vr_api;

revoke all on schema vr_private from public, anon, authenticated, service_role;
revoke all on schema vr_api from public, anon, authenticated, service_role;
grant usage on schema vr_private to service_role;
grant usage on schema vr_api to service_role;

-- Future objects created by the administrator in the application schemas receive no grants.
-- Schema-local revocation cannot negate a global default; M02 and the database tests check both.
alter default privileges for role postgres in schema vr_private
  revoke all on tables from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema vr_private
  revoke all on sequences from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema vr_private
  revoke all on functions from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema vr_api
  revoke all on tables from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema vr_api
  revoke all on sequences from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema vr_api
  revoke all on functions from public, anon, authenticated, service_role;

-- Functions created by the dedicated owner are never executable by default, in any schema.
set role vr_rpc_owner;
alter default privileges revoke execute on functions from public;
alter default privileges revoke execute on functions from anon, authenticated, service_role;
alter default privileges in schema vr_api revoke all on functions from public, anon, authenticated, service_role;
-- Hosted CLI connections can assume postgres from a less privileged session role.
-- Restore the migration administrator so the CLI can record this migration.
set role postgres;
