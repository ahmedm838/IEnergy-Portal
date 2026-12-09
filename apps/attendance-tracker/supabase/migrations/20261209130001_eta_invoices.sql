-- =====================================================================
-- ETA invoices.
--
-- The e-invoices the Egyptian Tax Authority holds for the company
-- (tax ID 755489675), as listed on invoicing.eta.gov.eg > Documents >
-- Search All Documents. Loaded once from the exported workbook
-- (601 documents up to 9 Dec 2026); after that the ETA Invoices page's
-- "Get latest invoices" button calls the eta-invoices edge function,
-- which asks the ETA API for everything submitted since the last sync
-- and adds or updates rows here.
--
-- Read by whoever Settings > Page access lets open the page (finance to
-- start with, and super admins). Nobody writes from the browser: only
-- the edge function, with the service role, adds or changes rows.
--
-- PDFs are not stored. The page asks the edge function for one, which
-- fetches it from ETA at that moment, so nothing takes database or
-- storage space and every copy is ETA's own current printout.
-- =====================================================================

create table if not exists public.eta_invoices (
  uuid            text        primary key,
  internal_id     text,
  type_name       text,                     -- Invoice, Credit Note, Debit Note...
  type_version    text,
  date_issued     timestamptz,
  date_received   timestamptz,              -- when ETA registered it
  issuer_id       text,
  issuer_name     text,
  receiver_id     text,
  receiver_name   text,
  total           numeric(18,5),            -- EGP, as ETA shows "Total Value"
  net_amount      numeric(18,5),
  total_sales     numeric(18,5),
  total_discount  numeric(18,5),
  status          text,                     -- Valid, Cancelled, Rejected, Invalid, Submitted
  status_note     text,                     -- e.g. 'Valid → Cancelled' from the portal export
  direction       text,                     -- Received / Sent, from the company's side
  public_url      text,
  source          text        not null default 'api',   -- 'import' or 'api'
  synced_at       timestamptz not null default now()
);

comment on table public.eta_invoices is
  'E-invoices from the ETA portal for tax ID 755489675. Written only by the eta-invoices edge function (and the first import); read by accounts allowed the eta-invoices page.';

create index if not exists eta_invoices_received_idx on public.eta_invoices (date_received desc);
create index if not exists eta_invoices_issuer_idx   on public.eta_invoices (issuer_id);

alter table public.eta_invoices enable row level security;

drop policy if exists eta_invoices_read on public.eta_invoices;
create policy eta_invoices_read on public.eta_invoices
  for select to authenticated
  using (can_open_page('eta-invoices'));

grant select on public.eta_invoices to authenticated;


-- When the last sync ran and how far it reached. One row.
create table if not exists public.eta_sync_state (
  id              integer     primary key default 1 check (id = 1),
  last_synced_at  timestamptz,              -- when the button last finished
  synced_to       timestamptz,              -- ETA submissions are read up to here
  last_added      integer     not null default 0,
  last_updated    integer     not null default 0,
  last_error      text,
  last_by         uuid
);

comment on table public.eta_sync_state is
  'One row: when the ETA Invoices page last fetched from the ETA API, how far it read, and what it found.';

alter table public.eta_sync_state enable row level security;

drop policy if exists eta_sync_state_read on public.eta_sync_state;
create policy eta_sync_state_read on public.eta_sync_state
  for select to authenticated
  using (can_open_page('eta-invoices'));

grant select on public.eta_sync_state to authenticated;

insert into public.eta_sync_state (id) values (1) on conflict (id) do nothing;


-- Page access: finance (and super admins), like Bank forms.
insert into page_access (page, role, allowed) values
  ('eta-invoices', 'user',    false),
  ('eta-invoices', 'admin',   false),
  ('eta-invoices', 'finance', true)
on conflict (page, role) do nothing;

-- Its tile sits just after Bank forms, before Settings.
insert into page_order (page, position)
select 'eta-invoices', position from page_order where page = 'settings'
on conflict (page) do nothing;
update page_order set position = (select position from page_order where page = 'eta-invoices') + 1
 where page = 'settings'
   and position <= (select position from page_order where page = 'eta-invoices');
