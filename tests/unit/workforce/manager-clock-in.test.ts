/**
 * Slice MC.1: manager clock-in. The link specs' roles and areas, the refusal sentences, My time's
 * clock specs (the linked record comes from the caller's own membership, never from input; a
 * custom role hiding every area still clocks in), the sidebar's My time item and the page rules.
 * The database repeats every rule (tests/rls/manager-clock-in.test.ts).
 */
import { plainSay } from "@/lib/words";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { accessFromRole } from "@/lib/access";
import { APP_NOTICE } from "@/lib/messages/consent";
import { ALL_MODULES_ON } from "@/lib/modules";
import { MY_TIME_NAV_ITEM, canAccessHref, navForRole, withMyTime } from "@/lib/nav";
import { OWN_PAY_MESSAGE } from "@/lib/payroll/own-pay";
import { PUNCH_ERROR_CODES } from "@/lib/punches/codes";
import type { Role } from "@/lib/roles";
import { runMutation, type MutationContext } from "@/server/identity/mutate";
import {
  MANAGER_CLOCK_LINK_REFUSALS,
  acceptManagerClockLinkSpec,
  cancelManagerClockLinkSpec,
  declineManagerClockLinkSpec,
  linkExpiryDay,
  startManagerClockLinkSpec,
  unlinkManagerClockLinkSpec,
} from "@/server/people/manager-clock-links";
import { releaseRunSpec } from "@/server/payroll/release";
import {
  APP_NOTICE_FIRST_MESSAGE,
  acceptMyNoticeSpec,
  readMyAppNoticeSpec,
  recordMyPunchSpec,
} from "@/server/workforce/my-time";
import type { Database } from "@/types/db";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: vi.fn() }));

const ORG = "a0000000-0000-4000-8000-000000000001";
const WORKER = "b0000000-0000-4000-8000-000000000002";
const OTHER_WORKER = "b0000000-0000-4000-8000-000000000009";
const LINK = "c0000000-0000-4000-8000-000000000003";
const USER = "e0000000-0000-4000-8000-000000000005";

/** A custom role that shows only Invoices (hides People, Roster, Timesheets...). */
const NARROW = accessFromRole("custom", {
  role: { id: "r1", name: "Invoice clerk" },
  packs: ["finance"],
  areas: ["invoices"],
});

interface Fake {
  rpc: ReturnType<typeof vi.fn>;
  membership: { worker_id: string | null; role: string } | null;
  link?: { organisation_id: string } | null;
  /** The worker app notice's latest reading (default: the current version; null: none). */
  appNotice?: string | null;
}

/** A fake client: `rpc` is spied; `from()` answers memberships and manager_clock_links reads. */
function client(fake: Fake): SupabaseClient<Database> {
  const query = (row: unknown) => {
    const q = {
      select: () => q,
      eq: () => q,
      is: () => q,
      order: () => q,
      maybeSingle: async () => ({ data: row, error: null }),
      limit: async () => ({ data: row === null ? [] : [row], error: null }),
    };
    return q;
  };
  return {
    rpc: fake.rpc,
    from: (table: string) =>
      query(
        table === "memberships"
          ? fake.membership
          : table === "worker_consents"
            ? fake.appNotice === undefined
              ? { notice_version: APP_NOTICE.version }
              : fake.appNotice === null
                ? null
                : { notice_version: fake.appNotice }
            : fake.link === undefined
              ? // An accepted link for the membership's record, unless a test says otherwise.
                { id: LINK, organisation_id: ORG }
              : fake.link,
      ),
  } as unknown as SupabaseClient<Database>;
}

function context(who: Role | ReturnType<typeof accessFromRole>, fake: Fake): MutationContext {
  const access = typeof who === "string" ? accessFromRole(who) : who;
  return {
    supabase: client(fake),
    userId: USER,
    organisationId: ORG,
    role: access.kind,
    access,
  };
}

const punch = (workerId = WORKER) => ({
  owner: { organisationId: ORG, workerId },
  client_event_id: "f0000000-0000-4000-8000-000000000006",
  kind: "clock_in" as const,
  payload: {
    site_id: null,
    latitude: 6.45,
    longitude: 3.36,
    accuracy_m: 12,
    outside_reason: null,
    outside_note: null,
    has_selfie: false,
  },
  device_time: Date.UTC(2026, 11, 5, 8),
  timing: { sent_device_time: Date.UTC(2026, 11, 5, 8), elapsed_since_event_ms: 0 },
});

