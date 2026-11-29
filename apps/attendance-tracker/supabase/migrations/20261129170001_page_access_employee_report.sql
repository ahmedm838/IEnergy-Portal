-- Employee Report: its own tile on the portal main page, opening the
-- tracker's Employee report alone (attendance-tracker/?only=report).
-- Open to the user role only until a super admin says otherwise in
-- Settings > Page access. Super admins open every page in any case.
insert into page_access (page, role, allowed) values
  ('employee-report', 'user',  true),
  ('employee-report', 'admin', false)
on conflict (page, role) do nothing;

-- Placed straight after the Attendance Tracker tile, once.
do $$
begin
  if not exists (select 1 from page_order where page = 'employee-report') then
    update page_order set position = position + 1
      where position > coalesce((select position from page_order where page = 'attendance-tracker'), 0);
    insert into page_order (page, position)
      values ('employee-report', coalesce((select position from page_order where page = 'attendance-tracker'), 0) + 1);
  end if;
end $$;
