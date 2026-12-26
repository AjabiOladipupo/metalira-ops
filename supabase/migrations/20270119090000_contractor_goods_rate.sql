-- Contractor payments: supply of goods gets its own rate (the accountant's answer, 26 Dec 2026; owner:
-- "Yes, give goods its own rate choice and put it live"). Goods or materials supplied by someone other
-- than the manufacturer: 2% for a resident, no withholding for a non-resident, companies and individuals
-- alike. Until now they sat under 'other' (2% / 5%). Payments already entered keep their service and
-- stored rate; no rate row is changed.
alter table private.contractor_wht_rates drop constraint contractor_wht_rates_service_check;
alter table private.contractor_wht_rates add constraint contractor_wht_rates_service_check
  check (service in ('professional', 'other', 'goods'));
alter table public.contractor_payments drop constraint contractor_payments_service_check;
alter table public.contractor_payments add constraint contractor_payments_service_check
  check (service in ('professional', 'other', 'goods'));

-- Doubled without a TIN by private.contractor_tax, so 0 stays 0.
insert into private.contractor_wht_rates (payee_kind, resident, service, effective_from, rate_bps)
select k.kind, r.resident, 'goods', date '2024-07-01', case when r.resident then 200 else 0 end
from (values ('individual'), ('company')) k (kind),
  (values (true), (false)) r (resident);
