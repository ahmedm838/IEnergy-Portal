-- =====================================================================
-- ETA invoices: the invoice's amounts, and its PDF kept on cPanel.
--
-- Amounts: ETA's document search gives only the total, net, sales and
-- discount. The rest of the printout's summary (VAT, withholding tax,
-- extra invoice discount) is in the document itself, which the
-- eta-invoices edge function reads once per invoice ({ action:
-- 'details' }) and writes here. details_at says it has been read.
--
--   total_sales     Total sales
--   total_discount  Total discount
--   net_amount      Total items after discount (sales - discount)
--   vat_amount      Value added tax (T1)
--   wht_amount      Withholding tax (T4), as a positive amount
--   other_taxes     Every other tax type, summed (table tax, stamp...)
--   extra_discount  Extra invoice discount
--   total           Total amount
--
-- Saved PDFs: api/eta-invoice-file.php keeps ETA's printout of each
-- invoice on the cPanel server, beside the employee files and like them
-- above the web root. When it has saved one it calls
-- mark_eta_pdf_saved, which sets pdf_saved_at. If ETA later changes the
-- invoice's status (a cancellation, a rejection) the mark is cleared, so
-- the page saves the new printout again.
-- =====================================================================

alter table public.eta_invoices
  add column if not exists vat_amount     numeric(18,5),
  add column if not exists wht_amount     numeric(18,5),
  add column if not exists other_taxes    numeric(18,5),
  add column if not exists extra_discount numeric(18,5),
  add column if not exists details_at     timestamptz,
  add column if not exists pdf_saved_at   timestamptz,
  add column if not exists pdf_saved_size integer;

comment on column public.eta_invoices.net_amount     is 'Total items after discount: total sales - total discount.';
comment on column public.eta_invoices.vat_amount     is 'Value added tax (ETA tax type T1).';
comment on column public.eta_invoices.wht_amount     is 'Withholding tax (ETA tax type T4), positive; it is taken off the total.';
comment on column public.eta_invoices.other_taxes    is 'All other ETA tax types summed.';
comment on column public.eta_invoices.extra_discount is 'Extra invoice discount (extraDiscountAmount).';
comment on column public.eta_invoices.details_at     is 'When the amounts above were read from the ETA document. Null: not read yet.';
comment on column public.eta_invoices.pdf_saved_at   is 'When the ETA printout was saved on the cPanel server. Null: not saved (or status changed since).';

-- A status change means ETA's printout changed: save it again.
create or replace function public.eta_invoices_status_resave()
returns trigger language plpgsql as $$
begin
  if new.status is distinct from old.status then
    new.pdf_saved_at := null;
    new.pdf_saved_size := null;
  end if;
  return new;
end $$;

drop trigger if exists eta_invoices_status_resave on public.eta_invoices;
create trigger eta_invoices_status_resave
  before update of status on public.eta_invoices
  for each row execute function public.eta_invoices_status_resave();

-- Called by api/eta-invoice-file.php, as the signed-in user, once the
-- PDF is on the server. Only someone who may open the page may mark.
create or replace function public.mark_eta_pdf_saved(p_uuid text, p_size integer)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not can_open_page('eta-invoices') then
    raise exception 'The ETA Invoices page is not open to your role.' using errcode = '42501';
  end if;
  update eta_invoices set pdf_saved_at = now(), pdf_saved_size = p_size where uuid = p_uuid;
  return found;
end $$;

revoke all on function public.mark_eta_pdf_saved(text, integer) from public, anon;
grant execute on function public.mark_eta_pdf_saved(text, integer) to authenticated;
