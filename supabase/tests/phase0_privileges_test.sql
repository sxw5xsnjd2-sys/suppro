-- Phase 0 objects stay service-only whatever the database's default
-- privileges are. The hosted project gives anon, authenticated and
-- service_role ALL on new public tables and EXECUTE on new functions, and
-- PostgreSQL gives PUBLIC EXECUTE on new functions; the migrations replace all
-- of that explicitly. Run with --production-defaults to reproduce the hosted
-- defaults (scripts/runDisposableDbTests.sh).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select plan(25);

-- Functions: owner and service_role only; never anon, authenticated or PUBLIC.
select is((select array_agg(distinct pg_get_userbyid(a.grantee) order by pg_get_userbyid(a.grantee))
           from pg_proc p, aclexplode(p.proacl) a where p.oid = f::regprocedure),
          array['postgres', 'service_role']::name[], format('%s is granted to its owner and service_role only', f))
from unnest(array['public.persist_scan_catalogue_product(text,text,text,jsonb)',
                  'public.claim_scan_ingredient_research(text)',
                  'public.scan_catalogue_link_key(text)']) f;
select ok(not has_function_privilege(r, f, 'execute'), format('%s cannot execute %s', r, f))
from unnest(array['anon', 'authenticated']) r,
     unnest(array['public.persist_scan_catalogue_product(text,text,text,jsonb)',
                  'public.claim_scan_ingredient_research(text)',
                  'public.scan_catalogue_link_key(text)']) f;
select ok(has_function_privilege('service_role', f, 'execute'), format('service_role can execute %s', f))
from unnest(array['public.persist_scan_catalogue_product(text,text,text,jsonb)',
                  'public.claim_scan_ingredient_research(text)',
                  'public.scan_catalogue_link_key(text)']) f;
select ok(not p.prosecdef and p.proconfig @> array['search_path=""'],
          format('%s is security invoker with an empty search_path', p.oid::regprocedure))
from pg_proc p where p.oid in ('public.persist_scan_catalogue_product(text,text,text,jsonb)'::regprocedure,
                               'public.claim_scan_ingredient_research(text)'::regprocedure,
                               'public.scan_catalogue_link_key(text)'::regprocedure);

-- The claims table: SELECT and INSERT for service_role, nothing for anyone else.
select is((select array_agg(a.privilege_type::text order by a.privilege_type::text)
           from pg_class c, aclexplode(c.relacl) a
           where c.oid = 'public.scan_ingredient_research_claims'::regclass and a.grantee = 'service_role'::regrole),
          array['INSERT', 'SELECT'], 'service_role can only read and add claims');
select ok(not exists (select 1 from pg_class c, aclexplode(c.relacl) a
                      where c.oid = 'public.scan_ingredient_research_claims'::regclass
                        and a.grantee not in ('postgres'::regrole, 'service_role'::regrole)),
  'nobody but the owner and service_role holds any privilege on the claims table');
select ok(not has_table_privilege(r, 'public.scan_ingredient_research_claims', 'select,insert,update,delete,truncate,references,trigger'),
          format('%s has no access to the claims table', r))
from unnest(array['anon', 'authenticated']) r;
select ok((select relrowsecurity from pg_class where oid = 'public.scan_ingredient_research_claims'::regclass),
  'row level security is enabled on the claims table');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'scan_ingredient_research_claims'),
  0, 'the claims table has no policies');

-- Calls, not just catalogue flags.
set local role anon;
select throws_ok($$select public.persist_scan_catalogue_product('2000000999998', 'go_upc', 'Probe', '{}'::jsonb)$$,
  '42501', null, 'anon cannot save a product');
reset role;
set local role authenticated;
select throws_ok($$select public.claim_scan_ingredient_research('2000000999998')$$,
  '42501', null, 'members cannot claim paid research');
reset role;
set local role service_role;
select ok(public.claim_scan_ingredient_research('2000000999998'), 'service_role can claim research for a new barcode');
select throws_ok($$delete from public.scan_ingredient_research_claims$$,
  '42501', null, 'service_role cannot delete claims');
reset role;

select * from finish();
rollback;
