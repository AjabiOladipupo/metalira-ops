-- Slice CR.1 (docs/ROLES.md): two new member kinds. A new enum value can't be used in the
-- transaction that adds it, and production applies each file as one transaction, so this file
-- only adds them; 20261204180100_membership_packs.sql uses them.
--   super_admin: does everything an owner does except the owner-only list (CR.2).
--   custom: a company's own role, its packs in public.custom_roles (CR.3).
alter type public.membership_role add value if not exists 'super_admin';
alter type public.membership_role add value if not exists 'custom';
