-- Payslips printed from Bank forms > Payroll transfer show each employee's
-- department and sector, like the Salary Calculator's payslip. Finance sees
-- only part of the employee list through the normal rules, so this runs
-- with the owner's rights, like payroll_statuses, and answers only accounts
-- that may open Bank forms.
create or replace function public.payroll_departments()
 returns table(code integer, department text, sector text)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
begin
  if not can_open_page('bank-forms') then
    raise exception 'Not allowed to open Bank forms' using errcode = '42501';
  end if;
  return query
  select e.code, d.name::text, s.name::text
    from employees e
    left join departments d on d.id = e.department_id
    left join sectors s on s.id = d.sector_id
   order by e.code;
end;
$function$;

revoke all on function public.payroll_departments() from public, anon;
grant execute on function public.payroll_departments() to authenticated;
