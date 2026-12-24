/**
 * FP.3, second-pass reviews: the "approved" email sweep for a held change (solo, or approved with
 * a new member, owner decision of 3 Dec 2026). The change is not in force until its email went
 * (security review M2), so the sweep marks it only after an owner's cancel-link email was
 * accepted: never on bad input, never after giving up, never after the hold. Owners of a change
 * with a new member get the cancel link; finance users get the approved email with the 7-day date.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const { state, sendSolo, sendApproved, issueLink } = vi.hoisted(() => ({
  state: {
    accounts: [] as Record<string, unknown>[],
    owners: [] as string[],
    approvers: [] as string[],
    updates: [] as { patch: unknown; filters: [string, unknown][] }[],
    users: {} as Record<string, { email: string | null; email_confirmed_at: string | null }>,
  },
  sendSolo: vi.fn(),
  sendApproved: vi.fn(),
  issueLink: vi.fn(),
}));

vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc() {
      return Promise.resolve({ data: [], error: null });
    },
    from(table: string) {
      const filters: [string, unknown][] = [];
      let patch: unknown = null;
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "order", "limit", "is", "not"]) builder[name] = () => builder;
      builder.eq = (column: string, value: unknown) => {
        filters.push([column, value]);
        return builder;
      };
      builder.in = (column: string, value: unknown) => {
        filters.push([column, value]);
        return builder;
      };
      // Approvers are chosen by the packs they hold (CR.3).
      builder.overlaps = (column: string, value: unknown) => {
        filters.push([column, value]);
        return builder;
      };
      builder.update = (value: unknown) => {
        patch = value;
        return builder;
      };
      builder.then = (resolve: (value: unknown) => unknown) => {
        if (patch !== null) {
          state.updates.push({ patch, filters });
          return Promise.resolve({ error: null }).then(resolve);
        }
        if (table === "memberships") {
          const role = filters.find(([c]) => c === "role")?.[1];
          const ids = role === "owner" ? state.owners : state.approvers;
          // Owners hold the owner pack; the other approvers are Finance an owner confirmed.
          const rows = ids.map((user_id) => ({
            user_id,
            packs: state.owners.includes(user_id) ? ["owner"] : ["finance"],
            payroll_approver_confirmed_at: "2026-11-01T09:00:00+00:00",
          }));
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        }
        const statuses = filters.find(([c]) => c === "status")?.[1] as string[] | undefined;
        const rows = state.accounts.filter((a) => statuses?.includes(a.status as string));
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      };
      return builder;
    },
    auth: {
      admin: {
        getUserById: (id: string) => Promise.resolve({ data: { user: state.users[id] ?? null } }),
      },
    },
  }),
}));

vi.mock("@/server/email/company-bank", () => ({
  sendCompanyBankAppliedEmail: vi.fn(),
  sendCompanyBankApprovedEmail: sendApproved,
  sendCompanyBankRequestedEmail: vi.fn(),
  sendCompanyBankSoloEmail: sendSolo,
  sendCompanyBankSoloReminderEmail: vi.fn(),
  sendCompanyBankApproverLeftEmail: vi.fn(),
}));

vi.mock("@/server/billing/solo-bank-change", () => ({
  issueSoloCancelLink: issueLink,
}));

import { sendCompanyBankNotices } from "@/server/billing/company-bank-notices";
import { renderEmail } from "@/server/email/render";
import {
  CompanyBankApprovedEmail,
  CompanyBankSoloEmail,
  companyBankApprovedSubject,
} from "@/server/email/templates/company-bank";

const ORG = "a0000000-0000-4000-8000-000000000001";
const ACCOUNT = "c0000000-0000-4000-8000-000000000003";
const OWNER = "d0000000-0000-4000-8000-000000000004";
const FINANCE = "e0000000-0000-4000-8000-000000000006";
const HOUR = 3_600_000;

function held(over: Record<string, unknown> = {}) {
  return {
    id: ACCOUNT,
    organisation_id: ORG,
    requested_by: OWNER,
    status: "approved",
    solo_change: true,
    new_approver_hold: false,
    bank_name: "GTBank",
    bank_account_last4: "2222",
    created_at: new Date(Date.now() - 2 * HOUR).toISOString(),
    decided_at: new Date(Date.now() - HOUR).toISOString(),
    applies_after: new Date(Date.now() + 160 * HOUR).toISOString(),
    activated_at: null,
    organisations: { name: "Solo Ltd" },
    ...over,
  };
}

const marked = () =>
  state.updates.filter((u) => JSON.stringify(u.patch).includes("approved_notified_at"));

beforeEach(() => {
  state.accounts = [];
  state.owners = [OWNER];
  state.approvers = [OWNER, FINANCE];
  state.updates = [];
  state.users = {
    [OWNER]: { email: "o@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
    [FINANCE]: { email: "f@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
  };
  sendSolo.mockReset().mockResolvedValue({ id: "s" });
  sendApproved.mockReset().mockResolvedValue({ id: "a" });
  issueLink.mockReset().mockResolvedValue("https://ops.example.test/bank-change/cancel/t");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("a held change's email", () => {
  it("is marked once the owner's cancel-link email went", async () => {
    state.accounts = [held()];
    state.approvers = [OWNER];
    await sendCompanyBankNotices(ORG);
    expect(sendSolo).toHaveBeenCalledTimes(1);
    expect(marked()).toHaveLength(1);
  });

  it("is never marked on bad input (security review M2)", async () => {
    state.accounts = [held()];
    state.approvers = [OWNER];
    sendSolo.mockRejectedValueOnce(new z.ZodError([]));
    await sendCompanyBankNotices(ORG);
    expect(marked()).toHaveLength(0);
  });

  it("is never given up on, however long it has failed", async () => {
    state.accounts = [
      held({
        created_at: new Date(Date.now() - 20 * 24 * HOUR).toISOString(),
        decided_at: new Date(Date.now() - 10 * 24 * HOUR).toISOString(),
        applies_after: new Date(Date.now() + 48 * HOUR).toISOString(),
      }),
    ];
    state.approvers = [OWNER];
    sendSolo.mockRejectedValueOnce(new Error("resend down"));
    await sendCompanyBankNotices(ORG);
    expect(sendSolo).toHaveBeenCalledTimes(1);
    expect(marked()).toHaveLength(0);
  });

  it("isn't sent or marked once the hold has ended", async () => {
    state.accounts = [held({ applies_after: new Date(Date.now() - HOUR).toISOString() })];
    await sendCompanyBankNotices(ORG);
    expect(sendSolo).not.toHaveBeenCalled();
    expect(marked()).toHaveLength(0);
  });

  it("isn't sent with less than a day of the hold left (security re-review L-2)", async () => {
    state.accounts = [held({ applies_after: new Date(Date.now() + 23 * HOUR).toISOString() })];
    state.approvers = [OWNER];
    await sendCompanyBankNotices(ORG);
    expect(sendSolo).not.toHaveBeenCalled();
    expect(marked()).toHaveLength(0);
  });

  it("is sent with just over a day left", async () => {
    state.accounts = [held({ applies_after: new Date(Date.now() + 25 * HOUR).toISOString() })];
    state.approvers = [OWNER];
    await sendCompanyBankNotices(ORG);
    expect(sendSolo).toHaveBeenCalledTimes(1);
    expect(marked()).toHaveLength(1);
  });

  it("with a new member: owners get the cancel link, finance the 7-day approved email", async () => {
    state.accounts = [held({ solo_change: false, new_approver_hold: true })];
    await sendCompanyBankNotices(ORG);
    expect(sendSolo).toHaveBeenCalledTimes(1);
    expect(sendSolo.mock.calls[0]![0]).toMatchObject({
      recipientId: OWNER,
      newMember: true,
      cancelUrl: "https://ops.example.test/bank-change/cancel/t",
    });
    expect(issueLink).toHaveBeenCalledWith(expect.anything(), ACCOUNT, OWNER);
    expect(sendApproved).toHaveBeenCalledTimes(1);
    expect(sendApproved.mock.calls[0]![0]).toMatchObject({ recipientId: FINANCE, newMember: true });
    expect(marked()).toHaveLength(1);
  });

  it("with a new member: not marked when only finance's email went", async () => {
    state.accounts = [held({ solo_change: false, new_approver_hold: true })];
    sendSolo.mockRejectedValueOnce(new Error("resend down"));
    await sendCompanyBankNotices(ORG);
    expect(sendApproved).toHaveBeenCalledTimes(1);
    expect(marked()).toHaveLength(0);
  });
});

describe("the emails for a change with a new member", () => {
  const common = {
    organisationName: "Adebayo Ltd",
    bankName: "Access",
    last4: "2222",
    appliesAt: "10 Dec 2026, 10:00",
    appUrl: "https://ops.example.test",
  };

  it("tells owners why it waits 7 days, with the cancel link", async () => {
    const { html, text } = await renderEmail(
      <CompanyBankSoloEmail
        {...common}
        cancelUrl="https://ops.example.test/bank-change/cancel/t"
        newMember
      />,
    );
    expect(text).toContain("someone new asked for it or approved it");
    expect(text).not.toContain("on your own as the only approver");
    expect(html).toContain("https://ops.example.test/bank-change/cancel/t");
  });

  it("tells finance users it takes effect 7 days after approval", async () => {
    const { text } = await renderEmail(<CompanyBankApprovedEmail {...common} newMember />);
    expect(text).toContain("7 days after approval");
    expect(text).not.toContain("72 hours");
    expect(companyBankApprovedSubject("2222", true)).toBe(
      "New collection account ending 2222 approved: in use in 7 days",
    );
    expect(companyBankApprovedSubject("2222")).toBe(
      "New collection account ending 2222 approved: in use in 72 hours",
    );
  });
});
