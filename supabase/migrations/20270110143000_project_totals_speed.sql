-- Slice 12.8b: project_totals and project_budget stay quick for a company the database has no statistics
-- for: a new one, one that just imported or paid a lot, or one that is small beside the others.
--
-- For such a company the planner expects 1 row from each table and joins them row by row, reading every
-- day for every payslip for every paid day: 6 seconds for 9 workers and 8 pay cycles, 24 for 40 workers,
-- past the 8-second limit. Joined by hash instead it takes under 0.3 seconds, with statistics or without.
-- This only says how rows are matched, never which: the figures are the same.
alter function private.payslip_paid_days(uuid, date) set enable_nestloop = off;
alter function private.project_totals(uuid) set enable_nestloop = off;
alter function private.project_budget(uuid, uuid, date) set enable_nestloop = off;
