-- Slice 8.0 (docs/PHASE_8.md "What 8.0 built"): the Projects role pack (owner decision 1,
-- 10 Dec 2026). A new enum value can't be used in the transaction that adds it, and production
-- applies each file as one transaction, so this file only adds it (as CR.1's
-- 20261204180000_membership_kinds_enum.sql did); 20261211100000_projects_core.sql uses it.
--   projects: runs projects. A pack for custom roles only, never a member's kind.
alter type public.membership_role add value if not exists 'projects';
