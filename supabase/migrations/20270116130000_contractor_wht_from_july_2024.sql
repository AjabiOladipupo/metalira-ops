-- Slice 3.10, the accountant's follow-up answer of 25 Dec 2026: the contractor withholding rates apply from
-- 1 July 2024, not 1 January 2025. Rates are dated versions: earlier ones are added, none is changed.
insert into private.contractor_wht_rates (payee_kind, resident, service, effective_from, effective_to, rate_bps)
select r.payee_kind, r.resident, r.service, date '2024-07-01', date '2024-12-31', r.rate_bps
from private.contractor_wht_rates r where r.effective_from = date '2025-01-01';
