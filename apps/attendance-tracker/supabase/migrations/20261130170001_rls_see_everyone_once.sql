-- Payroll / Salary Calculator timed out for the finance role.
--
-- report_monthly runs with the caller's rights, so every attendance and
-- adjustment row it reads (including the full-year scans behind the
-- absence penalties) ran can_see_employee(), which does 4-5 lookups per
-- row. Admins skip it through the is_admin() write policy; finance (and
-- any role whose scope is "all") paid it on every row: ~10 s for one
-- period, past the 8 s API statement timeout.
--
-- Check "sees everyone" once per query (an initPlan) before falling back
-- to the per-row check. Same rules, same results: can_see_employee()
-- already returns true whenever i_see_everyone() does.

alter policy attendance_read on public.attendance_records
  using ((select i_see_everyone()) or can_see_employee(employee_id));

alter policy adjustments_read on public.adjustments
  using ((select i_see_everyone()) or can_see_employee(employee_id));

alter policy employees_read on public.employees
  using (
    (select is_admin())
    or (
      (select my_role()) = any (array['user'::app_role, 'finance'::app_role])
      and (
        (select i_see_everyone())
        or auth_user_id = (select auth.uid())
        or is_below_me(department_id, level_id)
      )
    )
  );
