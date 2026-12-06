-- =====================================================================
-- Backup and change log: everything.
--
-- 1. THE CHANGE LOG NOW COVERS EVERY TABLE.
--    Until now it recorded attendance, adjustments, employee records,
--    company holidays and app settings. Everything else a super admin
--    edits on the Settings page went unrecorded: sites, sectors,
--    departments, employee statuses, attendance types, levels, bus
--    routes, qualification degrees, governorates, financial grants,
--    company details, locked periods, roles, page access and order,
--    the Bank forms lists and the S.I. codes. Every one now has the same
--    trigger as the rest. Only three kinds of table are left out:
--      audit_log      the log itself
--      keep_alive     the daily cron ping, which would add a line a day
--      *_backup_YYYYMMDD / *_removed_YYYYMMDD
--                     frozen snapshots nobody edits
--
-- 2. NEW TABLES ARE COVERED THE MOMENT THEY ARE MADE, and changes to the
--    database structure itself (a table, column, function or policy
--    created, altered or dropped) are logged as "Database structure".
--    Done with event triggers; if this project does not allow them the
--    rest of the migration still applies and says so.
--
-- 3. ACCOUNTS. Sign-ins and password changes were logged; an account
--    being created or deleted was not. Now it is.
--
-- 4. THE FULL DATABASE BACKUP (Settings > Change log):
--    * pages through each table in primary-key order instead of
--      physical order, so an edit made while the backup runs cannot
--      make a row appear twice (which would stop the restore) or not at
--      all;
--    * carries the change log's event triggers, so a restored database
--      keeps recording everything;
--    * carries the storage bucket settings;
--    * writes "Full database backup" into the change log, with who took it.
-- =====================================================================


-- ---------------------------------------------------------------------
-- Which tables the change log watches.
-- ---------------------------------------------------------------------
create or replace function public.audit_table_wanted(p_table text)
returns boolean
language sql
immutable
set search_path = ''
as $fn$
  select p_table not in ('audit_log', 'keep_alive')
     and p_table !~ '_(backup|removed)_[0-9]{8}$';
$fn$;

revoke all on function public.audit_table_wanted(text) from public, anon, authenticated;


-- Puts the change-log trigger on one table, unless it is already there.
create or replace function public.audit_attach(p_table regclass)
returns void
language plpgsql
security definer
set search_path = public, pg_catalog
as $fn$
declare
  v_name text;
begin
  select c.relname into v_name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.oid = p_table and n.nspname = 'public' and c.relkind in ('r', 'p');
  if v_name is null or not public.audit_table_wanted(v_name) then
    return;
  end if;
  if exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
              where t.tgrelid = p_table and p.proname = 'write_audit_log' and not t.tgisinternal) then
    return;
  end if;
  execute format(
    'create trigger %I after insert or update or delete on %s for each row execute function public.write_audit_log()',
    left(v_name, 57) || '_audit', p_table);
end
$fn$;