describe("manager clock-in links (slice MC.1)", () => {
  it("lets owner, super admin, admin and HR start and cancel, and nobody else", async () => {
    for (const role of ["owner", "super_admin", "admin", "hr"] as const) {
      const rpc = vi
        .fn()
        .mockResolvedValue({
          data: { link_id: LINK, expires_at: "2026-12-19T08:00:00Z" },
          error: null,
        });
      const result = await runMutation(
        context(role, { rpc, membership: null }),
        startManagerClockLinkSpec,
        {
          workerId: WORKER,
        },
      );
      expect(result).toEqual({ linkId: LINK, expiresAt: "2026-12-19T08:00:00Z" });
      expect(rpc).toHaveBeenCalledWith("start_manager_clock_link", {
        p_organisation_id: ORG,
        p_worker_id: WORKER,
      });
    }
    for (const role of ["finance", "ops_manager", "line_manager"] as const) {
      const refused = [
        (rpc: ReturnType<typeof vi.fn>) =>
          runMutation(context(role, { rpc, membership: null }), startManagerClockLinkSpec, {
            workerId: WORKER,
          }),
        (rpc: ReturnType<typeof vi.fn>) =>
          runMutation(context(role, { rpc, membership: null }), unlinkManagerClockLinkSpec, {
            workerId: WORKER,
          }),
      ];
      for (const attempt of refused) {
        const rpc = vi.fn();
        await expect(attempt(rpc)).rejects.toMatchObject({ code: "forbidden" });
        expect(rpc).not.toHaveBeenCalled();
      }
      const rpc = vi.fn();
      await expect(
        runMutation(context(role, { rpc, membership: null }), cancelManagerClockLinkSpec, {
          linkId: LINK,
        }),
      ).rejects.toMatchObject({ code: "forbidden" });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("lets only an owner or super admin unlink", async () => {
    for (const role of ["owner", "super_admin"] as const) {
      const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
      await runMutation(context(role, { rpc, membership: null }), unlinkManagerClockLinkSpec, {
        workerId: WORKER,
      });
      expect(rpc).toHaveBeenCalledWith("unlink_manager_clock_link", {
        p_organisation_id: ORG,
        p_worker_id: WORKER,
      });
    }
    for (const role of ["admin", "hr"] as const) {
      const rpc = vi.fn();
      await expect(
        runMutation(context(role, { rpc, membership: null }), unlinkManagerClockLinkSpec, {
          workerId: WORKER,
        }),
      ).rejects.toMatchObject({ code: "forbidden" });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("refuses a start by a custom role that hides People", async () => {
    const hrHidden = accessFromRole("custom", {
      role: { id: "r2", name: "HR without People" },
      packs: ["hr"],
      areas: ["leave"],
    });
    const rpc = vi.fn();
    await expect(
      runMutation(context(hrHidden, { rpc, membership: null }), startManagerClockLinkSpec, {
        workerId: WORKER,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lets any manager accept or decline their own link, whatever areas their role shows", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({
        data: { link_id: LINK, organisation_id: ORG, worker_id: WORKER },
        error: null,
      });
    const result = await runMutation(
      context(NARROW, { rpc, membership: null }),
      acceptManagerClockLinkSpec,
      {
        linkId: LINK,
      },
    );
    expect(result).toEqual({ organisationId: ORG, workerId: WORKER });
    expect(rpc).toHaveBeenCalledWith("accept_manager_clock_link", { p_link_id: LINK });

    const decline = vi.fn().mockResolvedValue({ data: null, error: null });
    await runMutation(
      context("line_manager", { rpc: decline, membership: null, link: { organisation_id: ORG } }),
      declineManagerClockLinkSpec,
      { linkId: LINK },
    );
    expect(decline).toHaveBeenCalledWith("cancel_manager_clock_link", {
      p_organisation_id: ORG,
      p_link_id: LINK,
    });
  });

  it("says each database refusal in plain words, never the database's own", async () => {
    for (const [code, sentence] of Object.entries(MANAGER_CLOCK_LINK_REFUSALS)) {
      const rpc = vi.fn().mockResolvedValue({
        data: null,
        error: { code, message: "raw database text", details: null, hint: null },
      });
      await expect(
        runMutation(context("hr", { rpc, membership: null }), startManagerClockLinkSpec, {
          workerId: WORKER,
        }),
      ).rejects.toMatchObject({
        code: code === "MLMC1" || code === "MLMCE" ? "forbidden" : "invalid",
        message: sentence,
      });
      expect(sentence).not.toMatch(/raw database/);
    }
    expect(Object.keys(MANAGER_CLOCK_LINK_REFUSALS).sort()).toEqual([
      "MLMC1",
      "MLMC2",
      "MLMC3",
      "MLMC4",
      "MLMC5",
      "MLMC6",
      "MLMC7",
      "MLMC8",
      // Review fixes (5 Dec 2026).
      "MLMCA",
      "MLMCB",
      "MLMCC",
      "MLMCD",
      "MLMCE",
      // Re-review fixes (5 Dec 2026).
      "MLMCF",
      // Slice MC.3: the sole owner's one-step link.
      "MLMCG",
      "MLMCH",
      "MLMCI",
      "MLMCJ",
      "MLMCK",
      "MLMCL",
      "MLMCM",
    ]);
  });

  it("refuses a bad id before the database", async () => {
    const rpc = vi.fn();
    await expect(
      runMutation(context("owner", { rpc, membership: null }), startManagerClockLinkSpec, {
        workerId: "not-a-uuid",
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("dates a link's end in Lagos", () => {
    expect(linkExpiryDay("2026-12-19T22:30:00Z")).toBe("19 Dec 2026");
    expect(linkExpiryDay("2026-12-19T23:30:00Z")).toBe("20 Dec 2026");
  });
});

describe("My time clock (slice MC.1)", () => {
  it("records a punch for the caller's linked record only", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        id: "f0000000-0000-4000-8000-000000000007",
        duplicate: false,
        geofence_result: "inside",
        flags: [],
        selfie_wanted: false,
      },
      error: null,
    });
    const result = await runMutation(
      context("hr", { rpc, membership: { worker_id: WORKER, role: "hr" } }),
      recordMyPunchSpec,
      punch(),
    );
    expect(result).toMatchObject({ ok: true, geofence: "inside" });
    expect(rpc).toHaveBeenCalledWith(
      "record_punch",
      expect.objectContaining({ p_expected_organisation_id: ORG, p_expected_worker_id: WORKER }),
    );
  });

  it("waits for the current worker app notice before a clock-in (re-review L-E)", async () => {
    for (const appNotice of [null, "0.9"]) {
      const rpc = vi.fn();
      await expect(
        runMutation(
          context("hr", { rpc, membership: { worker_id: WORKER, role: "hr" }, appNotice }),
          recordMyPunchSpec,
          punch(),
        ),
      ).rejects.toMatchObject({ code: "invalid", message: APP_NOTICE_FIRST_MESSAGE });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("never records under a record the page names but the login isn't linked to", async () => {
    const rpc = vi.fn();
    const result = await runMutation(
      context("hr", { rpc, membership: { worker_id: WORKER, role: "hr" } }),
      recordMyPunchSpec,
      punch(OTHER_WORKER),
    );
    expect(result).toEqual({ ok: false, code: "wrong_session" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a login that isn't linked, and a worker's own login", async () => {
    for (const membership of [
      { worker_id: null, role: "admin" },
      { worker_id: WORKER, role: "worker" },
      null,
    ]) {
      const rpc = vi.fn();
      await expect(
        runMutation(context("admin", { rpc, membership }), recordMyPunchSpec, punch()),
      ).rejects.toMatchObject({ code: "forbidden" });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("refuses a manager's worker record that has no accepted link (security review L2)", async () => {
    const rpc = vi.fn();
    await expect(
      runMutation(
        context("admin", { rpc, membership: { worker_id: WORKER, role: "admin" }, link: null }),
        recordMyPunchSpec,
        punch(),
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      runMutation(
        context("admin", { rpc, membership: { worker_id: WORKER, role: "admin" }, link: null }),
        readMyAppNoticeSpec,
        {},
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("records the worker app notice for the linked record, as the worker app does", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: "d0000000-0000-4000-8000-000000000004", error: null });
    await runMutation(
      context("finance", { rpc, membership: { worker_id: WORKER, role: "finance" } }),
      readMyAppNoticeSpec,
      {},
    );
    expect(rpc).toHaveBeenCalledWith("record_app_notice_reading", {
      p_organisation_id: ORG,
      p_notice_version: APP_NOTICE.version,
    });
  });

  it("releases through the ticked call only when the box is ticked, and explains MLPOA", async () => {
    const batch = "d0000000-0000-4000-8000-000000000007";
    const input = {
      runId: LINK,
      batchId: batch,
      fileSha256: "a".repeat(64),
      uploadedOn: "2026-12-05",
    };
    const rpc = vi.fn().mockResolvedValue({ data: batch, error: null });
    await runMutation(context("finance", { rpc, membership: null }), releaseRunSpec, input);
    expect(rpc.mock.calls[0]?.[0]).toBe("release_payroll_run");
    await runMutation(context("finance", { rpc, membership: null }), releaseRunSpec, {
      ...input,
      ownPayAcknowledged: "on",
    });
    expect(rpc.mock.calls[1]?.[0]).toBe("release_payroll_run_own_pay");
    const refused = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "MLPOA", message: "raw", details: null, hint: null },
    });
    await expect(
      runMutation(context("finance", { rpc: refused, membership: null }), releaseRunSpec, input),
    ).rejects.toMatchObject({ code: "invalid", message: OWN_PAY_MESSAGE });
  });

  it("lets a custom role that hides every area clock in and read its notices", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        id: "f0000000-0000-4000-8000-000000000007",
        duplicate: false,
        geofence_result: "outside",
        flags: ["outside_geofence"],
        selfie_wanted: false,
      },
      error: null,
    });
    const fake = { rpc, membership: { worker_id: WORKER, role: "custom" } };
    await expect(
      runMutation(context(NARROW, fake), recordMyPunchSpec, punch()),
    ).resolves.toMatchObject({
      ok: true,
    });
    const consent = vi.fn().mockResolvedValue({ data: null, error: null });
    await runMutation(
      context(NARROW, { rpc: consent, membership: { worker_id: WORKER, role: "custom" } }),
      acceptMyNoticeSpec,
      { kind: "location" },
    );
    expect(consent).toHaveBeenCalledWith("accept_worker_consent", {
      p_organisation_id: ORG,
      p_kind: "location",
      p_notice_version: "1.1",
    });
  });

  it("maps every refusal code the clock can get to a sentence or the generic one", async () => {
    const { myClockRefusals } = await import("@/app/app/my-time/my-clock");
    for (const code of Object.keys(myClockRefusals(plainSay))) {
      expect(PUNCH_ERROR_CODES).toContain(code);
    }
  });
});

describe("My time in the sidebar and page rules (slice MC.1)", () => {
  it("shows My time after Home only to a linked login with Shifts on", () => {
    const groups = navForRole("hr");
    expect(withMyTime(groups, false)).toBe(groups);
    const linked = withMyTime(groups, true);
    expect(linked[0]?.label).toBeNull();
    expect(linked[1]?.label).toBe("Me");
    expect(linked[1]?.items[0]).toBe(MY_TIME_NAV_ITEM);
    // Slice MC.2: the Me group stays without Shifts (My leave and My pay), but My time goes.
    const off = withMyTime(groups, true, { ...ALL_MODULES_ON, shifts: false });
    expect(off[1]?.items).not.toContain(MY_TIME_NAV_ITEM);
  });

  it("opens My time and the link screen for every manager kind, whatever areas a role shows", () => {
    for (const role of [
      "owner",
      "super_admin",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ] as const) {
      expect(canAccessHref(role, "/app/my-time")).toBe(true);
      expect(canAccessHref(role, "/app/my-time/link")).toBe(true);
    }
    expect(canAccessHref(NARROW, "/app/my-time")).toBe(true);
    expect(canAccessHref(NARROW, "/app/my-time/link")).toBe(true);
    expect(canAccessHref("worker", "/app/my-time")).toBe(false);
  });

  it("keeps My time behind Shifts and the link screen open with it off", () => {
    const off = { ...ALL_MODULES_ON, shifts: false };
    expect(canAccessHref("hr", "/app/my-time", off)).toBe(false);
    expect(canAccessHref("hr", "/app/my-time/link", off)).toBe(true);
  });
});
