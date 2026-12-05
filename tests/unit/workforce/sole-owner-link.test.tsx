/**
 * Slice MC.3: the company's only owner links their own login to their own employee record. The
 * spec is owner only (the database also wants one owner, a fresh password sign-in and every MC.1
 * rule; tests/rls/sole-owner-clock-link.test.ts), the refusals are plain sentences (a stale
 * sign-in on the password field), the page's answers are worded, the action is registered and
 * never offered to Lira, and the owners' email says the owner linked their own login.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { accessFromRole } from "@/lib/access";
import type { Role } from "@/lib/roles";
import {
  SOLE_OWNER_LINK_STATES,
  isSoleOwnerOption,
  soleOwnerLinkBlocker,
  soleOwnerRecordLabel,
  soleOwnerSecondPersonWarning,
  type SoleOwnerLinkOption,
} from "@/lib/sole-owner-link";
import { findCapability } from "@/server/capabilities/registry";
import { renderEmail } from "@/server/email/render";
import {
  ManagerClockLinkOwnerEmail,
  managerClockLinkOwnerSubject,
  ownPayItemsSentence,
  soleOwnerSelfLinkSubject,
} from "@/server/email/templates/manager-clock-link";
import { runMutation, type MutationContext } from "@/server/identity/mutate";
import {
  MANAGER_CLOCK_LINK_REFUSALS,
  linkOwnRecordSoleOwnerSpec,
  parseSoleOwnerLinkOption,
  selfLinkWordingFor,
} from "@/server/people/manager-clock-links";
import type { Database } from "@/types/db";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: vi.fn() }));
// Rendering and the first import of the email module are slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const ORG = "a0000000-0000-4000-8000-000000000001";
const WORKER = "b0000000-0000-4000-8000-000000000002";
const LINK = "c0000000-0000-4000-8000-000000000003";
const USER = "e0000000-0000-4000-8000-000000000005";
const EMOJI = /\p{Extended_Pictographic}/u;

function context(role: Role, rpc: ReturnType<typeof vi.fn>): MutationContext {
  return {
    supabase: { rpc } as unknown as SupabaseClient<Database>,
    userId: USER,
    organisationId: ORG,
    role,
    access: accessFromRole(role),
  };
}

describe("the sole owner's one-step link (slice MC.3)", () => {
  it("lets an owner ask, with the record from the input and the company from the session", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { link_id: LINK, organisation_id: ORG, worker_id: WORKER },
      error: null,
    });
    const result = await runMutation(context("owner", rpc), linkOwnRecordSoleOwnerSpec, {
      workerId: WORKER,
    });
    expect(result).toEqual({
      linkId: LINK,
      workerId: WORKER,
      ownPayRates: 0,
      ownOpenAdjustments: 0,
    });
    expect(rpc).toHaveBeenCalledWith("link_own_clock_record_sole_owner", {
      p_organisation_id: ORG,
      p_worker_id: WORKER,
    });
  });

  it("returns the pay items the owner set on the record themselves (money review L1)", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        link_id: LINK,
        organisation_id: ORG,
        worker_id: WORKER,
        own_pay_rates: 2,
        own_open_adjustments: 1,
      },
      error: null,
    });
    const result = await runMutation(context("owner", rpc), linkOwnRecordSoleOwnerSpec, {
      workerId: WORKER,
    });
    expect(result).toMatchObject({ ownPayRates: 2, ownOpenAdjustments: 1 });
  });

  it("refuses every other role before the database is asked", async () => {
    for (const role of [
      "super_admin",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ] as const) {
      const rpc = vi.fn();
      await expect(
        runMutation(context(role, rpc), linkOwnRecordSoleOwnerSpec, { workerId: WORKER }),
      ).rejects.toMatchObject({ code: "forbidden" });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("refuses input that isn't a record id", async () => {
    const rpc = vi.fn();
    await expect(
      runMutation(context("owner", rpc), linkOwnRecordSoleOwnerSpec, { workerId: "mine" }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("words the database's refusals, a stale sign-in on the password field", async () => {
    const attempt = async (code: string) => {
      const rpc = vi.fn().mockResolvedValue({ data: null, error: { code, message: "raw" } });
      return runMutation(context("owner", rpc), linkOwnRecordSoleOwnerSpec, { workerId: WORKER });
    };
    await expect(attempt("MLMCH")).rejects.toMatchObject({
      code: "invalid",
      message: MANAGER_CLOCK_LINK_REFUSALS.MLMCH,
      fieldErrors: { password: MANAGER_CLOCK_LINK_REFUSALS.MLMCH },
    });
    for (const code of [
      "MLMCG",
      "MLMCI",
      "MLMCJ",
      "MLMCK",
      "MLMCL",
      "MLMCM",
      "MLMCD",
      "MLMC2",
      "MLMC3",
      "MLMC4",
      "MLMC5",
      "MLMC7",
      "MLMCB",
    ]) {
      await expect(attempt(code)).rejects.toMatchObject({
        code: "invalid",
        message: MANAGER_CLOCK_LINK_REFUSALS[code],
      });
    }
    await expect(attempt("MLMC1")).rejects.toMatchObject({ code: "forbidden" });
    // Never the database's own words.
    for (const code of ["MLMCG", "MLMCH", "MLMCI", "MLMCJ", "MLMCK", "MLMCL", "MLMCM"]) {
      const sentence = MANAGER_CLOCK_LINK_REFUSALS[code]!;
      expect(sentence).not.toMatch(EMOJI);
      expect(sentence).not.toContain("!");
    }
  });

  it("is registered for owners and never offered to Lira", () => {
    const capability = findCapability("me.link_own_record_sole_owner");
    expect(capability).toBeDefined();
    expect(capability?.agent).toBe(false);
    expect(capability?.roles).toEqual(["owner"]);
    expect(capability?.kind).toBe("write");
  });
});

describe("the page's answers", () => {
  const option = (state: SoleOwnerLinkOption["state"]): SoleOwnerLinkOption => ({
    state,
    workerId: WORKER,
    workerName: "Ada Obi",
    staffId: "MC-0001",
    otherDeciders: 1,
  });

  it("reads the database's answer and refuses anything else", () => {
    expect(
      parseSoleOwnerLinkOption({
        state: "available",
        worker_id: WORKER,
        worker_name: "Ada Obi",
        staff_id: "MC-0001",
        other_deciders: 1,
      }),
    ).toEqual(option("available"));
    expect(parseSoleOwnerLinkOption({ state: "linked" })).toEqual({
      state: "linked",
      workerId: null,
      workerName: null,
      staffId: null,
      otherDeciders: null,
    });
    for (const state of ["approver_left", "cancelled_by_link", "owner_too_new", "several"]) {
      expect(parseSoleOwnerLinkOption({ state })?.state).toBe(state);
    }
    expect(parseSoleOwnerLinkOption({ state: "available", other_deciders: -1 })).toBeNull();
    expect(parseSoleOwnerLinkOption({ state: "open sesame" })).toBeNull();
    expect(parseSoleOwnerLinkOption({ state: "available", worker_id: "x" })).toBeNull();
  });

  it("offers the link only to the company's only owner whose login isn't linked", () => {
    expect(isSoleOwnerOption(option("available"))).toBe(true);
    expect(isSoleOwnerOption(option("recent_recovery"))).toBe(true);
    expect(isSoleOwnerOption(option("other_owners"))).toBe(false);
    expect(isSoleOwnerOption(option("linked"))).toBe(false);
  });

  it("says why it isn't open, in plain sentences, for every state but the open one", () => {
    for (const state of SOLE_OWNER_LINK_STATES) {
      const blocker = soleOwnerLinkBlocker(option(state));
      if (state === "available" || state === "linked" || state === "other_owners") {
        expect(blocker).toBeNull();
      } else {
        expect(blocker).toMatch(/^[A-Z].*\.$/);
        expect(blocker).not.toMatch(EMOJI);
        expect(blocker).not.toContain("!");
      }
    }
    expect(soleOwnerLinkBlocker(option("recent_recovery"))).toContain("14 days");
    expect(soleOwnerLinkBlocker(option("record_new"))).toContain("7 days");
    expect(soleOwnerLinkBlocker(option("approver_left"))).toContain("30 days");
    expect(soleOwnerLinkBlocker(option("cancelled_by_link"))).toContain("30 days");
    expect(soleOwnerLinkBlocker(option("owner_too_new"))).toContain("7 days");
  });

  it("warns, before the password, who decides the owner's pay, days and leave (money review L2)", () => {
    const some = soleOwnerSecondPersonWarning(option("available"));
    expect(some.rule).toContain("can't change your own pay");
    expect(some.rule).toContain("HR user or a super admin");
    expect(some.nobody).toBeNull();
    const none = soleOwnerSecondPersonWarning({ ...option("available"), otherDeciders: 0 });
    expect(none.nobody).toContain("Nobody else in your company is HR or a super admin");
    // Unknown is not "nobody".
    expect(
      soleOwnerSecondPersonWarning({ ...option("available"), otherDeciders: null }).nobody,
    ).toBeNull();
    for (const sentence of [some.rule, none.nobody!]) {
      expect(sentence).not.toMatch(EMOJI);
      expect(sentence).not.toContain("!");
    }
  });

  it("names the record by name and staff ID", () => {
    expect(soleOwnerRecordLabel(option("available"))).toBe("Ada Obi (MC-0001)");
    expect(soleOwnerRecordLabel({ ...option("available"), staffId: null })).toBe("Ada Obi");
    expect(soleOwnerRecordLabel({ ...option("available"), workerName: " " })).toBe(
      "your employee record (MC-0001)",
    );
  });
});

describe("the owners' email", () => {
  const APP_URL = "https://ops.metaliratech.com";
  const props = {
    organisationName: "Coastline Facility Services",
    managerName: "Ada Obi",
    roleLabel: "an owner",
    workerName: "Ada Obi",
    staffId: "MC-0001",
    workerUrl: `${APP_URL}/app/people/${WORKER}`,
    appUrl: APP_URL,
  };

  it("tells the sole owner their own login was linked, and what to do if it wasn't them", async () => {
    const { html, text } = await renderEmail(<ManagerClockLinkOwnerEmail {...props} selfLinked />);
    expect(text).toContain("Your login was linked to your employee record");
    expect(text).toContain("After you typed your password");
    expect(text).toContain("Ada Obi (MC-0001)");
    expect(text).toContain("change your password now");
    expect(html).toContain(`href="${props.workerUrl}"`);
    expect(text).not.toMatch(EMOJI);
    expect(soleOwnerSelfLinkSubject("Coastline Facility Services")).toBe(
      "Your login was linked to your employee record at Coastline Facility Services",
    );
  });

  it("counts the pay items the linked manager set on their own record (money review L1)", async () => {
    const { text } = await renderEmail(
      <ManagerClockLinkOwnerEmail {...props} selfLinked ownPayRates={1} ownOpenAdjustments={2} />,
    );
    expect(text).toContain("You added 1 pay rate and 2 payroll adjustments");
    const other = await renderEmail(<ManagerClockLinkOwnerEmail {...props} ownPayRates={2} />);
    expect(other.text).toContain("They added 2 pay rates to this record themselves");
    expect(ownPayItemsSentence(0, 0, true)).toBeNull();
    const none = await renderEmail(<ManagerClockLinkOwnerEmail {...props} selfLinked />);
    expect(none.text).not.toContain("You added");
  });

  it("uses the self-link wording only for the owner who linked (security review L2)", () => {
    const facts = { self_linked: true, manager_user_id: USER };
    expect(selfLinkWordingFor(facts, USER)).toBe(true);
    expect(selfLinkWordingFor(facts, LINK)).toBe(false);
    expect(selfLinkWordingFor({ self_linked: true }, USER)).toBe(false);
    expect(selfLinkWordingFor({ self_linked: false, manager_user_id: USER }, USER)).toBe(false);
  });

  it("keeps MC.1's wording for a link another owner started", async () => {
    const { text } = await renderEmail(<ManagerClockLinkOwnerEmail {...props} />);
    expect(text).toContain("accepted a link from their login");
    expect(text).not.toContain("After you typed your password");
    expect(managerClockLinkOwnerSubject(null)).toBe("A login with full access now clocks in");
  });
});