revoke all on function public.audit_attach(regclass) from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- The trigger function: same as before, with a readable "Record" for
-- every table instead of "Setting <key>" for anything it did not know.
-- ---------------------------------------------------------------------
create or replace function public.write_audit_log()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_old       jsonb := '{}'::jsonb;
  v_new       jsonb := '{}'::jsonb;
  v_row       jsonb;
  v_changes   jsonb := '[]'::jsonb;
  v_key       text;
  v_emp_id    uuid;
  v_subject   text;
  v_actor     employees%rowtype;
  v_code      integer;
  v_name      text;
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new); end if;
  v_row := case when tg_op = 'DELETE' then v_old else v_new end;

  for v_key in
    select k from jsonb_object_keys(v_old || v_new) as k
     where k not in ('id', 'created_at', 'created_by', 'updated_at', 'updated_by')
     order by k
  loop
    if (v_old -> v_key) is distinct from (v_new -> v_key) then
      v_changes := v_changes || jsonb_build_object(
        'field', audit_field_label(v_key),
        'from',  case when tg_op = 'INSERT' then null
                      else audit_value_label(v_key, v_old -> v_key) end,
        'to',    case when tg_op = 'DELETE' then null
                      else audit_value_label(v_key, v_new -> v_key) end);
    end if;
  end loop;

  if tg_op = 'UPDATE' and v_changes = '[]'::jsonb then
    return null;
  end if;

  v_emp_id := null;
  case tg_table_name
    when 'attendance_records' then
      v_emp_id  := (v_row ->> 'employee_id')::uuid;
      v_subject := 'Attendance ' || coalesce(v_row ->> 'work_date', '');
    when 'adjustments' then
      v_emp_id  := (v_row ->> 'employee_id')::uuid;
      v_subject := 'Adjustment ' || coalesce(v_row ->> 'adj_date', '');
    when 'employees' then
      v_emp_id  := (v_row ->> 'id')::uuid;
      v_subject := 'Employee record';
    when 'company_holidays' then
      v_subject := 'Company holiday ' || coalesce(v_row ->> 'holiday_date', '');
    when 'app_settings' then
      v_subject := 'Setting ' || coalesce(v_row ->> 'key', '');
    when 'locked_periods' then
      v_subject := 'Locked period ' || coalesce(v_row ->> 'from_date', '') || ' to ' || coalesce(v_row ->> 'to_date', '');
    when 'page_access' then
      v_subject := 'Page access: ' || coalesce(v_row ->> 'page', '') || ' / ' || coalesce(v_row ->> 'role', '');
    when 'page_order' then
      v_subject := 'Page: ' || coalesce(v_row ->> 'name', v_row ->> 'page', '');
    when 'bank_forms_data' then
      v_subject := 'Bank forms list: ' || coalesce(v_row ->> 'kind', '');
    when 'company_details' then
      v_subject := 'Company details';
    when 'si_codes' then
      v_subject := 'S.I. code ' || coalesce(v_row ->> 'code', '');
    else
      -- Lookup tables: "Department Finance", "Role Finance", ...
      v_subject := initcap(replace(regexp_replace(tg_table_name, 's$', ''), '_', ' '))
        || coalesce(': ' || coalesce(v_row ->> 'name_en', v_row ->> 'name', v_row ->> 'name_ar',
                                     v_row ->> 'code', v_row ->> 'key', v_row ->> 'id'), '');
  end case;

  if v_emp_id is not null then
    select code, name into v_code, v_name from employees where id = v_emp_id;
  end if;

  select * into v_actor from employees where auth_user_id = auth.uid() limit 1;

  insert into audit_log (
    actor_id, actor_name, actor_role, table_name, op, row_id,
    employee_id, employee_code, employee_name, subject, changes)
  values (
    auth.uid(),
    coalesce(v_actor.name, case when auth.uid() is null
                                then 'Database (direct SQL)' else 'Unknown account' end),
    coalesce(v_actor.role::text, case when auth.uid() is null then 'system' else 'unknown' end),
    tg_table_name,
    lower(tg_op),
    coalesce(v_row ->> 'id', v_row ->> 'key', v_row ->> 'code', v_row ->> 'kind',
             (v_row ->> 'page') || coalesce('/' || (v_row ->> 'role'), '')),
    v_emp_id, v_code, v_name, v_subject, v_changes);

  return null;

exception when others then
  raise warning 'audit_log write failed for % on %: %', tg_op, tg_table_name, sqlerrm;
  return null;
end $function$;

comment on function public.write_audit_log() is
  'Writes one audit_log row per insert, update or delete, with field names and values as they read on screen at the time.';


-- ---------------------------------------------------------------------
-- Labels for the columns of the newly watched tables, and names for the
-- sector a department belongs to. Added to the existing lists in place
-- so nothing already there changes.
-- ---------------------------------------------------------------------
do $do$
declare
  def text;
  anchor text := $a$('note',                     'Note')$a$;
