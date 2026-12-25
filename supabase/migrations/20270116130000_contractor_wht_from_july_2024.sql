-- Slice 3.10, the accountant's follow-up answer of 25 Dec 2026: the contractor withholding rates apply from
-- 1 July 2024, not 1 January 2025. Rates are dated versions: earlier ones are added, none is changed.
insert into private.contractor_wht_rates (payee_kind, resident, service, effective_from, effective_to, rate_bps)
select r.payee_kind, r.resident, r.service, date '2024-07-01', date '2024-12-31', r.rate_bps
from private.contractor_wht_rates r where r.effective_from = date '2025-01-01';

alter table public.contractor_payments drop constraint contractor_payments_pay_on_check;
alter table public.contractor_payments add constraint contractor_payments_pay_on_check
  check (pay_on between date '2024-07-01' and date '2100-12-31');

create or replace function private.add_contractor_payment(
  p_organisation_id uuid, p_new_id uuid, p_contractor_id uuid, p_description text, p_service text,
  p_pay_on date, p_gross_kobo bigint, p_vat_kobo bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.contractors_require_preparer(p_organisation_id);
  v_c public.contractors%rowtype;
  v_tax record;
  v_net bigint;
begin
  select * into v_c from public.contractors c
  where c.organisation_id = p_organisation_id and c.id = p_contractor_id and c.archived_at is null;
  if not found then
    raise exception 'That contractor wasn''t found. Reload the page.' using errcode = 'P0002';
  end if;
  if p_gross_kobo is null or p_gross_kobo <= 0 or p_vat_kobo is null or p_vat_kobo < 0
    or p_vat_kobo > p_gross_kobo or p_gross_kobo > 100000000000000 then
    raise exception 'Check the amounts. VAT can''t be more than the amount before VAT.'
      using errcode = '22023';
  end if;
  if p_pay_on is null or p_pay_on < date '2024-07-01' or p_pay_on > current_date + 366 then
    raise exception 'Choose a payment date from 1 July 2024 and within a year ahead.' using errcode = '22023';
  end if;
  perform private.contractors_refuse_numbers(p_description);
  select * into v_tax from private.contractor_tax(
    v_c.kind, v_c.resident, v_c.tin, p_service, p_pay_on, p_gross_kobo);
  v_net := p_gross_kobo + p_vat_kobo - v_tax.wht_kobo;
  insert into public.contractor_payments (id, organisation_id, contractor_id, description, service,
    pay_on, gross_kobo, vat_kobo, wht_rate_bps, wht_kobo, net_kobo, payee_name, payee_tin, authority,
    created_by)
  values (p_new_id, p_organisation_id, v_c.id, btrim(p_description), p_service, p_pay_on,
    p_gross_kobo, p_vat_kobo, v_tax.rate_bps, v_tax.wht_kobo, v_net, v_c.name, v_c.tin,
    private.contractor_authority(v_c.kind, v_c.resident, v_c.residence_state), v_uid);
  return jsonb_build_object('id', p_new_id);
end;
$$;
