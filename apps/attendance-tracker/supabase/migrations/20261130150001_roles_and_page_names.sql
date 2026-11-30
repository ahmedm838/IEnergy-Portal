-- Settings: named roles, which employees each role sees, and page names.
--
-- * roles: every role a super admin chooses for, with a name a super admin
--   sets. User, Finance and Admin are there from the start; a super admin
--   adds new ones.
-- * roles.scope: which employees the role sees and can pick --
--     'all'          every employee
--     'sector_below' themselves and people below them in their sector
--                    (the rule User and Finance follow today)
--   Admin always sees everyone. A new role starts at 'all'.
-- * A new role is read-only, like User: in the security rules the account
--   holds the 'user' base role (employees.role) and employees.custom_role
--   names the role. Page access is kept per named role; a new role starts
--   with every page ticked.
-- * page_order.name: the name a super admin gives a page. Blank keeps the
--   page's own name.

-- 1. Roles ---------------------------------------------------------------
create table if not exists public.roles (
  key        text primary key check (key ~ '^[a-z][a-z0-9_]{1,30}$'),
  name       text not null check (length(btrim(name)) between 1 and 40),
  scope      text not null default 'all' check (scope in ('all', 'sector_below')),
  built_in   boolean not null default false,
  position   smallint not null default 100,
  updated_at timestamptz not null default now(),
  constraint roles_admin_sees_all check (key <> 'admin' or scope = 'all')
);

insert into public.roles (key, name, scope, built_in, position) values
  ('user',    'User',    'sector_below', true, 1),
  ('finance', 'Finance', 'sector_below', true, 2),
  ('admin',   'Admin',   'all',          true, 3)
on conflict (key) do nothing;

alter table public.roles enable row level security;
drop policy if exists roles_read on public.roles;
create policy roles_read on public.roles for select to authenticated using (true);
drop policy if exists roles_insert on public.roles;
create policy roles_insert on public.roles for insert to authenticated
  with check (is_super_admin() and not built_in);
drop policy if exists roles_update on public.roles;
create policy roles_update on public.roles for update to authenticated
  using (is_super_admin()) with check (is_super_admin());
grant select, insert, update on public.roles to authenticated;

-- A role's ID never changes and a built-in role stays built in; names and
-- scopes do change.
create or replace function public.roles_guard()
 returns trigger language plpgsql set search_path to 'public' as $function$
begin
  if new.key <> old.key or new.built_in <> old.built_in then
    raise exception 'A role''s ID cannot change' using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end $function$;
drop trigger if exists roles_guard on public.roles;
create trigger roles_guard before update on public.roles
  for each row execute function roles_guard();

-- 2. The role an account holds -----------------------------------------
alter table public.employees add column if not exists custom_role text references public.roles(key);

-- A named role always runs on the read-only 'user' base, whatever writes
-- the row; only a super admin can give or change one.
create or replace function public.employees_custom_role_sync()
 returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if new.custom_role in ('user', 'finance', 'admin') then
    new.role := new.custom_role::app_role;
    new.custom_role := null;
  elsif new.custom_role is not null then
    new.role := 'user'::app_role;
  end if;
  if (tg_op = 'INSERT' and new.custom_role is not null
      or tg_op = 'UPDATE' and new.custom_role is distinct from old.custom_role)
     and auth.uid() is not null and not is_super_admin() then
    raise exception 'Only a super admin can change what access an account has'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $function$;
drop trigger if exists employees_a_custom_role_sync on public.employees;
-- named so it runs before the other employees triggers
create trigger employees_a_custom_role_sync before insert or update on public.employees
  for each row execute function employees_custom_role_sync();

-- The signed-in account's role as Page access names it.
create or replace function public.my_role_key()
 returns text language sql stable security definer set search_path to 'public' as $function$
  select coalesce(
    (select coalesce(custom_role, role::text) from employees
      where auth_user_id = auth.uid() and is_active limit 1),
    'no_access');
$function$;
grant execute on function public.my_role_key() to authenticated;

-- Does the signed-in account's role see every employee?
create or replace function public.i_see_everyone()
 returns boolean language sql stable security definer set search_path to 'public' as $function$
  select case
    when my_role() in ('admin'::app_role, 'super_admin'::app_role) then true
    when my_role() = 'no_access'::app_role then false
    else coalesce((select scope = 'all' from roles where key = my_role_key()), false)
  end;
$function$;
grant execute on function public.i_see_everyone() to authenticated;

-- 3. Which employees each role sees (the only three places that decide it)
create or replace function public.can_see_employee(p_employee_id uuid)
 returns boolean language sql stable security definer set search_path to 'public' as $function$
  select case
    when my_role() = 'no_access'::app_role then false
    when i_see_everyone() then true
    else exists (
      select 1 from employees e
       where e.id = p_employee_id
         and (e.id = my_employee_id() or is_below_me(e.department_id, e.level_id)))
  end;
$function$;

drop policy if exists employees_read on public.employees;
create policy employees_read on public.employees
  for select to authenticated
  using (
    is_admin()
    or (
      my_role() in ('user'::app_role, 'finance'::app_role)
      and (i_see_everyone() or auth_user_id = auth.uid() or is_below_me(department_id, level_id))
    )
  );
-- adjustments_read and attendance_read already ask can_see_employee().

-- 4. Page access per named role ----------------------------------------
alter table public.page_access drop constraint if exists page_access_configurable_role;
alter table public.page_access alter column role type text using role::text;
alter table public.page_access drop constraint if exists page_access_role_fk;
alter table public.page_access add constraint page_access_role_fk
  foreign key (role) references public.roles(key) on delete cascade;

-- A new role opens every page until a super admin unticks some.
create or replace function public.roles_open_every_page()
 returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  insert into page_access (page, role, allowed)
  select distinct page, new.key, true from page_access
  on conflict (page, role) do nothing;
  return new;
end $function$;
drop trigger if exists roles_open_every_page on public.roles;
create trigger roles_open_every_page after insert on public.roles
  for each row execute function roles_open_every_page();

create or replace function public.can_open_page(p_page text)
 returns boolean language sql stable security definer set search_path to 'public' as $function$
  select case
    when my_role() = 'super_admin'::app_role then true
    when my_role() = 'no_access'::app_role then false
    else coalesce((select allowed from page_access
                    where page = p_page and role = my_role_key()), false)
  end;
$function$;

-- 5. Page names ---------------------------------------------------------
alter table public.page_order add column if not exists name text
  check (name is null or length(btrim(name)) between 1 and 60);
