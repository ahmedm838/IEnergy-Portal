-- Payroll transfer: the status of every active employee in payroll, so the
-- payroll taxes draft can treat consultants apart (their gross salary goes
-- to DTE235). Runs with the owner's rights, like payroll_transfer_data,
-- because finance sees only part of the employee list through the normal
-- rules; it answers only accounts that may open Bank forms.
create or replace function public.payroll_statuses()
 returns table(code integer, status_name text)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
begin
  if not can_open_page('bank-forms') then
    raise exception 'Not allowed to open Bank forms' using errcode = '42501';
  end if;
  return query
  select e.code, st.name::text
    from employees e
    left join employee_statuses st on st.id = e.status_id
   where e.is_active and coalesce(st.in_payroll, true)
   order by e.code;
end;
$function$;

revoke all on function public.payroll_statuses() from public, anon;
grant execute on function public.payroll_statuses() to authenticated;
