-- Union membership is removed from payroll, app wide.
--
-- The Salary Calculator, its payslip and Bank forms > Payroll transfer no
-- longer have a Union membership field; Other deductions is now medical
-- insurance only. No table has a union column. The only place it could be
-- stored is a saved set of payroll formulas (app_settings
-- "payroll_formulas"), so any formula there naming union_membership has it
-- taken out: "+ union_membership" / "union_membership +" are dropped and a
-- lone reference becomes 0. The pages also read it as 0, so an older
-- saved set keeps working either way.

create or replace function public._strip_union(f text)
 returns text language sql immutable as $$
  select case when f is null then null else
    regexp_replace(
      regexp_replace(
        regexp_replace(f, '\s*\+\s*union_membership\M', '', 'gi'),
        '\munion_membership\s*\+\s*', '', 'gi'),
      '\munion_membership\M', '0', 'gi')
  end
$$;

do $$
declare v jsonb; rows jsonb;
begin
  select value into v from public.app_settings where key = 'payroll_formulas';
  if v is null or v::text !~* 'union_membership' then return; end if;
  rows := case when jsonb_typeof(v) = 'array' then v else v->'rows' end;
  select jsonb_agg(
           case when jsonb_typeof(r) = 'object' then
             r || jsonb_strip_nulls(jsonb_build_object(
               'calc', public._strip_union(r->>'calc'),
               'transfer', public._strip_union(r->>'transfer')))
           else r end order by ord)
    into rows
    from jsonb_array_elements(rows) with ordinality as t(r, ord);
  update public.app_settings
     set value = case when jsonb_typeof(v) = 'array' then rows else jsonb_set(v, '{rows}', rows) end
   where key = 'payroll_formulas';
end $$;

drop function public._strip_union(text);

comment on function public.payroll_transfer_data(date, date) is
  'Payroll transfer (Bank forms): every active employee in payroll with their record and period report row. The upload carries code, name, IDs, bank account, basic salary and medical insurance (union membership was removed 2026-12-02).';
