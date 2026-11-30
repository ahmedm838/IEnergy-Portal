-- Finance sees exactly what a user sees: themselves, and people below
-- them in their sector. The two rules that name the user role now name
-- finance beside it.

create or replace function public.can_see_employee(p_employee_id uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select case my_role()
    when 'admin' then true
    when 'super_admin' then true
    when 'user'  then exists (
        select 1 from employees e
         where e.id = p_employee_id
           and (e.id = my_employee_id()
                or is_below_me(e.department_id, e.level_id))
      )
    when 'finance' then exists (
        select 1 from employees e
         where e.id = p_employee_id
           and (e.id = my_employee_id()
                or is_below_me(e.department_id, e.level_id))
      )
    else false
  end;
$function$;

drop policy if exists employees_read on employees;
create policy employees_read on employees
  for select to authenticated
  using (
    is_admin()
    or (
      my_role() in ('user'::app_role, 'finance'::app_role)
      and (
        auth_user_id = auth.uid()
        or is_below_me(department_id, level_id)
      )
    )
  );

-- Page access: finance is a column a super admin sets, like user and admin.
alter table page_access drop constraint if exists page_access_configurable_role;
alter table page_access add constraint page_access_configurable_role
  check (role in ('user'::app_role, 'admin'::app_role, 'finance'::app_role));

-- Finance starts with whatever the user role has today...
insert into page_access (page, role, allowed)
select page, 'finance'::app_role, allowed
  from page_access
 where role = 'user'::app_role
on conflict (page, role) do nothing;

-- ...plus Bank forms, which is finance only.
insert into page_access (page, role, allowed) values
  ('bank-forms', 'user',    false),
  ('bank-forms', 'admin',   false),
  ('bank-forms', 'finance', true)
on conflict (page, role) do update set allowed = excluded.allowed;

-- Bank forms sits just before Settings on the main page.
insert into page_order (page, position)
select 'bank-forms', position from page_order where page = 'settings'
on conflict (page) do update set position = excluded.position;
update page_order set position = position + 1 where page = 'settings';

-- May the signed-in account open this portal page? The same answer the
-- pages give: super admin always, no_access never, otherwise Page access.
create or replace function public.can_open_page(p_page text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select case
    when my_role() = 'super_admin'::app_role then true
    when my_role() = 'no_access'::app_role then false
    else coalesce((select allowed from page_access
                    where page = p_page and role = my_role()), false)
  end;
$function$;

grant execute on function public.can_open_page(text) to authenticated;

-- Bank forms data, moved out of the bank-forms GitHub repository: the
-- banks, suppliers (with their IBANs), saved transactions and form
-- defaults. One row per list. Only accounts that may open Bank forms
-- can read or change it -- it used to sit in a public repository.
create table if not exists bank_forms_data (
  kind        text        primary key,
  rows        jsonb       not null default '[]'::jsonb,
  version     integer     not null default 1,
  updated_at  timestamptz not null default now(),
  updated_by  uuid        default auth.uid(),
  constraint bank_forms_data_kind check (kind in ('banks', 'suppliers', 'transactions', 'defaults'))
);

comment on table bank_forms_data is
  'Bank forms lists (banks, suppliers, transactions, defaults). Read and written by accounts allowed the bank-forms page.';

alter table bank_forms_data enable row level security;

drop policy if exists bank_forms_data_read on bank_forms_data;
create policy bank_forms_data_read on bank_forms_data
  for select to authenticated
  using (can_open_page('bank-forms'));

drop policy if exists bank_forms_data_write on bank_forms_data;
create policy bank_forms_data_write on bank_forms_data
  for update to authenticated
  using (can_open_page('bank-forms'))
  with check (can_open_page('bank-forms'));

grant select, update on bank_forms_data to authenticated;

create or replace function public.bank_forms_data_touch()
 returns trigger
 language plpgsql
 set search_path = public
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

drop trigger if exists bank_forms_data_touch on bank_forms_data;
create trigger bank_forms_data_touch
  before update on bank_forms_data
  for each row execute function bank_forms_data_touch();

insert into bank_forms_data (kind) values
  ('banks'), ('suppliers'), ('transactions'), ('defaults')
on conflict (kind) do nothing;
update bank_forms_data set rows = '{}'::jsonb where kind = 'defaults' and rows = '[]'::jsonb;
