-- Payroll transfer (Bank forms).
--
-- The monthly upload now carries only code, name and basic salary. Every
-- other figure comes from the portal: the employee record (Arabic name,
-- title, S.I. number and wages, and the new bank account) and the
-- Attendance Tracker period report for the month.

alter table public.employees add column if not exists bank_account text;

-- The view the Employee Database reads gains the column, at the end so
-- nothing already there moves.
create or replace view public.employee_profiles with (security_invoker = true) as
 SELECT e.id, e.auth_user_id, e.code, e.name, e.si_no, e.title, e.email, e.site_id,
    e.department_id, e.has_meal, e.has_allowance, e.has_overtime, e.has_incentive,
    e.has_deductions, e.status_id, e.annual_leave_balance, e.unplanned_leave_balance,
    e.role, e.hired_on, e.is_active, e.created_at, e.updated_at, e.username,
    e.company_mobile, e.office_number, e.arabic_name, e.national_id, e.id_expiry_date,
    e.weekend, e.si_date, e.si_basic_wage, e.si_gross_wage, e.si_code,
    e.personal_mobile, e.secondary_mobile, e.secondary_mobile_name, e.bus_route_id,
    e.military_service, e.marital_status, e.religion, e.qualification_degree_id,
    e.education_field, e.notice_date, e.resignation_date, e.resignation_reason,
    e.doc_graduation_certificate, e.doc_military_certificate, e.doc_birth_certificate,
    e.doc_criminal_clearance, e.doc_id_copy, e.doc_personal_photos,
    e.doc_medical_form_111, e.doc_si_record_copy, e.doc_si_form_1, e.doc_contract,
    id_birth_date(e.national_id) AS birth_date,
    id_gender(e.national_id) AS gender,
    id_governorate_code(e.national_id) AS governorate_code,
    g.name_ar AS governorate,
    s.title AS si_title,
    d.name_en AS qualification_degree,
    d.name_ar AS qualification_degree_ar,
    b.name AS bus_route,
    (e.hired_on - '1 day'::interval + make_interval(years => 1 + e.renewals))::date AS contract_expiry,
    missing_documents(e.*) AS missing_documents,
    cardinality(missing_documents(e.*)) = 0 AS file_complete,
    e.renewals, e.level_id, e.address, e.id_issue_date, e.military_service_expiry,
    e.secondary_contact_relation, e.secondary_contact_title,
    e.bank_account
   FROM employees e
     LEFT JOIN governorates g ON g.code = id_governorate_code(e.national_id)
     LEFT JOIN si_codes s ON s.code = e.si_code
     LEFT JOIN qualification_degrees d ON d.id = e.qualification_degree_id
     LEFT JOIN bus_routes b ON b.id = e.bus_route_id;

-- Everything the Payroll transfer page needs for one period: every active
-- employee in payroll, with their standing figures and the period report's
-- row (zeros when they have none). Finance sees only part of the employee
-- list through the normal rules, so this runs with the owner's rights and
-- answers only accounts that may open Bank forms.
create or replace function public.payroll_transfer_data(p_from date, p_to date)
 returns table(
   employee_id uuid, code integer, name text, arabic_name text, title text,
   si_no text, si_basic_wage numeric, si_gross_wage numeric, bank_account text,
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
         e.si_no, e.si_basic_wage, e.si_gross_wage, e.bank_account,
         r.employee_id is not null,
         coalesce(r.total_allowances, 0), coalesce(r.incentive, 0), coalesce(r.bonus, 0),
         coalesce(r.adjustments, 0), coalesce(r.overtime, 0), coalesce(r.late_hours, 0),
         coalesce(r.deducted_days, 0), coalesce(r.absence_penalties_only, 0),
         coalesce(r.other_penalties, 0), coalesce(r.adjusted_days, 0),
         coalesce(r.adjusted_hours, 0), coalesce(r.salary_advance, 0)
    from employees e
    left join employee_statuses st on st.id = e.status_id
    left join report_monthly(p_from, p_to, null, null) r on r.employee_id = e.id
   where e.is_active and coalesce(st.in_payroll, true)
   order by e.code;
end;
$function$;

revoke all on function public.payroll_transfer_data(date, date) from public, anon;
grant execute on function public.payroll_transfer_data(date, date) to authenticated;
