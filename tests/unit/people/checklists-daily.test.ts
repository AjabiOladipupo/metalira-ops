/** Slice 2.3 (reviews): each manager gets one email for all their new lists, and is marked as told only once it went. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const sent: { to: string; subject: string; idempotencyKey: string }[] = [];
const claimed = new Set<string>();
let answers: Record<string, unknown[]> = {};
let capped = false;
let down = false;
let tell: Record<string, unknown[]> = {};
const told: unknown[] = [];

vi.mock("server-only", () => ({}));
vi.mock("@/server/email/config", () => ({ emailAppUrl: () => "https://app.example.test" }));
vi.mock("@/server/email/send", () => ({
  sendEmail: async (m: { to: string; subject: string; idempotencyKey: string }) => {
    if (down) return { status: "failed" };
    sent.push(m);
    return { status: "sent" };
  },
}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (fn: string, args: { p_organisation_id?: string; p_ref_id?: string }) => {
      if (fn === "checklists_companies") return { data: Object.keys(answers), error: null };
      if (fn === "claim_manager_email") {
        // As the database: once for each reference.
        if (capped || claimed.has(args.p_ref_id!)) return { data: false, error: null };
        claimed.add(args.p_ref_id!);
        return { data: true, error: null };
      }
      if (fn === "checklists_to_tell")
        return { data: tell[args.p_organisation_id!] ?? [], error: null };
      if (fn === "checklists_told") {
        told.push(args);
        return { data: null, error: null };
      }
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

const { runChecklistsDaily, tellRef } = await import("@/server/people/checklists-daily");

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const user = (n: number) => `00000000-0000-4000-8000-00000000001${n}`;
const day = (more: boolean, over = {}) => ({
  repaired: 0,
  started: 0,
  caught_up: 0,
  closed: 0,
  failed: 0,
  more,
  ...over,
});
const news = (n: number, tasks: number) => ({ user_id: user(n), tasks, people: 1, lists: [A] });
const later = () => Date.now() + 60_000;

describe("runChecklistsDaily", () => {
  beforeEach(() => {
    calls.length = 0;
    sent.length = 0;
    told.length = 0;
    claimed.clear();
    tell = {};
    capped = false;
    down = false;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("calls again while there is more, then sends one email a manager and marks each as told", async () => {
    answers = { [A]: [day(true, { started: 100 }), day(true), day(false, { closed: 1 })] };
    tell = { [A]: [news(1, 4), news(2, 1)] };
    const r = await runChecklistsDaily(later());
    expect(calls).toEqual([A, A, A]);
    expect(r).toMatchObject({ started: 100, closed: 1, emailed: 2, failed: 0 });
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ["1@example.test", "You have 4 tasks for people joining or leaving"],
      ["2@example.test", "You have 1 task for people joining or leaving"],
    ]);
    expect(told).toEqual(
      [1, 2].map((n) => ({ p_organisation_id: A, p_user_id: user(n), p_checklist_ids: [A] })),
    );
  });

  it("marks nobody whose email didn't go: the day's emails are used up, or sending failed", async () => {
    tell = { [A]: [news(1, 4)] };
    capped = true;
    answers = { [A]: [day(false)] };
    expect(await runChecklistsDaily(later())).toMatchObject({ emailed: 0 });
    capped = false;
    down = true;
    answers = { [A]: [day(false)] };
    expect(await runChecklistsDaily(later())).toMatchObject({ emailed: 0 });
    expect(told).toEqual([]);
  });

  it("sends one email when two runs overlap, and tries again the next day when it didn't go", async () => {
    tell = { [A]: [news(1, 4)] };
    answers = { [A]: [day(false), day(false)] };
    const both = await Promise.all([runChecklistsDaily(later()), runChecklistsDaily(later())]);
    expect(both.map((r) => r.emailed).sort()).toEqual([0, 1]);
    expect(sent).toHaveLength(1);
    expect(told).toHaveLength(1);

    const n = { user_id: user(1), lists: [A, B] };
    const today = new Date("2026-12-24T05:40:00Z");
    const ref = tellRef(A, n, today);
    expect(ref).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(tellRef(A, { ...n, lists: [B, A] }, new Date("2026-12-24T05:41:00Z"))).toBe(ref);
    for (const other of [
      tellRef(A, n, new Date("2026-12-25T05:40:00Z")),
      tellRef(B, n, today),
      tellRef(A, { ...n, user_id: user(2) }, today),
      tellRef(A, { ...n, lists: [A] }, today),
    ])
      expect(other).not.toBe(ref);
  });

  it("goes on to the next company when one fails", async () => {
    answers = { [A]: ["down"], [B]: [day(false, { repaired: 1 })] };
    tell = { [A]: [news(1, 1)], [B]: [news(2, 1)] };
    const r = await runChecklistsDaily(later());
    expect(calls).toEqual([A, B]);
    expect(r).toMatchObject({ failed: 1, repaired: 1, emailed: 1 });
  });

  it("starts nothing past its time", async () => {
    answers = { [A]: [day(false)] };
    await runChecklistsDaily(Date.now() - 1);
    expect(calls).toEqual([]);
  });
});
