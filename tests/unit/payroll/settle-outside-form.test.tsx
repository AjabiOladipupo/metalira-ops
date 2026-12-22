/**
 * Slice 12.4 review: the "settled outside" forms on a person's page. No owed day is ticked at
 * first; the ticked ones are sent as one list; a returned pay cycle is sent by the run that left them out.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/server/payroll/tax-records-actions", () => ({
  setPaySettlementAction: async () => null,
}));

import {
  SettleOutsideForm,
  UndoSettlementForm,
} from "@/app/app/people/_components/tax-relief-forms";
import { paySettlementSchema, previewPaySettlement } from "@/server/payroll/pay-exclusions";

const ID = "0d6b7c1a-6f0b-4a55-9d3a-0d7f6d1c2b3a";

describe("settled outside forms", () => {
  it("offers each owed day with none ticked, so nothing is settled by accident", () => {
    const html = renderToStaticMarkup(
      <SettleOutsideForm
        workerId={ID}
        cycles={[]}
        owed={[
          { value: "2026-10-21", label: "21 Oct 2026" },
          { value: "2026-10-22", label: "22 Oct 2026" },
        ]}
      />,
    );
    expect(html).toContain('name="days" value=""');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).not.toContain("checked");
    expect(html).not.toContain('name="runId"');
  });

  it("offers a returned cycle by its run, and an undo by its record", () => {
    const html = renderToStaticMarkup(
      <SettleOutsideForm
        workerId={ID}
        cycles={[{ value: ID, label: "20 Oct to 19 Nov 2026" }]}
        owed={[]}
      />,
    );
    expect(html).toContain('name="runId"');
    expect(html).not.toContain('name="days"');
    expect(renderToStaticMarkup(<UndoSettlementForm workerId={ID} undoes={ID} />)).toContain(
      `name="undoes" value="${ID}"`,
    );
  });

  it("takes exactly one of the three, and no hidden characters", () => {
    const ok = (v: Record<string, unknown>) =>
      paySettlementSchema.safeParse({ workerId: ID, reason: "Paid in cash", ...v }).success;
    expect(ok({ days: "2026-10-21,2026-10-22" })).toBe(true);
    expect(ok({ runId: ID, noApproverKnown: "on" })).toBe(true);
    expect(ok({ undoes: ID })).toBe(true);
    expect(ok({})).toBe(false);
    expect(ok({ days: "" })).toBe(false);
    expect(ok({ days: "2026-10-21", runId: ID })).toBe(false);
    expect(ok({ days: "yesterday" })).toBe(false);
    expect(ok({ runId: ID, reason: "Paid\u202Ein cash" })).toBe(false);
  });

  it("says who should undo a record when nobody could approve after, as an undo can't be undone", async () => {
    const answer = (data: unknown) => Promise.resolve({ data, error: null });
    const row = {
      select: () => row,
      eq: () => row,
      maybeSingle: () => answer({ first_name: "Musa", last_name: "Bello" }),
    };
    const ctx = {
      organisationId: ID,
      supabase: {
        rpc: () => answer({ start: null, end: null, days: 1, no_approver: true }),
        from: () => row,
      },
    } as unknown as Parameters<typeof previewPaySettlement>[0];
    const label = async (v: Record<string, unknown>) =>
      (
        await previewPaySettlement(
          ctx,
          paySettlementSchema.parse({ workerId: ID, reason: "Paid in cash", ...v }),
        )
      ).mustTick?.label;
    const undo = await label({ undoes: ID });
    expect(undo).toMatch(/Ask someone who doesn't approve payroll to undo it instead\.$/);
    expect(undo).not.toContain("undo this");
    expect(await label({ days: "2026-10-21" })).toContain("To clear it, undo this and ask someone");
  });
});