begin
  def := pg_get_functiondef('public.audit_field_label(text)'::regprocedure);
  if position(anchor in def) = 0 then
    raise exception 'audit_field_label: anchor not found';
  end if;
  if position($x$'mandatory_sections'$x$ in def) = 0 then
    execute replace(def, anchor, anchor || $add$,
      -- Settings lists
      ('name_en',                  'Name (English)'),
      ('name_ar',                  'Name (Arabic)'),
      ('sort_order',               'Order'),
      ('available',                'Available'),
      ('sector_id',                'Sector'),
      ('in_payroll',               'In payroll'),
      ('allows_records',           'Allows records'),
      ('counts_as_active',         'Counts as active'),
      ('mandatory_sections',       'Mandatory sections'),
      ('meal_multiplier',          'Meal multiplier'),
      ('extra_hours',              'Extra hours'),
      ('added_hours',              'Added hours'),
      ('overtime_hours',           'Overtime hours'),
      ('effect',                   'Balance effect'),
      ('is_working_day',           'Working day'),
      ('rank',                     'Rank'),
      ('level_id',                 'Level'),
      ('amount',                   'Amount'),
      ('attachments',              'Attachments'),
      ('from_date',                'From'),
      ('to_date',                  'To'),
      ('locked_by',                'Locked by'),
      ('locked_at',                'Locked at'),
      ('unlocked_by',              'Unlocked by'),
      ('unlocked_at',              'Unlocked at'),
      ('page',                     'Page'),
      ('allowed',                  'Allowed'),
      ('position',                 'Position'),
      ('scope',                    'Employees visible'),
      ('built_in',                 'Built in'),
      ('kind',                     'List'),
      ('rows',                     'Rows'),
      ('version',                  'Version'),
      ('holiday_date',             'Holiday date'),
      ('si_office',                'S.I. office'),
      ('establishment_no',         'Establishment No.'),
      ('address_ar',               'Address (Arabic)'),
      ('si_sector',                'S.I. sector'),
      ('si_subscription_code',     'S.I. subscription code'),
      ('si_period_type',           'S.I. period type')$add$);
  end if;

  def := pg_get_functiondef('public.audit_value_label(text,jsonb)'::regprocedure);
  anchor := $a$      when 'level_id' then$a$;
  if position(anchor in def) = 0 then
    raise exception 'audit_value_label: anchor not found';
  end if;
  if position($x$when 'sector_id'$x$ in def) = 0 then
    execute replace(def, anchor, $add$      when 'sector_id' then
        select name into v_text from sectors where id = v_id;
$add$ || anchor);
  end if;
end
$do$;


-- ---------------------------------------------------------------------
-- The trigger on every table that does not have it yet.
-- ---------------------------------------------------------------------
do $do$
declare
  r record;
begin
  for r in
    select c.oid
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
     order by c.relname
  loop
    perform public.audit_attach(r.oid);
  end loop;
end
$do$;


-- ---------------------------------------------------------------------
-- Accounts created and deleted.
-- ---------------------------------------------------------------------
create or replace function public.audit_auth_account()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_user  auth.users%rowtype;
  v_emp   employees%rowtype;
  v_actor employees%rowtype;
begin
  if tg_op = 'DELETE' then v_user := old; else v_user := new; end if;
  select * into v_emp   from employees where auth_user_id = v_user.id limit 1;
  select * into v_actor from employees where auth_user_id = auth.uid() limit 1;

  insert into audit_log (
    actor_id, actor_name, actor_role, table_name, op, row_id,
    employee_id, employee_code, employee_name, subject, changes)
  values (
    auth.uid(),
    coalesce(v_actor.name, case when auth.uid() is null then 'Super admin tools' else 'Unknown account' end),
    coalesce(v_actor.role::text, case when auth.uid() is null then 'system' else 'unknown' end),
    'accounts', 'event', v_user.id::text,
    v_emp.id, v_emp.code, v_emp.name, 'Account',
    jsonb_build_array(jsonb_build_object('field', 'Account', 'from', null,
      'to', case when tg_op = 'DELETE' then 'Deleted: ' else 'Created: ' end || coalesce(v_user.email, v_user.id::text))));
  return null;
exception when others then
  raise warning 'audit_log write failed for auth.users %: %', v_user.id, sqlerrm;
  return null;
end $function$;

revoke all on function public.audit_auth_account() from public, anon, authenticated;

drop trigger if exists auth_users_account_audit on auth.users;
create trigger auth_users_account_audit
  after insert or delete on auth.users
  for each row execute function public.audit_auth_account();


