/**
 * Slice 0.4 against the local stack with real JWTs: what the session layer reads, the
 * sign-up organisation step and the audited mutation helper.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { accessFromRole } from "@/lib/access";
import { resolveActiveOrg } from "@/server/identity/active-org";
import { runMutation } from "@/server/identity/mutate";
import { loadMemberships } from "@/server/identity/session";
import { ensureOrganisationForNewUser } from "@/server/identity/sign-up";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  markPasswordTrusted,
  type Client,
  type TenantUser,
} from "./helpers/supabase";

let admin: Client;
let alpha: TenantUser;
let beta: TenantUser;

async function addMember(orgId: string, userId: string, role: "line_manager" | "worker" | "hr") {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: userId, role });
  expect(error).toBeNull();
}

beforeAll(async () => {
  admin = adminClient();
  alpha = await createTenantUser("s-alpha", `Alpha Guards ${randomUUID().slice(0, 6)}`);
  beta = await createTenantUser("s-beta", `Beta Clean ${randomUUID().slice(0, 6)}`);
});

describe("loadMemberships", () => {
  it("lists only the signed-in user's own memberships, even for an owner who can read co-members", async () => {
    const colleague = await createTestUser("s-colleague");
    await addMember(alpha.orgId, colleague.id, "hr");

    // RLS lets the owner read every membership in the organisation...
    const { data: visible } = await alpha.client
      .from("memberships")
      .select("user_id")
      .eq("organisation_id", alpha.orgId);
    expect(visible?.map((m) => m.user_id).sort()).toEqual([alpha.id, colleague.id].sort());

    // ...but the session only uses the owner's own rows.
    const mine = await loadMemberships(alpha.client, alpha.id);
    expect(mine).toEqual([
      {
        organisationId: alpha.orgId,
        organisationName: expect.stringMatching(/^Alpha Guards/),
        role: "owner",
        access: accessFromRole("owner"),
      },
    ]);
  });

  it("reads a custom role's name and packs for its holder (CR.3)", async () => {
    const holder = await createTestUser("s-custom");
    await addMember(alpha.orgId, holder.id, "line_manager");
    const { data: roleId, error } = await alpha.client.rpc("create_custom_role", {
      p_organisation_id: alpha.orgId,
      p_name: `Site lead ${randomUUID().slice(0, 8)}`,
      p_packs: ["line_manager", "ops_manager"],
    });
    expect(error).toBeNull();
    const { data: row } = await alpha.client
      .from("memberships")
      .select("id")
      .eq("organisation_id", alpha.orgId)
      .eq("user_id", holder.id)
      .single();
    const changed = await alpha.client.rpc("change_member_role", {
      p_organisation_id: alpha.orgId,
      p_membership_id: row!.id,
      p_role: "custom",
      p_custom_role_id: roleId!,
    });
    expect(changed.error).toBeNull();

    const [mine] = await loadMemberships(holder.client, holder.id);
    expect(mine?.role).toBe("custom");
    expect(mine?.access?.customRole?.id).toBe(roleId);
    expect(mine?.access?.label).toMatch(/^Site lead /);
    expect([...(mine?.access?.packs ?? [])].sort()).toEqual(["line_manager", "ops_manager"]);
    // The app opens for it, with its packs.
    expect(resolveActiveOrg(undefined, mine ? [mine] : [])?.access.packs.has("ops_manager")).toBe(
      true,
    );
  });

  it("never returns another organisation's rows, even when asked for another user", async () => {
    const theirs = await loadMemberships(alpha.client, beta.id);
    expect(theirs).toEqual([]);
  });

  it("lists every organisation of a user in two, and the switcher defaults by name", async () => {
    const multi = await createTenantUser("s-multi", `Zulu Facility ${randomUUID().slice(0, 6)}`);
    await addMember(alpha.orgId, multi.id, "line_manager");
    await addMember(beta.orgId, multi.id, "worker");

    const memberships = await loadMemberships(multi.client, multi.id);
    expect(memberships.map((m) => [m.organisationId, m.role]).sort()).toEqual(
      [
        [multi.orgId, "owner"],
        [alpha.orgId, "line_manager"],
        [beta.orgId, "worker"],
      ].sort(),
    );

    // Alpha sorts before Zulu; the worker membership in Beta is never a manager choice.
    expect(resolveActiveOrg(undefined, memberships)?.organisationId).toBe(alpha.orgId);
    expect(resolveActiveOrg(multi.orgId, memberships)?.organisationId).toBe(multi.orgId);
    expect(resolveActiveOrg(beta.orgId, memberships)?.organisationId).toBe(alpha.orgId);
  });
});

describe("ensureOrganisationForNewUser", () => {
  async function newOwner(companyName: unknown, { trusted = true } = {}) {
    const email = `rls-signup-${randomUUID()}@example.test`;
    const password = `${randomBytes(18).toString("base64url")}a1`;
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: "Ada Okafor", company_name: companyName },
    });
    expect(created.error).toBeNull();
    // Slice 1.13: the company is created only for an account whose password is trusted.
    if (trusted) await markPasswordTrusted(created.data.user!.id);
    const client = anonClient();
    const signIn = await client.auth.signInWithPassword({ email, password });
    expect(signIn.error).toBeNull();
    return { client, user: signIn.data.user! };
  }

  it("creates nothing from metadata while the account's password isn't trusted", async () => {
    // Someone signed the address up with their own company name before it was confirmed.
    const { client, user } = await newOwner(`Attacker Holdings ${randomUUID().slice(0, 6)}`, {
      trusted: false,
    });
    expect(await ensureOrganisationForNewUser(client, user)).toBeNull();
    const { count } = await admin
      .from("memberships")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id);
    expect(count).toBe(0);
  });

  it("creates one organisation with the user as owner, audited, and only once", async () => {
    const name = `Gamma Staffing ${randomUUID().slice(0, 6)}`;
    const { client, user } = await newOwner(name);

    const created = await ensureOrganisationForNewUser(client, user);
    expect(created?.organisationName).toBe(name);
    const orgId = created!.organisationId;

    const { data: members } = await admin
      .from("memberships")
      .select("user_id, role")
      .eq("organisation_id", orgId);
    expect(members).toEqual([{ user_id: user.id, role: "owner" }]);

    const { data: audit } = await admin
      .from("audit_log")
      .select("action, actor_id")
      .eq("organisation_id", orgId)
      .order("action");
    expect(audit).toEqual([
      // Slice 9.4: every new company gets its 30-day trial.
      { action: "company_subscriptions.insert", actor_id: user.id },
      // Slice L2.17: every new company gets the six incident kinds.
      ...Array.from({ length: 6 }, () => ({ action: "incident_kinds.insert", actor_id: user.id })),
      { action: "memberships.insert", actor_id: user.id },
      { action: "organisations.insert", actor_id: user.id },
      // Slice 6.11: every new company gets its Head office site.
      { action: "sites.insert", actor_id: user.id },
    ]);

    // The pending name is cleared, and a second call (another sign-in) creates nothing.
    const { data: after } = await client.auth.getUser();
    expect(after.user?.user_metadata.company_name ?? null).toBeNull();
    expect(await ensureOrganisationForNewUser(client, after.user!)).toBeNull();
    expect(await ensureOrganisationForNewUser(client, user)).toBeNull();
    const { count } = await admin
      .from("memberships")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id);
    expect(count).toBe(1);
  });

  it("does nothing without a usable company name", async () => {
    for (const value of [undefined, "", "   ", 42]) {
      const { client, user } = await newOwner(value);
      expect(await ensureOrganisationForNewUser(client, user)).toBeNull();
    }
  });

  it("refuses a company name that is not plain text, as set through the Auth API directly", async () => {
    for (const value of [
      "Your invoice is overdue, pay at evil.example://pay",
      "Pay now at www.evil.example",
      "<b>Acme</b>",
      "Acme\u0007Guards",
    ]) {
      const { client, user } = await newOwner(value);
      expect(await ensureOrganisationForNewUser(client, user)).toBeNull();
      const { count } = await admin
        .from("memberships")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id);
      expect(count).toBe(0);
    }
  });

  it("creates one organisation when two sign-ins race", async () => {
    const { client, user } = await newOwner(`Racing Guards ${randomUUID().slice(0, 6)}`);
    const results = await Promise.all([
      ensureOrganisationForNewUser(client, user),
      ensureOrganisationForNewUser(client, user),
      ensureOrganisationForNewUser(client, user),
    ]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    const { count } = await admin
      .from("memberships")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id);
    expect(count).toBe(1);
  });

  it("does nothing for an unconfirmed user", async () => {
    const { client, user } = await newOwner("Unconfirmed Ltd");
    expect(
      await ensureOrganisationForNewUser(client, { ...user, email_confirmed_at: undefined }),
    ).toBeNull();
  });
});

describe("runMutation with real RLS", () => {
  const renameSpec = {
    area: null,
    schema: z.object({ name: z.string().trim().min(2) }),
    run: async ({
      supabase,
      organisationId,
      data,
    }: {
      supabase: Client;
      organisationId: string;
      data: { name: string };
    }) => {
      const { data: rows, error } = await supabase
        .from("organisations")
        .update({ name: data.name })
        .eq("id", organisationId)
        .select("id");
      if (error) throw error;
      if (!rows?.length) throw new Error("no row updated");
      return rows[0]!;
    },
  };

  it("an owner's change is audited by the trigger, plus the app-level event", async () => {
    const owner = await createTenantUser("s-rename", "Before Rename Ltd");
    const result = await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      {
        ...renameSpec,
        roles: ["owner", "admin"],
        event: ({ result: row }) => ({
          action: "settings.rename_company",
          entity: "organisations",
          entityId: row.id,
          reason: "Trading name changed",
        }),
      },
      { name: "After Rename Ltd" },
    );
    expect(result.id).toBe(owner.orgId);

    const { data: audit } = await admin
      .from("audit_log")
      .select("action, actor_id, before, after, reason")
      .eq("organisation_id", owner.orgId)
      .in("action", ["organisations.update", "settings.rename_company"])
      .order("action");
    expect(audit).toHaveLength(2);
    expect(audit?.[0]).toMatchObject({
      action: "organisations.update",
      actor_id: owner.id,
      before: { name: "Before Rename Ltd" },
      after: { name: "After Rename Ltd" },
    });
    expect(audit?.[1]).toMatchObject({
      action: "settings.rename_company",
      actor_id: owner.id,
      reason: "Trading name changed",
    });
  });

  it("row-level security still refuses a role the helper was wrongly told to allow", async () => {
    const lineManager = await createTestUser("s-line");
    await addMember(alpha.orgId, lineManager.id, "line_manager");
    await expect(
      runMutation(
        {
          supabase: lineManager.client,
          userId: lineManager.id,
          organisationId: alpha.orgId,
          role: "line_manager",
        },
        { ...renameSpec, roles: ["line_manager"] },
        { name: "Hijacked" },
      ),
    ).rejects.toMatchObject({ code: "failed" });

    const { data } = await admin
      .from("organisations")
      .select("name")
      .eq("id", alpha.orgId)
      .single();
    expect(data?.name).toMatch(/^Alpha Guards/);
  });
});
