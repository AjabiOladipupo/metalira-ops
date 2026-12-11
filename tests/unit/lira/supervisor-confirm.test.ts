/**
 * Slice L2.21, security review L3: Confirm on a supervisor's card refuses a location whose phone
 * clock is more than 5 minutes from the server's, before the card is taken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const confirmWith = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: vi.fn() }));
vi.mock("@/server/supabase/lira-cards", () => ({ supervisorCardStore: {} }));
vi.mock("@/server/workforce/crew-session", () => ({
  lookupCrewSession: vi.fn(async () => ({
    type: "crew",
    session: {
      kind: "worker",
      userId: "00000000-0000-4000-8000-000000000001",
      organisationId: "00000000-0000-4000-8000-000000000002",
    },
  })),
}));
vi.mock("@/server/lira/config", () => ({ liraSupervisorsOn: () => true }));
vi.mock("@/server/lira/test-model", () => ({ liraTestDeps: async () => null }));
vi.mock("@/server/lira/cards", () => ({ confirmWith }));
vi.mock("@/server/lira/supervisor/cards", () => ({ supervisorCardTable: () => ({}) }));
vi.mock("@/server/lira/supervisor/specs", () => ({
  makeAskSupervisorLiraSpec: vi.fn(),
  SUPERVISOR_ONLY: "Only a crew supervisor can use Lira here.",
}));

const { confirmSupervisorCardAction } = await import("@/server/lira/supervisor/actions");
const { LIRA_DEVICE_CLOCK_MESSAGE, liraDeviceTimeCurrent } = await import("@/lib/lira");

const NOW = Date.parse("2026-12-03T10:00:00Z");
const TOKEN = `00000000-0000-4000-8000-0000000000aa.${"a".repeat(43)}`;

function context(deviceTime: number) {
  return { lat: 6.4474, lng: 3.3611, accuracyM: 10, fixAt: deviceTime - 1_000, deviceTime };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  confirmWith.mockReset();
  confirmWith.mockResolvedValue({
    ok: true,
    message: "2 clocked in, by supervisor.",
    revalidate: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the phone's clock at Confirm", () => {
  it("allows up to 5 minutes either way", () => {
    expect(liraDeviceTimeCurrent({ deviceTime: NOW - 300_000 }, NOW)).toBe(true);
    expect(liraDeviceTimeCurrent({ deviceTime: NOW + 300_000 }, NOW)).toBe(true);
    expect(liraDeviceTimeCurrent({ deviceTime: NOW - 300_001 }, NOW)).toBe(false);
    expect(liraDeviceTimeCurrent({ deviceTime: NOW + 300_001 }, NOW)).toBe(false);
  });

  it("refuses a fix from a phone clock 6 minutes behind or ahead, before the card is taken", async () => {
    for (const deviceTime of [NOW - 360_000, NOW + 360_000]) {
      const out = await confirmSupervisorCardAction({ token: TOKEN, context: context(deviceTime) });
      expect(out).toEqual({ ok: false, message: LIRA_DEVICE_CLOCK_MESSAGE });
    }
    expect(confirmWith).not.toHaveBeenCalled();
  });

  it("takes the card with a current fix, and without a location for cards that need none", async () => {
    const withFix = await confirmSupervisorCardAction({
      token: TOKEN,
      context: context(NOW - 2_000),
    });
    expect(withFix.ok).toBe(true);
    const plain = await confirmSupervisorCardAction({ token: TOKEN });
    expect(plain.ok).toBe(true);
    expect(confirmWith).toHaveBeenCalledTimes(2);
  });
});
