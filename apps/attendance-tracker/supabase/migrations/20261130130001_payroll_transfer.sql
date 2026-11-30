-- Payroll transfer (Bank forms).
--
-- The monthly upload carries code, name, bank account, basic salary,
-- medical insurance and union membership. Every other figure comes from
-- the portal: the employee record (Arabic name, title, S.I. number and
-- wages) and the Attendance Tracker period report for the month. Bank
-- accounts are not kept in the database.

-- Everything the Payroll transfer page needs for one period: every active
-- employee in payroll, with their standing figures and the period report's
-- row (zeros when they have none). Finance sees only part of the employee
-- list through the normal rules, so this runs with the owner's rights and
-- answers only accounts that may open Bank forms.
create or replace function public.payroll_transfer_data(p_from date, p_to date)
 returns table(
   employee_id uuid, code integer, name text, arabic_name text, title text,
   si_no text, si_basic_wage numeric, si_gross_wage numeric,
   si_date date, si_title text, national_id text, personal_mobile text,
   in_report boolean,
   total_allowances numeric, incentive numeric, bonus numeric, adjustments numeric,
   overtime numeric, late_hours numeric, deducted_days numeric,
   absence_penalties_only numeric, other_penalties numeric,
   adjusted_days numeric, adjusted_hours numeric, salary_advance numeric)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
begin
  if not can_open_page('bank-forms') then
    raise exception 'Not allowed to open Bank forms' using errcode = '42501';
  end if;
  return query
  select e.id, e.code, e.name, e.arabic_name, e.title,
         e.si_no, e.si_basic_wage, e.si_gross_wage,
         e.si_date, sc.title, e.national_id, e.personal_mobile,
         r.employee_id is not null,
         coalesce(r.total_allowances, 0), coalesce(r.incentive, 0), coalesce(r.bonus, 0),
         coalesce(r.adjustments, 0), coalesce(r.overtime, 0), coalesce(r.late_hours, 0),
         coalesce(r.deducted_days, 0), coalesce(r.absence_penalties_only, 0),
         coalesce(r.other_penalties, 0), coalesce(r.adjusted_days, 0),
         coalesce(r.adjusted_hours, 0), coalesce(r.salary_advance, 0)
    from employees e
    left join employee_statuses st on st.id = e.status_id
    left join si_codes sc on sc.code = e.si_code
    left join report_monthly(p_from, p_to, null, null) r on r.employee_id = e.id
   where e.is_active and coalesce(st.in_payroll, true)
   order by e.code;
end;
$function$;

revoke all on function public.payroll_transfer_data(date, date) from public, anon;
grant execute on function public.payroll_transfer_data(date, date) to authenticated;
