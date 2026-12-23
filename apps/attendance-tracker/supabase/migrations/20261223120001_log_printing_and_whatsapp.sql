-- Printing, Save PDF and WhatsApp in the change log.
--
-- None of these change a row, so no trigger sees them: the pages report
-- them here (activity-log.js, and lib/activity.js in the tracker). Who
-- and when are taken from the sign-in and the clock, never from the page.
--
-- What the log can know is that the button was pressed: a browser does
-- not say whether a print was cancelled, nor WhatsApp whether the
-- message was sent. The wording says so.
--
-- One line per employee, so a batch of payslips can be filtered by
-- person like everything else in the log.

create or replace function public.log_activity(
  p_page text, p_action text, p_item text default null, p_codes integer[] default null)
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_actor   employees%rowtype;
  v_label   text;
  v_changes jsonb;
  v_page    text := left(coalesce(nullif(btrim(p_page), ''), 'Portal'), 100);
begin
  select * into v_actor from employees
   where auth_user_id = auth.uid() and is_active limit 1;
  if not found or my_role() = 'no_access'::app_role then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;

  v_label := case p_action
    when 'print'     then 'Print clicked'
    when 'save_pdf'  then 'PDF saved'
    when 'save_word' then 'Word file saved'
    when 'whatsapp'  then 'WhatsApp opened'
  end;
  if v_label is null then
    raise exception 'Unknown action %', p_action;
  end if;
  if cardinality(p_codes) > 2000 then
    raise exception 'Too many employees.';
  end if;

  v_changes := jsonb_build_array(jsonb_build_object(
    'field', v_label, 'from', null,
    'to', left(coalesce(nullif(btrim(p_item), ''), v_page), 2000)));

  insert into audit_log (
    actor_id, actor_name, actor_role, table_name, op, row_id,
    employee_id, employee_code, employee_name, subject, changes)
  select auth.uid(), v_actor.name, v_actor.role::text, 'activity', 'event', e.id::text,
         e.id, e.code, e.name, v_page, v_changes
    from employees e
   where e.code = any(p_codes)
   order by e.code;

  if not found then
    insert into audit_log (
      actor_id, actor_name, actor_role, table_name, op, subject, changes)
    values (
      auth.uid(), v_actor.name, v_actor.role::text, 'activity', 'event', v_page, v_changes);
  end if;
end $function$;

comment on function public.log_activity(text, text, text, integer[]) is
  'Writes print, Save PDF and WhatsApp clicks to audit_log as the signed-in user, one row per employee.';

revoke all on function public.log_activity(text, text, text, integer[]) from public, anon;
grant execute on function public.log_activity(text, text, text, integer[]) to authenticated, service_role;
