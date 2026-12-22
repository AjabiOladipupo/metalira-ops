/** Who gets a working code with a card (docs/ID_CARDS.md, security review L3). */
import { createHash } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

const CARD = "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8a01";
let rows: Record<string, unknown>[] = [];
const query = (data: unknown) => {
  const q = { select: () => q, eq: () => q, in: async () => ({ data, error: null }) };
  return q;
};
vi.mock("server-only", () => ({}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => query(rows),
    storage: { from: () => ({ download: async () => ({ data: null, error: null }) }) },
  }),
}));
const { loadCardFaces } = await import("@/server/people/id-cards");
const { cardCode } = await import("@/server/people/id-card-code");

afterEach(() => vi.unstubAllEnvs());

it("draws the code for the person and for makers, and never for an admin", async () => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  rows = [
    {
      id: CARD,
      worker_id: CARD,
      full_name: "Ada Obi",
      job_title: "Guard",
      department_name: null,
      staff_id: "EMP-1",
      issued_on: "2026-12-22",
      valid_until: "2027-12-21",
      photo_path: "x/y.jpg",
      code_hash: `\\x${createHash("sha256").update(cardCode(CARD)).digest("hex")}`,
      code_key_version: 1,
    },
  ];
  const reader = { from: () => query([{ id: CARD }]) } as never;
  const company = { name: "Co", logo: null, main: "#000", ink: "#fff", address: null, phone: null };
  const face = async (codes: "with codes" | "no codes") =>
    (await loadCardFaces(reader, CARD, [CARD], codes, company))[0]!.face;
  expect((await face("with codes")).code).not.toBeNull();
  const seen = await face("no codes");
  expect(seen).toMatchObject({ fullName: "Ada Obi", validUntil: "21 Dec 2027", code: null });
});
