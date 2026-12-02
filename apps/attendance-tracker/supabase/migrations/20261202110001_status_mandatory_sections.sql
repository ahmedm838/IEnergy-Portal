-- Settings > Employees Database > Employee statuses: which sections of the
-- Employee Database record must be filled for an employee in each status.
-- Section keys: identity, employment, social_insurance, contact, personal,
-- leaving, payroll, personnel_file. A super admin ticks them per status;
-- the Employee Database page enforces them on save.
alter table public.employee_statuses
  add column if not exists mandatory_sections text[] not null
    default array['identity','employment','contact','personal']::text[];

alter table public.employee_statuses
  drop constraint if exists employee_statuses_mandatory_sections_valid;
alter table public.employee_statuses
  add constraint employee_statuses_mandatory_sections_valid
  check (mandatory_sections <@ array['identity','employment','social_insurance','contact',
    'personal','leaving','payroll','personnel_file']::text[]);

-- Somebody who has left also needs the leaving details.
update public.employee_statuses
   set mandatory_sections = array['identity','employment','contact','personal','leaving']
 where name = 'Resigned';
