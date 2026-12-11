import { Constants, type Database } from "@/types/db";

/** A membership role, as stored in `public.memberships.role`. */
export type Role = Database["public"]["Enums"]["membership_role"];

/** Every role, in the order of the database enum. */
export const ROLES: readonly Role[] = Constants.public.Enums.membership_role;

/** Roles that use the manager app at /app. Workers use /m; client approvers have no app yet. */
export const MANAGER_ROLES = [
  "owner",
  // Slice CR.1: nothing can make a super admin until CR.2.
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
  // Slice CR.3: a company's own role. What it may do comes from its packs (src/lib/access.ts);
  // as a pack it matches nothing, so a list of roles never admits it by kind.
  "custom",
] as const satisfies readonly Role[];

export type ManagerRole = (typeof MANAGER_ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  hr: "HR",
  finance: "Finance",
  ops_manager: "Operations manager",
  line_manager: "Line manager",
  worker: "Worker",
  client_approver: "Client approver",
  super_admin: "Super admin",
  custom: "Custom role",
  // Slice 8.0: a pack a custom role may hold beside another (runs projects), never a kind.
  projects: "Projects",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function isManagerRole(role: Role): role is ManagerRole {
  return (MANAGER_ROLES as readonly Role[]).includes(role);
}
