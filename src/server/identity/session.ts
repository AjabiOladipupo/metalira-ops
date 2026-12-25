import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import { COMPANY_HEADER, companyVerdict } from "@/lib/company-check";
import { getSupabasePublicEnv } from "@/lib/supabase/env";
import { createServerSupabase } from "@/lib/supabase/server";
import { accessFromRole } from "@/lib/access";
import { BRANCH_HOME_PATH } from "@/lib/auth/routes";
import { companyOff } from "@/lib/admin/modules";
import { isRole } from "@/lib/roles";
import type { Database } from "@/types/db";

import {
  ACTIVE_ORG_COOKIE,
  appAccess,
  managerMemberships,
  resolveActiveOrg,
  type ManagerMembership,
  type Membership,
} from "./active-org";
import { claimsUser } from "./claims";
import { redirectIfCodeOwed } from "./two-step";

export interface SessionUser {
  id: string;
  email: string;
  fullName: string | null;
}

export interface Session {
  user: SessionUser;
  /** Every membership of the signed-in user, in any role. */
  memberships: Membership[];
  /** Manager memberships only: what the organisation switcher lists. */
  managerMemberships: ManagerMembership[];
  /** The organisation the manager is working in, or null when they manage none. */
  active: ManagerMembership | null;
  /** The request was made on a page of another company (slice 13.15): `active` is null. */
  madeForAnotherCompany?: true;
  /**
   * Slice 4.3b: the company where they are limited to branches. They have no membership above and
   * no active company, so every page, action and route that needs one refuses them; only the pages
   * under /branch read this.
   */
  branch?: { organisationId: string; organisationName: string };
}

function supabaseConfigured(): boolean {
  try {
    getSupabasePublicEnv();
    return true;
  } catch {
    return false;
  }
}

/**
 * The signed-in user's memberships, read under RLS and filtered to their own rows, with what each
 * lets them do: their packs and, for a custom role, the role's id and name (slice CR.3), areas
 * (CR.4) and Lira switch (CR.5).
 */
export async function loadMemberships(
  supabase: SupabaseClient<Database>,
  userId: string,
  /** Called when a row's company can't be read: a manager limited to branches (slice 4.3b). */
  onHidden?: () => void,
): Promise<Membership[]> {
  const { data, error } = await supabase
    .from("memberships")
    .select(
      "organisation_id, role, packs, custom_role_id, worker_id, organisations ( name, billing_enabled, projects_enabled, revenue_enabled, costs_enabled, stores_enabled, payroll_enabled, modules_locked )",
    )
    .eq("user_id", userId);
  if (error) throw new Error(`Could not load memberships: ${error.message}`);
  if ((data ?? []).some((row) => !row.organisations)) onHidden?.();

  // Custom role names, read under RLS (the company's managers read its roles).
  const customIds = [
    ...new Set((data ?? []).flatMap((row) => (row.custom_role_id ? [row.custom_role_id] : []))),
  ];
  const names = new Map<string, { name: string; areas: string[]; liraEnabled: boolean }>();
  if (customIds.length > 0) {
    const roles = await supabase
      .from("custom_roles")
      .select("id, name, areas, lira_enabled")
      .in("id", customIds);
    if (roles.error) throw new Error(`Could not load roles: ${roles.error.message}`);
    for (const r of roles.data ?? [])
      names.set(r.id, { name: r.name, areas: r.areas, liraEnabled: r.lira_enabled });
  }

  // Slice MC.1 (security review L2): a manager login's worker record counts only with an accepted
  // clock-in link for exactly that record (the database's private.membership_may_clock agrees).
  const managerRecords = (data ?? []).flatMap((row) =>
    row.organisations && row.role !== "worker" && row.worker_id ? [row.worker_id] : [],
  );
  const accepted = new Set<string>();
  if (managerRecords.length > 0) {
    const links = await supabase
      .from("manager_clock_links")
      .select("organisation_id, worker_id")
      .eq("manager_user_id", userId)
      .eq("status", "accepted")
      .in("worker_id", managerRecords);
    if (links.error) throw new Error(`Could not load clock-in links: ${links.error.message}`);
    for (const l of links.data ?? []) accepted.add(`${l.organisation_id}:${l.worker_id}`);
  }

  return (data ?? []).flatMap((row) => {
    if (!isRole(row.role) || !row.organisations) return [];
    const packs = (row.packs ?? []).filter(isRole);
    const custom = row.custom_role_id ? names.get(row.custom_role_id) : undefined;
    // Slices AP.3 and 12.0: the areas the company has switched off hide for everyone in it.
    const off = companyOff(row.organisations);
    const access =
      // eslint-disable-next-line no-restricted-syntax -- the row's kind says where its packs come from
      row.role === "custom"
        ? accessFromRole(
            "custom",
            row.custom_role_id && custom
              ? {
                  role: { id: row.custom_role_id, name: custom.name },
                  packs,
                  // CR.4: the parts of the app the role shows.
                  areas: custom.areas,
                  // CR.5: whether the role may ask Lira.
                  liraEnabled: custom.liraEnabled,
                }
              : undefined,
            off,
          )
        : // A built-in kind's packs are fixed (the database's memberships_packs gives the same).
          accessFromRole(row.role, undefined, off);
    // Slice MC.1: a manager login linked to their own employee record (an accepted link row)
    // clocks in from My time. Left out otherwise.
    const linked =
      row.role !== "worker" &&
      row.worker_id !== null &&
      accepted.has(`${row.organisation_id}:${row.worker_id}`)
        ? row.worker_id
        : null;
    return [
      {
        organisationId: row.organisation_id,
        organisationName: row.organisations.name,
        role: row.role,
        access,
        ...(linked ? { linkedWorkerId: linked } : {}),
      },
    ];
  });
}

