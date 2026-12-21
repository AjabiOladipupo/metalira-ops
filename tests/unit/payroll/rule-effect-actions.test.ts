/**
 * Slice 11.12 (Phase 11 R17): the three forms show the money effect before saving.
 * - "Add a version" and the holiday rate attach the effect to the preview press only, never to the
 *   save press, never when nothing changed, and a failing effect never blocks the preview.
 * - The attendance form is two presses: preview (writes nothing), then the same save as before.
 * - The effect specs ask for exactly the roles, area and module of the change they preview.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PayRuleEffectView } from "@/lib/payroll/rule-effect";
import type { AttendanceEffectView } from "@/lib/attendance-effect";

const mutate = vi.fn();
vi.mock("@/server/identity/mutate", async (original) => ({
  ...(await original<typeof import("@/server/identity/mutate")>()),
  mutate: (...args: unknown[]) => mutate(...args),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/server/identity/session", () => ({ getSession: vi.fn() }));

const { MutationError } = await import("@/server/identity/mutate");
const { addRuleSetVersionAction } = await import("@/server/payroll/rule-sets-actions");
const { setHolidayPayAction } = await import("@/server/payroll/leavers-actions");
const { saveAttendanceStep } = await import("@/server/identity/attendance-actions");
const rules = await import("@/server/payroll/rule-sets");
const holiday = await import("@/server/payroll/holiday-pay");
const attendance = await import("@/server/identity/attendance-settings");

const VIEW: PayRuleEffectView = {
  kind: "effect",
  headline:
    "If this rule had been in force for the whole of the last released payroll (a to b), it would have cost ₦1.00 more (1 person).",
  notes: [],
  peopleAffected: 1,
  peopleInRun: 3,
  rows: null,
  moreRows: 0,
};

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

const versionPreview = (unchanged = false) => ({
  name: "NTA 2025 v3",
  effectiveFrom: "2027-01-01",
  unchanged,
  beforeName: "NTA 2025 v2",
  changes: [],
  replaces: [],
});

beforeEach(() => {
  mutate.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("Add a version", () => {
  it("attaches the money effect to the preview press", async () => {
    mutate.mockImplementation(async (spec: unknown) => {
      if (spec === rules.previewRuleSetVersionSpec) return versionPreview();
      if (spec === rules.previewRuleSetEffectSpec) return VIEW;
      throw new Error("unexpected spec");
    });
    const state = await addRuleSetVersionAction(null, form({ intent: "preview", name: "x" }));
    expect(state).toMatchObject({ ok: true, moneyEffect: VIEW });
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it("works nothing out when the figures equal the version before", async () => {
    mutate.mockResolvedValueOnce(versionPreview(true));
    const state = await addRuleSetVersionAction(null, form({ intent: "preview" }));
    expect(state).toMatchObject({ ok: true });
    expect(state && state.ok && state.moneyEffect).toBeUndefined();
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it("still shows the preview when the effect fails", async () => {
    mutate.mockImplementation(async (spec: unknown) => {
      if (spec === rules.previewRuleSetVersionSpec) return versionPreview();
      throw new MutationError("invalid", "no", undefined, new Error("boom"));
    });
    const state = await addRuleSetVersionAction(null, form({ intent: "preview" }));
    expect(state).toMatchObject({ ok: true, preview: { unchanged: false } });
    expect(state && state.ok && state.moneyEffect).toBeUndefined();
  });

  it("saves without computing the effect", async () => {
    mutate.mockResolvedValueOnce({ ...versionPreview(true) });
    await addRuleSetVersionAction(null, form({ intent: "save" }));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0]?.[0]).toBe(rules.addRuleSetVersionSpec);
  });
});

describe("the holiday pay rate", () => {
  const PREVIEW = { summary: "From 1 Jan 2027, holiday work earns extra pay.", changes: [] };

  it("attaches the money effect to the preview press only", async () => {
    mutate.mockImplementation(async (spec: unknown) => {
      if (spec === holiday.previewHolidayEffectSpec) return VIEW;
      return PREVIEW; // the existing preview spec
    });
    const state = await setHolidayPayAction(null, form({ intent: "preview", multiplier: "1.5" }));
    expect(state).toMatchObject({ ok: true, preview: PREVIEW, moneyEffect: VIEW });

    mutate.mockReset();
    mutate.mockResolvedValue({ id: "x", effectiveFrom: "2027-01-01" });
    const saved = await setHolidayPayAction(null, form({ intent: "save", multiplier: "1.5" }));
    expect(saved).toMatchObject({ ok: true });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0]?.[0]).toBe(holiday.setHolidayPaySpec);
  });

  it("keeps the preview when the effect fails", async () => {
    mutate.mockImplementation(async (spec: unknown) => {
      if (spec === holiday.previewHolidayEffectSpec) throw new Error("boom");
      return PREVIEW;
    });
    const state = await setHolidayPayAction(null, form({ intent: "preview", multiplier: "1.5" }));
    expect(state).toMatchObject({ ok: true, preview: PREVIEW });
    expect(state && state.ok && state.moneyEffect).toBeUndefined();
  });
});

describe("the attendance form", () => {
  const EFFECT: AttendanceEffectView = { sentences: ["3 days would count as late."], pay: null };

  it("the first press previews and writes nothing; the second saves as before", async () => {
    mutate.mockResolvedValueOnce(EFFECT);
    const first = await saveAttendanceStep(
      null,
      form({ intent: "preview", lateGraceMinutes: "5", noShowAfterMinutes: "60" }),
    );
    expect(first).toMatchObject({ ok: true, effect: EFFECT });
    expect(mutate.mock.calls[0]?.[0]).toBe(attendance.previewAttendanceEffectSpec);

    mutate.mockResolvedValueOnce(undefined);
    const second = await saveAttendanceStep(
      null,
      form({ intent: "save", lateGraceMinutes: "5", noShowAfterMinutes: "60" }),
    );
    expect(second).toEqual({ ok: true, status: 200, message: "Saved" });
    expect(mutate.mock.calls[1]?.[0]).toBe(attendance.saveAttendanceSpec);
  });

  it("shows a field error from the preview like the save would", async () => {
    mutate.mockRejectedValueOnce(
      new MutationError("invalid", "Check the minutes", {
        noShowAfterMinutes: "A no-show can't come before the end of the grace period",
      }),
    );
    const state = await saveAttendanceStep(
      null,
      form({ intent: "preview", lateGraceMinutes: "30", noShowAfterMinutes: "20" }),
    );
    expect(state).toMatchObject({
      ok: false,
      status: 400,
      fieldErrors: { noShowAfterMinutes: expect.stringContaining("can't come before") },
    });
  });
});

describe("the effect specs ask for what the change asks for", () => {
  it("the rules preview and the rules write share roles, area and module", () => {
    for (const spec of [rules.previewRuleSetEffectSpec, rules.previewRuleSetVersionSpec]) {
      expect(spec.roles).toEqual(rules.addRuleSetVersionSpec.roles);
      expect(spec.area).toBe("payroll");
      expect(spec.module).toBe("payroll");
    }
  });
  it("the holiday effect and the holiday write share roles, area and module", () => {
    expect(holiday.previewHolidayEffectSpec.roles).toEqual(holiday.setHolidayPaySpec.roles);
    expect(holiday.previewHolidayEffectSpec.area).toBe(holiday.setHolidayPaySpec.area);
    expect(holiday.previewHolidayEffectSpec.module).toBe(holiday.setHolidayPaySpec.module);
  });
  it("the attendance effect and the attendance save share roles and area", () => {
    expect(attendance.previewAttendanceEffectSpec.roles).toEqual(
      attendance.saveAttendanceSpec.roles,
    );
    expect(attendance.previewAttendanceEffectSpec.area).toBe(attendance.saveAttendanceSpec.area);
  });
});