-- ---------------------------------------------------------------------
-- The database structure, and new tables, as they happen.
-- ---------------------------------------------------------------------
create or replace function public.audit_ddl()
returns event_trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare
  r       record;
  v_actor employees%rowtype;
  v_ops   jsonb := '[]'::jsonb;
  v_first text;
begin
  begin
    select * into v_actor from employees where auth_user_id = auth.uid() limit 1;
  exception when others then null;
  end;

  if tg_event = 'ddl_command_end' then
    for r in
      select * from pg_event_trigger_ddl_commands()
       where schema_name = 'public' and not in_extension
    loop
      if r.command_tag = 'CREATE TABLE' then
        perform public.audit_attach(r.objid::regclass);
      end if;
      -- The change log's own trigger being put on a table is not news.
      if not (r.command_tag = 'CREATE TRIGGER' and r.object_identity like '%\_audit on public.%') then
        v_ops := v_ops || jsonb_build_object('field', initcap(lower(r.command_tag)), 'from', null, 'to', r.object_identity);
        v_first := coalesce(v_first, r.object_identity);
      end if;
    end loop;
  else
    for r in
      select * from pg_event_trigger_dropped_objects()
       where schema_name = 'public' and original
    loop
      v_ops := v_ops || jsonb_build_object('field', 'Drop ' || r.object_type, 'from', r.object_identity, 'to', null);
      v_first := coalesce(v_first, r.object_identity);
    end loop;
  end if;

  if jsonb_array_length(v_ops) > 0 then
    insert into audit_log (
      actor_id, actor_name, actor_role, table_name, op, row_id, subject, changes)
    values (
      auth.uid(),
      coalesce(v_actor.name, case when auth.uid() is null then 'Database (direct SQL)' else 'Unknown account' end),
      coalesce(v_actor.role::text, case when auth.uid() is null then 'system' else 'unknown' end),
      'database', 'event', left(v_first, 200), 'Database structure', v_ops);
  end if;
exception when others then
  -- Logging must never stop a change to the database itself.
  raise warning 'audit_ddl failed: %', sqlerrm;
end $function$;

revoke all on function public.audit_ddl() from public, anon, authenticated;

do $do$
begin
  drop event trigger if exists audit_ddl_end;
  drop event trigger if exists audit_ddl_drop;
  create event trigger audit_ddl_end on ddl_command_end execute function public.audit_ddl();
  create event trigger audit_ddl_drop on sql_drop execute function public.audit_ddl();
exception when insufficient_privilege or feature_not_supported then
  raise notice 'Event triggers are not allowed here (%); new tables need public.audit_attach() by hand.', sqlerrm;
end
$do$;


-- ---------------------------------------------------------------------
-- The full database backup.
-- ---------------------------------------------------------------------
create or replace function public.export_database_schema()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  pre   text := '';
  objs  text[] := '{}';
  post  text[] := '{}';
  r     record;
  g     record;
  cols  text;
  kw    text;
  managed constant text[] := array['public', 'anon', 'authenticated', 'service_role'];
