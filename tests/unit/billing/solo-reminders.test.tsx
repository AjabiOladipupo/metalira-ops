/**
 * FP.3: the reminder about 24 hours before a solo change takes effect (owner decision, 3 Dec
 * 2026) and the email to an approver who was removed or demoted (security review H2). The sweeps
 * send once per hold or departure, mark only after every email went, and retry otherwise.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, sendReminder, sendLeft, issueLink } = vi.hoisted(() => ({
  state: {
    rpc: {} as Record<string, { data: unknown; error: unknown }[]>,
    rpcCalls: [] as { name: string; args: unknown }[],
    owners: [] as { user_id: string }[],
    users: {} as Record<string, { email: string | null; email_confirmed_at: string | null }>,
  },
  sendReminder: vi.fn(),
  sendLeft: vi.fn(),
  issueLink: vi.fn(),
}));

vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc(name: string, args: unknown) {
      state.rpcCalls.push({ name, args });
      const queue = state.rpc[name] ?? [];
      return Promise.resolve(queue.shift() ?? { data: null, error: null });
    },
    from() {
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "eq", "in", "overlaps", "not"]) builder[name] = () => builder;
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({
          data: state.owners.map((o) => ({
            packs: ["owner"],
            payroll_approver_confirmed_at: null,
            ...o,
          })),
          error: null,
        }).then(resolve);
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
  sendCompanyBankApprovedEmail: vi.fn(),
  sendCompanyBankRequestedEmail: vi.fn(),
  sendCompanyBankSoloEmail: vi.fn(),
  sendCompanyBankSoloReminderEmail: sendReminder,
  sendCompanyBankApproverLeftEmail: sendLeft,
}));

vi.mock("@/server/billing/solo-bank-change", () => ({
  issueSoloCancelLink: issueLink,
}));

import { sendApproverLeftNotices, sendSoloReminders } from "@/server/billing/company-bank-notices";
import { renderEmail } from "@/server/email/render";
import {
  CompanyBankApproverLeftEmail,
  CompanyBankSoloReminderEmail,
  companyBankApproverLeftSubject,
  companyBankSoloReminderSubject,
} from "@/server/email/templates/company-bank";

const ORG = "a0000000-0000-4000-8000-000000000001";
const ACCOUNT = "c0000000-0000-4000-8000-000000000003";
const OWNER_A = "d0000000-0000-4000-8000-000000000004";
const OWNER_B = "d0000000-0000-4000-8000-000000000005";
const FINANCE = "e0000000-0000-4000-8000-000000000006";
const DEPARTURE = "f0000000-0000-4000-8000-000000000007";
const ENDS = "2026-12-10T09:00:00+00:00";

const dueRow = {
  account_id: ACCOUNT,
  organisation_id: ORG,
  applies_after: ENDS,
  bank_name: "GTBank",
  bank_account_last4: "2222",
  organisation_name: "Solo Ltd",
};

beforeEach(() => {
  state.rpc = {};
  state.rpcCalls = [];
  state.owners = [{ user_id: OWNER_A }, { user_id: OWNER_B }];
  state.users = {
    [OWNER_A]: { email: "a@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
    [OWNER_B]: { email: "b@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
    [FINANCE]: { email: "f@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" },
  };
  sendReminder.mockReset().mockResolvedValue({ id: "x" });
  sendLeft.mockReset().mockResolvedValue({ id: "y" });
  issueLink.mockReset().mockResolvedValue("https://ops.example.test/bank-change/cancel/t");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("the solo reminder sweep", () => {
  it("emails every owner with the cancel link for this hold, then marks the hold once", async () => {
    state.rpc.solo_bank_reminders_due = [{ data: [dueRow], error: null }];
    expect(await sendSoloReminders(ORG)).toBe(2);
    expect(sendReminder).toHaveBeenCalledTimes(2);
    expect(sendReminder.mock.calls[0]![0]).toMatchObject({
      to: "a@example.test",
      recipientId: OWNER_A,
      accountId: ACCOUNT,
      last4: "2222",
      holdEndsAt: ENDS,
      cancelUrl: "https://ops.example.test/bank-change/cancel/t",
    });
    expect(issueLink).toHaveBeenCalledWith(expect.anything(), ACCOUNT, OWNER_A);
    const marks = state.rpcCalls.filter((c) => c.name === "mark_solo_bank_reminder_sent");
    expect(marks).toEqual([
      {
        name: "mark_solo_bank_reminder_sent",
        args: { p_account_id: ACCOUNT, p_hold_ends_at: ENDS },
      },
    ]);
  });

  it("doesn't mark a hold whose email failed, so the next sweep retries it", async () => {
    state.rpc.solo_bank_reminders_due = [{ data: [dueRow], error: null }];
    sendReminder.mockRejectedValueOnce(new Error("resend down"));
    expect(await sendSoloReminders(ORG)).toBe(1);
    expect(state.rpcCalls.some((c) => c.name === "mark_solo_bank_reminder_sent")).toBe(false);
  });

  it("sends nothing when the database lists nothing due", async () => {
    state.rpc.solo_bank_reminders_due = [{ data: [], error: null }];
    expect(await sendSoloReminders(null)).toBe(0);
    expect(sendReminder).not.toHaveBeenCalled();
  });
});

describe("the approver-left sweep (security review H2)", () => {
  const departure = (newRole: string | null) => ({
    id: DEPARTURE,
    organisation_id: ORG,
    user_id: FINANCE,
    old_role: "finance",
    new_role: newRole,
    departed_at: "2026-12-03T09:00:00+00:00",
    organisation_name: "Solo Ltd",
  });

  it("tells a removed finance user, then marks the departure", async () => {
    state.rpc.company_bank_approver_departures_due = [{ data: [departure(null)], error: null }];
    expect(await sendApproverLeftNotices(ORG)).toBe(1);
    expect(sendLeft).toHaveBeenCalledWith({
      to: "f@example.test",
      departureId: DEPARTURE,
      organisationName: "Solo Ltd",
      removed: true,
    });
    expect(
      state.rpcCalls.filter((c) => c.name === "mark_company_bank_approver_departure_notified"),
    ).toHaveLength(1);
  });

  it("says 'role changed' to someone demoted", async () => {
    state.rpc.company_bank_approver_departures_due = [{ data: [departure("admin")], error: null }];
    await sendApproverLeftNotices(ORG);
    expect(sendLeft.mock.calls[0]![0]).toMatchObject({ removed: false });
  });

  it("marks without sending when there is no confirmed address, and retries a failed send", async () => {
    state.users[FINANCE] = { email: "f@example.test", email_confirmed_at: null };
    state.rpc.company_bank_approver_departures_due = [{ data: [departure(null)], error: null }];
    expect(await sendApproverLeftNotices(ORG)).toBe(0);
    expect(
      state.rpcCalls.filter((c) => c.name === "mark_company_bank_approver_departure_notified"),
    ).toHaveLength(1);

    state.rpcCalls = [];
    state.users[FINANCE] = { email: "f@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" };
    state.rpc.company_bank_approver_departures_due = [{ data: [departure(null)], error: null }];
    sendLeft.mockRejectedValueOnce(new Error("resend down"));
    expect(await sendApproverLeftNotices(ORG)).toBe(0);
    expect(
      state.rpcCalls.some((c) => c.name === "mark_company_bank_approver_departure_notified"),
    ).toBe(false);
  });
});

describe("the emails", () => {
  const APP_URL = "https://ops.metaliratech.com";
  const EMOJI = /\p{Extended_Pictographic}/u;

  it("reminds the owner with the date and the cancel link, last four digits only", async () => {
    const cancelUrl = `${APP_URL}/bank-change/cancel/abc`;
    const { html, text } = await renderEmail(
      <CompanyBankSoloReminderEmail
        organisationName="Solo Ltd"
        bankName="GTBank"
        last4="2222"
        appliesAt="10 Dec 2026, 10:00"
        cancelUrl={cancelUrl}
        appUrl={APP_URL}
      />,
    );
    expect(text).toContain("On 10 Dec 2026, 10:00 Lagos time");
    expect(text).toContain("the GTBank account ending 2222");
    expect(html).toContain(cancelUrl);
    expect(text).not.toMatch(EMOJI);
    expect(text).not.toContain("!");
    expect(companyBankSoloReminderSubject("2222")).toBe(
      "Tomorrow: your bank account on invoices changes to the account ending 2222",
    );
  });

  it("tells an approver who left to raise the alarm if they didn't expect it", async () => {
    const removed = await renderEmail(
      <CompanyBankApproverLeftEmail organisationName="Solo Ltd" removed appUrl={APP_URL} />,
    );
    expect(removed.text).toContain("You were removed from Solo Ltd");
    expect(removed.text).toContain("tell the company's owner straight away");
    expect(removed.text).not.toMatch(EMOJI);
    const demoted = await renderEmail(
      <CompanyBankApproverLeftEmail organisationName={null} removed={false} appUrl={APP_URL} />,
    );
    expect(demoted.text).toContain("Your role at your company");
    expect(companyBankApproverLeftSubject("Solo Ltd")).toBe(
      "Solo Ltd: you no longer approve its bank account changes",
    );
  });
});
