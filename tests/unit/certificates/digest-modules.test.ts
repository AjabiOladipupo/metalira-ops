/**
 * Slice 11.2: anything switched off disappears completely, emails included. A company with People
 * switched off gets no certificate digest; one with People on still does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const ON = "11111111-1111-4111-8111-111111111111";
const OFF = "22222222-2222-4222-8222-222222222222";

const state = vi.hoisted(() => ({
  sent: [] as { to: string }[],
  claimed: [] as string[],
  memberReads: [] as string[],
}));

vi.mock("server-only", () => ({}));

vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (name: string, args?: { p_organisation_id?: string }) => {
      if (name === "certificate_digest_counts") {
        return {
          data: [ON, OFF].map((organisation_id) => ({
            organisation_id,
            today: "2026-12-21",
            entering: 1,
            expired_today: 0,
            expiring: 1,
            expired: 0,
            waiting: 0,
            waiting_new: 0,
          })),
          error: null,
        };
      }
      if (name === "claim_manager_email") {
        state.claimed.push(args?.p_organisation_id ?? "");
        return { data: true, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
    from: (table: string) => {
      let id = "";
      const chain = {
        select: () => chain,
        eq: (_column: string, value: string) => {
          id = value;
          return chain;
        },
        overlaps: async () => {
          state.memberReads.push(id);
          return { data: [{ user_id: `user-${id}` }], error: null };
        },
        maybeSingle: async () => {
          if (table !== "organisations") throw new Error(`unexpected table ${table}`);
          return { data: { name: "Acme", people_enabled: id === ON }, error: null };
        },
      };
      return chain;
    },
    auth: {
      admin: {
        getUserById: async (userId: string) => ({
          data: {
            user: { email: `${userId.slice(0, 13)}@example.com`, email_confirmed_at: "2026-01-01" },
          },
        }),
      },
    },
  }),
}));

vi.mock("@/server/identity/area-members", () => ({
  recipientsSeeingArea: async (_admin: unknown, _org: string, _area: string, users: string[]) =>
    users,
}));

vi.mock("@/server/email/send", () => ({
  sendEmail: async (message: { to: string }) => {
    state.sent.push({ to: message.to });
  },
}));

// Slice 11.14: which managers the morning email spares is its own concern (tests/unit/home); this
// test is about the People switch, so nobody is spared.
vi.mock("@/server/home/daily-digest", () => ({ usersCoveredByDigest: async () => new Set() }));

vi.mock("@/server/email/config", () => ({ emailAppUrl: () => "https://ops.example.com" }));

import { runCertificateDigest } from "@/server/people/certificate-digest";

afterEach(() => {
  state.sent = [];
  state.claimed = [];
  state.memberReads = [];
});

describe("the certificate digest and the People switch (slice 11.2)", () => {
  it("emails a company with People on and skips one with People off", async () => {
    const result = await runCertificateDigest();
    expect(result.companies).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.emailed).toBe(1);
    // The company with People off is never looked at further: no recipients, no cap used.
    expect(state.memberReads).toEqual([ON]);
    expect(state.claimed).toEqual([ON]);
    expect(state.sent).toHaveLength(1);
  });
});