/** The company where the signed-in person is limited to branches (slice 4.3b), if any. */
async function loadBranch(supabase: SupabaseClient<Database>): Promise<Session["branch"]> {
  const { data, error } = await supabase.rpc("my_branch_companies");
  if (error) throw new Error(`Could not load branches: ${error.message}`);
  const row = data?.[0];
  return row
    ? { organisationId: row.organisation_id, organisationName: row.organisation_name }
    : undefined;
}

/**
 * The session of `userId`: their memberships, profile name and active organisation, read under
 * RLS with the caller's own client. Shared by the verified and the page lookups below.
 */
async function loadSession(
  supabase: SupabaseClient<Database>,
  user: { id: string; email: string },
): Promise<Session> {
  const cookieStore = await cookies();
  let hidden = false;
  const [memberships, profile] = await Promise.all([
    loadMemberships(supabase, user.id, () => {
      hidden = true;
    }),
    supabase.from("profiles").select("full_name").eq("user_id", user.id).maybeSingle(),
  ]);

  // Asked only when a company can't be read, so nobody else pays for the call.
  const branch = hidden ? await loadBranch(supabase) : undefined;
  return {
    ...(branch ? { branch } : {}),
    user: { id: user.id, email: user.email, fullName: profile.data?.full_name ?? null },
    memberships,
    managerMemberships: managerMemberships(memberships),
    active: resolveActiveOrg(cookieStore.get(ACTIVE_ORG_COOKIE)?.value, memberships),
  };
}

/**
 * The signed-in user, their memberships and the active organisation, or null when signed out.
 * Read once per request (React cache). The user comes from `auth.getUser()`, which asks the
 * Auth server, so a revoked session is not trusted here even if its JWT has not expired.
 * Every Server Action, Route Handler and write uses this one.
 *
 * Slice 13.15: a request that says it was made for another company than the active one gets no
 * active company (`madeForAnotherCompany`), so nothing is saved, whichever action it is: each
 * already refuses someone with none. This is the check that decides; the page's note is a help.
 *
 * Reads cookies: call it inside a <Suspense> boundary, a Server Function or a Route Handler.
 */
export const getSession = cache(async (): Promise<Session | null> => {
  // Request-time only: never part of a prerender or a runtime prefetch, where the Supabase
  // client's clock reads (Date.now) are not allowed. This also keeps a build without Supabase
  // settings from ever reaching the env check.
  await connection();
  await cookies();
  if (!supabaseConfigured()) return null;

  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  const session = await loadSession(supabase, { id: data.user.id, email: data.user.email ?? "" });
  const madeFor = (await headers()).get(COMPANY_HEADER);
  if (companyVerdict(madeFor, session.active?.organisationId) === "differs") {
    return { ...session, active: null, madeForAnotherCompany: true };
  }
  return session;
});

/**
 * The session for rendering a page, layout or shell slot. The user comes from
 * `auth.getClaims()`, which checks the access token's signature locally (asymmetric keys), so a
 * page skips one call to the Auth server. Memberships and roles are still read live under RLS,
 * so a removed membership or a changed role takes effect at once. Never use it for a write: it
 * is a separate cache entry from getSession, so an action never sees this weaker result.
 */
export const getPageSession = cache(async (): Promise<Session | null> => {
  await connection();
  await cookies();
  if (!supabaseConfigured()) return null;

  const supabase = await createServerSupabase();
  const user = await claimsUser(supabase);
  if (!user) return null;
  return loadSession(supabase, user);
});

/** The session, or a redirect to sign-in. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  return session;
}

/**
 * Gate for a manager-app page (render only: it reads getPageSession). Redirects unless the
 * signed-in user manages an organisation and their role there may open `href` (the owner's
 * role-to-nav decision in src/lib/nav.ts). Server Actions check with getSession instead.
 */
export async function requireAppAccess(
  href: string,
): Promise<Session & { active: ManagerMembership }> {
  const session = await getPageSession();
  // Slice 2.6a: a session that owes a two-step code reads nothing, so it looks like someone with no company:
  // ask for the code instead.
  if (session && !session.active) await redirectIfCodeOwed(href);
  // Slice 4.3b: a manager limited to branches has their own pages, and no other.
  if (session?.branch) redirect(BRANCH_HOME_PATH);
  const access = appAccess(
    session !== null,
    session?.active ?? null,
    session?.memberships ?? [],
    href,
  );
  if (access.type === "redirect") redirect(access.to);
  return { ...(session as Session), active: access.active };
}