begin
  perform public.export_guard();

  -- A full copy of the database is the most sensitive thing anyone can
  -- take out of the portal, so taking one goes in the change log too.
  begin
    insert into public.audit_log (actor_id, actor_name, actor_role, table_name, op, row_id, subject, changes)
    select auth.uid(), coalesce(e.name, 'Unknown account'), coalesce(e.role::text, 'unknown'),
           'database', 'event', null, 'Full database backup',
           jsonb_build_array(jsonb_build_object('field', 'Backup', 'from', null,
             'to', 'Downloaded a full copy of the database'))
      from (select 1) one
      left join public.employees e on e.auth_user_id = auth.uid();
  exception when others then
    raise warning 'Could not log the backup: %', sqlerrm;
  end;

  -- 1. Extensions (plpgsql is always there) and enum types --------------
  for r in
    select e.extname, n.nspname
      from pg_extension e join pg_namespace n on n.oid = e.extnamespace
     where e.extname <> 'plpgsql'
     order by e.extname
  loop
    pre := pre || format('create extension if not exists %I with schema %I;', r.extname, r.nspname) || E'\n';
  end loop;

  for r in
    select t.oid, format('%I.%I', n.nspname, t.typname) as name
      from pg_type t join pg_namespace n on n.oid = t.typnamespace
     where n.nspname = 'public' and t.typtype = 'e'
       and not exists (select 1 from pg_depend d where d.objid = t.oid and d.deptype = 'e')
     order by t.typname
  loop
    pre := pre || format(
      'do $t$ begin create type %s as enum (%s); exception when duplicate_object then null; end $t$;',
      r.name,
      (select string_agg(quote_literal(enumlabel), ', ' order by enumsortorder)
         from pg_enum where enumtypid = r.oid)) || E'\n';
  end loop;

  -- 2. Sequences that are not an identity column's own -------------------
  for r in
    select c.oid::regclass::text as name, s.seqtypid, s.seqincrement, s.seqmin, s.seqmax,
           s.seqstart, s.seqcache, s.seqcycle
      from pg_class c
      join pg_sequence s on s.seqrelid = c.oid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'S'
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype in ('i', 'e'))
  loop
    objs := objs || format('create sequence if not exists %s as %s increment by %s minvalue %s maxvalue %s start with %s cache %s%s',
      r.name, format_type(r.seqtypid, null), r.seqincrement, r.seqmin, r.seqmax, r.seqstart, r.seqcache,
      case when r.seqcycle then ' cycle' else '' end);
  end loop;

  -- Tables, with defaults, generated and identity columns ----------------
  for r in
    select c.oid, c.oid::regclass::text as name, c.relpersistence
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not c.relispartition
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
     order by c.relname
  loop
    select string_agg(
             format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod))
             || case when a.attcollation <> 0 and a.attcollation <> ty.typcollation
                     then ' collate ' || (select format('%I.%I', cn.nspname, co.collname)
                                            from pg_collation co join pg_namespace cn on cn.oid = co.collnamespace
                                           where co.oid = a.attcollation)
                     else '' end
             || case when a.attidentity = 'a' then ' generated always as identity'
                     when a.attidentity = 'd' then ' generated by default as identity'
                     when a.attgenerated = 's' then ' generated always as (' || pg_get_expr(ad.adbin, ad.adrelid) || ') stored'
                     when ad.adbin is not null then ' default ' || pg_get_expr(ad.adbin, ad.adrelid)
                     else '' end
             || case when a.attnotnull then ' not null' else '' end,
             E',\n  ' order by a.attnum)
      into cols
      from pg_attribute a
      join pg_type ty on ty.oid = a.atttypid
      left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
     where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped;

    objs := objs || format(E'create %stable if not exists %s (\n  %s\n)',
      case when r.relpersistence = 'u' then 'unlogged ' else '' end, r.name, coalesce(cols, ''));
  end loop;

  -- Keys and checks go with the tables; foreign keys wait for the data ---
  for r in
    select con.conname, con.conrelid::regclass::text as tbl, pg_get_constraintdef(con.oid) as def, con.contype
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and con.contype in ('p', 'u', 'c', 'x', 'f') and con.conislocal
     order by con.contype, con.conname
  loop
    if r.contype = 'f' then
      post := post || format('alter table %s add constraint %I %s', r.tbl, r.conname, r.def);
    else
      objs := objs || format('alter table %s add constraint %I %s', r.tbl, r.conname, r.def);
    end if;
  end loop;

  -- Functions and procedures (not those an extension brought) ------------
  for r in
    select p.oid
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     order by p.proname
  loop
    objs := objs || pg_get_functiondef(r.oid);
  end loop;

  -- Views, with options such as security_invoker -------------------------
  for r in
    select c.oid, c.oid::regclass::text as name, c.reloptions, c.relkind
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('v', 'm')
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
     order by c.relname
  loop
    objs := objs || format('create %s %s%s as %s',
      case when r.relkind = 'm' then 'materialized view if not exists' else 'or replace view' end,
      r.name,
      case when r.reloptions is not null then ' with (' || array_to_string(r.reloptions, ', ') || ')' else '' end,
      rtrim(pg_get_viewdef(r.oid), E'; \n'));
  end loop;

  -- 4. After the data ----------------------------------------------------
  -- Indexes that are not already a key's own.
  for r in
    select pg_get_indexdef(i.indexrelid) as def
      from pg_index i
      join pg_class c on c.oid = i.indrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid and k.contype in ('p', 'u', 'x'))
  loop
    post := post || r.def;
  end loop;

  -- Rewrite rules other than the ones that make a view a view.
  for r in
    select pg_get_ruledef(ru.oid) as def
      from pg_rewrite ru
      join pg_class c on c.oid = ru.ev_class
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and ru.rulename <> '_RETURN'
  loop
    post := post || rtrim(r.def, E'; \n');
  end loop;

  -- Triggers on our tables, and our own triggers on auth.users etc.
  for r in
    select t.tgname, t.tgrelid::regclass::text as tbl, t.tgenabled, pg_get_triggerdef(t.oid) as def
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      join pg_proc p on p.oid = t.tgfoid
      join pg_namespace pn on pn.oid = p.pronamespace
     where not t.tgisinternal
       and (n.nspname = 'public' or pn.nspname = 'public')
     order by t.tgrelid::regclass::text, t.tgname
  loop
    post := post || r.def;
    if r.tgenabled = 'D' then
      post := post || format('alter table %s disable trigger %I', r.tbl, r.tgname);
    end if;
  end loop;

  -- Row level security switches.
  for r in
    select c.oid::regclass::text as name, c.relrowsecurity, c.relforcerowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
  loop
    if r.relrowsecurity then
      post := post || format('alter table %s enable row level security', r.name);
    end if;
    if r.relforcerowsecurity then
      post := post || format('alter table %s force row level security', r.name);
    end if;
  end loop;

  -- Policies: ours, and any on storage.
  for r in
    select * from pg_policies where schemaname in ('public', 'storage')
     order by schemaname, tablename, policyname
  loop
    post := post || format('create policy %I on %I.%I as %s for %s to %s%s%s',
      r.policyname, r.schemaname, r.tablename, lower(r.permissive), lower(r.cmd),
      (select string_agg(case when x = 'public' then 'public' else quote_ident(x) end, ', ')
         from unnest(r.roles) x),
      case when r.qual is not null then ' using (' || r.qual || ')' else '' end,
      case when r.with_check is not null then ' with check (' || r.with_check || ')' else '' end);
  end loop;

  -- Grants on tables, views and sequences, then on columns, for the API
  -- roles. Revoked first, because a fresh project grants them far more.
  for r in
    select c.oid, c.oid::regclass::text as name, c.relkind, c.relacl
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'S') and c.relacl is not null
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    kw := case when r.relkind = 'S' then 'sequence' else 'table' end;
    post := post || format('revoke all on %s %s from public, anon, authenticated, service_role', kw, r.name);
    for g in
      select coalesce(ro.rolname, 'public') as grantee, string_agg(a.privilege_type, ', ') as privs
        from aclexplode(r.relacl) a left join pg_roles ro on ro.oid = a.grantee
       where coalesce(ro.rolname, 'public') = any (managed)
       group by 1
    loop
      post := post || format('grant %s on %s %s to %s', g.privs, kw, r.name,
        case when g.grantee = 'public' then 'public' else quote_ident(g.grantee) end);
    end loop;
  end loop;

  for r in
    select c.oid::regclass::text as name, a.attname, a.attacl
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and a.attacl is not null and a.attnum > 0 and not a.attisdropped
  loop
    for g in
      select coalesce(ro.rolname, 'public') as grantee, string_agg(x.privilege_type, ', ') as privs
        from aclexplode(r.attacl) x left join pg_roles ro on ro.oid = x.grantee
       where coalesce(ro.rolname, 'public') = any (managed)
       group by 1
    loop
      post := post || format('grant %s (%I) on table %s to %s', g.privs, r.attname, r.name,
        case when g.grantee = 'public' then 'public' else quote_ident(g.grantee) end);
    end loop;
  end loop;

  -- Who may call which function.
  for r in
    select p.oid::regprocedure::text as sig, p.prokind, p.proacl
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind in ('f', 'p') and p.proacl is not null
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    kw := case when r.prokind = 'p' then 'procedure' else 'function' end;
    post := post || format('revoke all on %s %s from public, anon, authenticated, service_role', kw, r.sig);
    for g in
      select coalesce(ro.rolname, 'public') as grantee
        from aclexplode(r.proacl) a left join pg_roles ro on ro.oid = a.grantee
       where coalesce(ro.rolname, 'public') = any (managed) and a.privilege_type = 'EXECUTE'
    loop
      post := post || format('grant execute on %s %s to %s', kw, r.sig,
        case when g.grantee = 'public' then 'public' else quote_ident(g.grantee) end);
    end loop;
  end loop;

  -- Comments: tables, views, columns, functions, types.
  for r in
    select c.oid::regclass::text as name, c.relkind, d.description
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_description d on d.objoid = c.oid and d.classoid = 'pg_class'::regclass and d.objsubid = 0
     where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'S')
  loop
    post := post || format('comment on %s %s is %L',
      case r.relkind when 'v' then 'view' when 'm' then 'materialized view' when 'S' then 'sequence' else 'table' end,
      r.name, r.description);
  end loop;

  for r in
    select c.oid::regclass::text as name, a.attname, d.description
      from pg_description d
      join pg_class c on c.oid = d.objoid and d.classoid = 'pg_class'::regclass
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum = d.objsubid
     where n.nspname = 'public' and d.objsubid > 0
  loop
    post := post || format('comment on column %s.%I is %L', r.name, r.attname, r.description);
  end loop;

  for r in
    select p.oid::regprocedure::text as sig, p.prokind, d.description
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      join pg_description d on d.objoid = p.oid and d.classoid = 'pg_proc'::regclass
     where n.nspname = 'public'
  loop
    post := post || format('comment on %s %s is %L',
      case when r.prokind = 'p' then 'procedure' else 'function' end, r.sig, r.description);
  end loop;

  for r in
    select format('%I.%I', n.nspname, t.typname) as name, d.description
      from pg_type t
      join pg_namespace n on n.oid = t.typnamespace
      join pg_description d on d.objoid = t.oid and d.classoid = 'pg_type'::regclass
     where n.nspname = 'public' and t.typtype = 'e'
  loop
    post := post || format('comment on type %s is %L', r.name, r.description);
  end loop;

  -- Sequences: who owns them, and where they had got to, so new rows do
  -- not collide with the ones just loaded.
  for r in
    select s.oid::regclass::text as seq, d.deptype,
           tc.oid::regclass::text as tbl, a.attname,
           ps.last_value
      from pg_class s
      join pg_namespace n on n.oid = s.relnamespace
      join pg_sequences ps on ps.schemaname = n.nspname and ps.sequencename = s.relname
      left join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass
                           and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
      left join pg_class tc on tc.oid = d.refobjid
      left join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
     where n.nspname = 'public' and s.relkind = 'S'
  loop
    if r.deptype = 'a' then
      post := post || format('alter sequence %s owned by %s.%I', r.seq, r.tbl, r.attname);
    end if;
    if r.last_value is not null then
      if r.deptype = 'i' then
        post := post || format('select pg_catalog.setval(pg_catalog.pg_get_serial_sequence(%L, %L), %s, true)',
          r.tbl, r.attname, r.last_value);
      else
        post := post || format('select pg_catalog.setval(%L, %s, true)', r.seq, r.last_value);
      end if;
    end if;
  end loop;

  -- Event triggers whose function is ours (the change log's watcher on
  -- the database structure). Last of all, so the restore itself is not
  -- logged as structure changes. Supabase's own come with any new project.
  for r in
    select e.evtname, e.evtevent, e.evttags, e.evtenabled, e.evtfoid::regproc::text as fn
      from pg_event_trigger e
      join pg_proc p on p.oid = e.evtfoid
      join pg_namespace pn on pn.oid = p.pronamespace
     where pn.nspname = 'public'
     order by e.evtname
  loop
    post := post || format('create event trigger %I on %s%s execute function %s()',
      r.evtname, r.evtevent,
      case when r.evttags is not null
           then ' when tag in (' || (select string_agg(quote_literal(x), ', ') from unnest(r.evttags) x) || ')'
           else '' end,
      r.fn);
    if r.evtenabled = 'D' then
      post := post || format('alter event trigger %I disable', r.evtname);
    end if;
  end loop;

  return jsonb_build_object(
    'pre', pre,
    'objects', public.export_retry_block(objs, true),
    'post', public.export_retry_block(post, false),
    'object_count', cardinality(objs),
    'post_count', cardinality(post),
    'exported_at', now(),
    'postgres', current_setting('server_version')
  );
