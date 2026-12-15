-- Social insurance status on Bank forms > Payroll transfer: accounts allowed
-- the bank-forms page (finance) may view, print and download each employee's
-- SI Form 1 PDF, and nothing else from the personnel file. Every one of those
-- is written to the change log here, called by api/employee-file.php as the
-- signed-in user.
--
-- 'replaced' stays admins only, as before.

create or replace function public.log_employee_file(p_employee_id uuid, p_doc text, p_action text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_actor employees%rowtype;
  v_emp   employees%rowtype;
  v_text  text;
  v_subject text := 'Personnel file';
begin
  if p_action = 'replaced' then
    if not is_admin() then
      raise exception 'Only admins can change personnel files.' using errcode = '42501';
    end if;
    v_text := 'File replaced with a new one';
  elsif p_action in ('viewed', 'printed', 'downloaded') then
    if p_doc <> 'doc_si_form_1' then
      raise exception 'Unknown document %', p_doc;
    end if;
    if not (is_admin() or can_open_page('bank-forms')) then
      raise exception 'Not allowed to open SI Form 1.' using errcode = '42501';
    end if;
    v_text := 'File ' || p_action || ' from Bank forms';
    v_subject := 'Social insurance status';
  else
    raise exception 'Unknown file action %', p_action;
  end if;
  if p_doc !~ '^doc_[a-z0-9_]+$' then
    raise exception 'Unknown document %', p_doc;
  end if;
  select * into v_emp from employees where id = p_employee_id;
  if not found then
    raise exception 'No such employee';
  end if;
  select * into v_actor from employees where auth_user_id = auth.uid() limit 1;

  insert into audit_log (
    actor_id, actor_name, actor_role, table_name, op, row_id,
    employee_id, employee_code, employee_name, subject, changes)
  values (
    auth.uid(), coalesce(v_actor.name, 'Unknown account'), coalesce(v_actor.role::text, 'unknown'),
    'employee_files', 'event', p_employee_id::text,
    v_emp.id, v_emp.code, v_emp.name, v_subject,
    jsonb_build_array(jsonb_build_object(
      'field', audit_field_label(p_doc), 'from', null, 'to', v_text)));
end $function$;
