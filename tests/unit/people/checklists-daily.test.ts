/** Slice 2.3 (review L4): the morning job keeps the notices of every call, and one email a manager says them all. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const sent: { to: string; subject: string }[] = [];
let answers: Record<string, unknown[]> = {};
let capped = false;

vi.mock("server-only", () => ({}));
vi.mock("@/server/email/config", () => ({ emailAppUrl: () => "https://app.example.test" }));
vi.mock("@/server/email/send", () => ({
  sendEmail: async (m: { to: string; subject: string }) => {
    sent.push(m);
    return { status: "sent" };
  },
}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (fn: string, args: { p_organisation_id?: string }) => {
      if (fn === "checklists_companies") return { data: Object.keys(answers), error: null };
      if (fn === "claim_manager_email") return { data: !capped, error: null };
      calls.push(args.p_organisation_id!);
      const next = answers[args.p_organisation_id!]!.shift();
      return next === "down"
        ? { data: null, error: { code: "57014" } }
        : { data: next, error: null };
    },
    auth: {
      admin: {
        getUserById: async (id: string) => ({
          data: {
            user: { email: `${id.slice(-1)}@example.test`, email_confirmed_at: "2026-01-01" },
          },
        }),
      },
    },
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { name: "Palmgrove" } }) }),
      }),
    }),
  }),
}));

const { runChecklistsDaily } = await import("@/server/people/checklists-daily");

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const user = (n: number) => `00000000-0000-4000-8000-00000000001${n}`;
const day = (more: boolean, notices: [number, number, number][] = [], over = {}) => ({
  repaired: 0,
  started: 0,
  caught_up: 0,
  closed: 0,
  failed: 0,
  more,
  notices: notices.map(([n, tasks, people]) => ({ user_id: user(n), tasks, people })),
  ...over,
});
const later = () => Date.now() + 60_000;

describe("runChecklistsDaily", () => {
  beforeEach(() => {
    calls.length = 0;
    sent.length = 0;
    capped = false;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("calls again while there is more, and adds up what each call said", async () => {
    answers = {
      [A]: [
        day(true, [[1, 3, 2]], { started: 100 }),
        day(true, [
          [1, 1, 1],
          [2, 5, 5],
        ]),
        day(false, [], { closed: 1 }),
      ],
    };
    const r = await runChecklistsDaily(later());
    expect(calls).toEqual([A, A, A]);
    expect(r).toMatchObject({ started: 100, closed: 1, emailed: 2, failed: 0 });
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ["1@example.test", "You have 4 tasks for people joining or leaving"],
      ["2@example.test", "You have 5 tasks for people joining or leaving"],
    ]);
  });

  it("goes on to the next company when one fails, and sends nothing past the day's emails", async () => {
    capped = true;
    answers = { [A]: ["down"], [B]: [day(false, [[1, 1, 1]], { repaired: 1 })] };
    const r = await runChecklistsDaily(later());
    expect(calls).toEqual([A, B]);
    expect(r).toMatchObject({ failed: 1, repaired: 1, emailed: 0 });
    expect(sent).toEqual([]);
  });

  it("starts nothing past its time", async () => {
    answers = { [A]: [day(false)] };
    await runChecklistsDaily(Date.now() - 1);
    expect(calls).toEqual([]);
  });
});
