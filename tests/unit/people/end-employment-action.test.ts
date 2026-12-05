import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Slice L2.14, security review M1: the employee page's End employment refuses someone on a
 * probation with no decision yet (the database's MLOB7), with the database's words on the form,
 * and passes the notice day and pay-in-lieu choice to the database.
 */

const ORG = "a0000000-0000-4000-8000-000000000001";
const WORKER = "b0000000-0000-4000-8000-000000000002";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));

const rpc = vi.fn();
vi.mock("@/server/identity/mutate", async (original) => {
  const real = await original<typeof import("@/server/identity/mutate")>();
  return {
    ...real,
    // The spec's own schema and run, as mutate() calls them (roles and audit are tested elsewhere).
    mutate: vi.fn(
      async (
        spec: { schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } } } & {
          run: (ctx: unknown) => Promise<unknown>;
        },
        input: unknown,
      ) => {
        const parsed = spec.schema.safeParse(input);
        if (!parsed.success) throw new real.MutationError("invalid", "Check the form");
        return spec.run({ supabase: { rpc }, organisationId: ORG, data: parsed.data });
      },
    ),
  };
});

import { endEmploymentAction } from "@/server/people/actions";

function form(values: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}

const base = {
  workerId: WORKER,
  endDate: "2026-12-31",
  category: "dismissed",
  reason: "Repeated absence after warnings",
};

beforeEach(() => {
  rpc.mockReset();
});

describe("End employment on the employee page", () => {
  it("shows the database's refusal for an undecided probation (MLOB7)", async () => {
    const message =
      "1 of these people is on probation with no decision yet. End their employment on their page, under Probation.";
    rpc.mockResolvedValue({ data: null, error: { code: "MLOB7", message, details: null } });
    const out = await endEmploymentAction(null, form(base));
    expect(out).toMatchObject({ ok: false, status: 400, formError: message });
    expect(out && !out.ok ? out.fieldErrors?.endDate : null).toBe(message);
  });

  it("sends the notice day and pay in lieu, and says how many notice days are paid in lieu", async () => {
    rpc.mockResolvedValue({
      data: {
        ended: 1,
        end_date: "2026-12-31",
        notice_on: "2026-12-05",
        people: [
          {
            worker_id: WORKER,
            notice_days: 20,
            preset_notice_days: 20,
            notice_ends_on: "2027-01-05",
            unworked_notice_days: 3,
            notice_outcome: "in_lieu",
            final_pay_due_on: "2026-12-31",
          },
        ],
      },
      error: null,
    });
    const out = await endEmploymentAction(
      null,
      form({ ...base, noticeOn: "2026-12-05", noticeInLieu: "" }),
    );
    expect(rpc).toHaveBeenCalledWith(
      "end_employment_with_notice",
      expect.objectContaining({
        p_worker_ids: [WORKER],
        p_notice_on: "2026-12-05",
        p_notice_in_lieu: null,
        p_notice_days: null,
      }),
    );
    expect(out).toMatchObject({ ok: true });
    expect(out && out.ok ? out.message : "").toContain(
      "the 3 working days after the last day are paid in lieu",
    );
  });

  it("refuses a notice day after the last day before reaching the database", async () => {
    const out = await endEmploymentAction(null, form({ ...base, noticeOn: "2027-01-02" }));
    expect(out).toMatchObject({ ok: false });
    expect(rpc).not.toHaveBeenCalled();
  });
});
