/** The ID card kept on a phone (docs/ID_CARDS.md "The card on the phone"): how long, and whose. */
import "fake-indexeddb/auto";

import Dexie from "dexie";
import { describe, expect, it } from "vitest";

import type { IdCardFace } from "@/lib/id-cards";
import { forgetOtherIdCards, saveIdCard, savedIdCard } from "@/lib/offline/id-card";

const ORG = "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8a01";
const ada = { organisationId: ORG, workerId: "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8b01" };
const bola = { organisationId: ORG, workerId: "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8b02" };
const checked = Date.parse("2026-12-22T08:00:00Z");
const HOUR = 3_600_000;
const card = {
  face: { fullName: "Ada Obi" } as IdCardFace,
  validUntil: "2027-12-21",
  checkedAt: new Date(checked).toISOString(),
  timeZone: "Africa/Lagos",
};

describe("the card saved on the phone", () => {
  it("is shown for 24 hours after its last check, whichever way the clock is wrong", async () => {
    const shown = async (now: number, today = "2026-12-22") => {
      await saveIdCard(ada, card);
      return (await savedIdCard(ada, today, now)) !== null;
    };
    expect(await shown(checked)).toBe(true);
    expect(await shown(checked + 24 * HOUR)).toBe(true);
    expect(await shown(checked + 24 * HOUR + 1)).toBe(false);
    expect(await shown(checked - 25 * HOUR)).toBe(false);
    expect(await shown(checked, "2027-12-22")).toBe(false);
  });

  it("is deleted, not only hidden, once it is too old or past its last day", async () => {
    for (const [now, today] of [
      [checked + 25 * HOUR, "2026-12-23"],
      [checked, "2027-12-22"],
    ] as const) {
      await saveIdCard(ada, card);
      expect(await savedIdCard(ada, today, now)).toBeNull();
      expect((await Dexie.getDatabaseNames()).filter((n) => n.includes("id-card"))).toEqual([]);
    }
  });

  it("goes when somebody else signs in, and everyone's goes when nobody is", async () => {
    await saveIdCard(ada, card);
    await saveIdCard(bola, card);
    const kept = async () =>
      [
        await savedIdCard(ada, "2026-12-22", checked),
        await savedIdCard(bola, "2026-12-22", checked),
      ].map(Boolean);
    await forgetOtherIdCards(bola);
    expect(await kept()).toEqual([false, true]);
    await forgetOtherIdCards(null);
    expect(await kept()).toEqual([false, false]);
  });
});
