-- =====================================================================
-- ETA payroll portal login (Settings > Payroll > ETA payroll portal).
--
-- The user name and password the Payroll transfer's "Get past payroll
-- drafts" button signs in to uptp.eta.gov.eg with, through the
-- eta-payroll-drafts edge function.
--
--   public.eta_logins   one row: the user name, when it was saved and by
--                       whom. Never the password. Super admins read it.
--   vault               the password, encrypted by Supabase Vault, under
--                       the name 'eta_uptp_password'.
--
-- Nobody signed in to the portal can read the password back, not even a
-- super admin: Settings only shows whether one is saved. Only the edge
-- function, with the service role, reads it (eta_uptp_login_secret).
-- =====================================================================

create table if not exists public.eta_logins (
  id          integer     primary key default 1 check (id = 1),
  username    text,
  has_password boolean    not null default false,
  saved_at    timestamptz,
  saved_by    uuid
);

comment on table public.eta_logins is
  'The ETA payroll portal (uptp.eta.gov.eg) user name used by the eta-payroll-drafts edge function. The password is in Supabase Vault, never here.';

alter table public.eta_logins enable row level security;

drop policy if exists eta_logins_read on public.eta_logins;
create policy eta_logins_read on public.eta_logins
  for select to authenticated
  using (is_super_admin());

grant select on public.eta_logins to authenticated;

insert into public.eta_logins (id) values (1) on conflict (id) do nothing;


-- Save the login. A blank password keeps the one already saved, so the
-- user name can be corrected without typing the password again.
create or replace function public.set_eta_uptp_login(p_username text, p_password text default null)
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  v_id uuid;
begin
  if not is_super_admin() then
    raise exception 'Only a super admin can change the ETA payroll portal login.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_username), '') = '' then
    raise exception 'Enter the ETA user name.';
  end if;

  if coalesce(p_password, '') <> '' then
    select id into v_id from vault.secrets where name = 'eta_uptp_password';
    if v_id is null then
      perform vault.create_secret(p_password, 'eta_uptp_password', 'ETA payroll portal (uptp.eta.gov.eg) password');
    else
      perform vault.update_secret(v_id, p_password);
    end if;
  elsif not exists (select 1 from vault.secrets where name = 'eta_uptp_password') then
    raise exception 'Enter the ETA password.';
  end if;

  update public.eta_logins
     set username = btrim(p_username), has_password = true, saved_at = now(), saved_by = auth.uid()
   where id = 1;
end;
$$;

revoke all on function public.set_eta_uptp_login(text, text) from public, anon;
grant execute on function public.set_eta_uptp_login(text, text) to authenticated;


-- Remove the login altogether.
create or replace function public.clear_eta_uptp_login()
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
begin
  if not is_super_admin() then
    raise exception 'Only a super admin can change the ETA payroll portal login.' using errcode = '42501';
  end if;
  delete from vault.secrets where name = 'eta_uptp_password';
  update public.eta_logins
     set username = null, has_password = false, saved_at = now(), saved_by = auth.uid()
   where id = 1;
end;
$$;

revoke all on function public.clear_eta_uptp_login() from public, anon;
grant execute on function public.clear_eta_uptp_login() to authenticated;


-- For the edge function only (service role): the user name and password.
create or replace function public.eta_uptp_login_secret()
returns table (username text, password text)
language sql
security definer
set search_path = public, vault
as $$
  select l.username, s.decrypted_secret
    from public.eta_logins l
    left join vault.decrypted_secrets s on s.name = 'eta_uptp_password'
   where l.id = 1;
$$;

revoke all on function public.eta_uptp_login_secret() from public, anon, authenticated;
grant execute on function public.eta_uptp_login_secret() to service_role;
