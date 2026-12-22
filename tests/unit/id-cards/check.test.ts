/** The public check of an ID card (docs/ID_CARDS.md "The public page"): what a scan fetches. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, Uint8Array>();
const fetched: string[] = [];
let row: Record<string, unknown> = {};

vi.mock("server-only", () => ({}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async () => ({ data: [row], error: null }),
    storage: {
      from: () => ({
        download: async (path: string) => {
          fetched.push(path);
          const bytes = files.get(path);
          return bytes
            ? { data: new Blob([bytes as BlobPart]), error: null }
            : { data: null, error: { message: "missing" } };
        },
      }),
    },
  }),
}));
const { checkIdCard } = await import("@/server/people/id-card-check");

/** A file that starts as a PNG does, then this many empty bytes. */
const PNG = (n: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(n)]);
const CODE = "a".repeat(26);
const scan = async (company: string) => {
  row = {
    state: "valid",
    organisation_name: company,
    organisation_phone: "0800 000 0000",
    organisation_logo_path: `${company}/logo.png`,
    photo_path: `${company}/face.png`,
    full_name: "Ada Obi",
    job_title: "Cleaner",
    staff_id: "EMP-1",
    valid_until: "2027-12-21",
    timezone: "Africa/Lagos",
  };
  return checkIdCard(CODE, "203.0.113.9");
};
const times = (path: string) => fetched.filter((p) => p === path).length;

beforeEach(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  files.clear();
  fetched.length = 0;
});

describe("scans of a working card", () => {
  it("fetch the company's logo once in five minutes, and the picture every time", async () => {
    files.set("one/logo.png", PNG(1)).set("one/face.png", PNG(1));
    const first = await scan("one");
    expect(first).toMatchObject({
      state: "valid",
      logo: expect.stringMatching(/^data:image\/png;base64,iVBOR/),
      companyPhone: "0800 000 0000",
    });
    expect(await scan("one")).toEqual(first);
    expect([times("one/logo.png"), times("one/face.png")]).toEqual([1, 2]);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await scan("one");
    expect(times("one/logo.png")).toBe(2);
    // A picture that is gone is never shown from memory.
    files.delete("one/face.png");
    expect(await scan("one")).toEqual({ state: "unavailable" });
  });

  it("keep a bounded amount of logos, the oldest out first", async () => {
    const companies = Array.from({ length: 13 }, (_, i) => `big-${i}`);
    for (const c of companies) {
      files.set(`${c}/logo.png`, PNG(1024 * 1024)).set(`${c}/face.png`, PNG(1));
      await scan(c);
    }
    await scan("big-12");
    expect(times("big-12/logo.png")).toBe(1);
    await scan("big-0");
    expect(times("big-0/logo.png")).toBe(2);
  });
});