end
$fn$;

revoke all on function public.export_database_schema() from public, anon, authenticated;
grant execute on function public.export_database_schema() to authenticated;


-- The tables that hold data, in load order: the sign-ins first
-- (identities need their user), the storage bucket settings, then ours.
create or replace function public.export_database_tables()
returns table (table_schema text, table_name text, approx_rows bigint)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
begin
  perform public.export_guard();
  return query
    select n.nspname::text, c.relname::text, greatest(c.reltuples, 0)::bigint
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where (n.nspname = 'public' and c.relkind = 'r' and not c.relispartition
            and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e'))
        or (n.nspname = 'auth' and c.relname in ('users', 'identities'))
        or (n.nspname = 'storage' and c.relname = 'buckets')
     order by case when n.nspname = 'auth' then (case c.relname when 'users' then 0 else 1 end)
                   when n.nspname = 'storage' then 2 else 3 end,
              c.relname;
end
$fn$;

revoke all on function public.export_database_tables() from public, anon, authenticated;
grant execute on function public.export_database_tables() to authenticated;


-- One page of one table as a single INSERT: {"sql": "...", "rows": n},
-- or null past the last page. Paged in primary-key order, so a row that
-- is edited while the backup runs cannot move from one page to another.
create or replace function public.export_table_data(
  p_schema text, p_table text, p_offset integer, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  rel   regclass;
  cols  text;
  ord   text;
  data  text;
  n     integer;
  stmt  text;
begin
  perform public.export_guard();
  if not (p_schema = 'public'
          or (p_schema = 'auth' and p_table in ('users', 'identities'))
          or (p_schema = 'storage' and p_table = 'buckets')) then
    raise exception 'Table %.% is not part of the export.', p_schema, p_table;
  end if;

  rel := format('%I.%I', p_schema, p_table)::regclass;

  select string_agg(quote_ident(attname), ', ' order by attnum)
    into cols
    from pg_attribute
   where attrelid = rel and attnum > 0 and not attisdropped and attgenerated = '';

  select string_agg(quote_ident(a.attname), ', ' order by k.ord)
    into ord
    from pg_index i
    cross join lateral unnest(i.indkey::int2[]) with ordinality as k(attnum, ord)
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
   where i.indrelid = rel and i.indisprimary;

  execute format(
    'select json_agg(row_to_json(t))::text, count(*) from (select %s from %s order by %s offset %s limit %s) t',
    cols, rel, coalesce(ord, 'ctid'), greatest(p_offset, 0), least(greatest(p_limit, 1), 5000))
    into data, n;

  if n = 0 then
    return null;
  end if;

  stmt := format('insert into %s (%s) overriding system value select %s from pg_catalog.json_populate_recordset(null::%s, %L)',
    rel, cols, cols, rel, data);

  -- A new project's auth and storage tables can differ by a column or
  -- two. If they do, say so and carry on rather than lose the restore.
  if p_schema in ('auth', 'storage') then
    stmt := format(E'do $%s_%s$ begin\n  %s on conflict do nothing;\nexception when others then\n  raise warning ''Rows in %s were not copied: %%'', sqlerrm;\nend $%s_%s$;',
      p_schema, p_table, stmt, rel, p_schema, p_table);
  else
    stmt := stmt || ';';
  end if;

  return jsonb_build_object('sql', stmt, 'rows', n);
end
$fn$;

revoke all on function public.export_table_data(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.export_table_data(text, text, integer, integer) to authenticated;
