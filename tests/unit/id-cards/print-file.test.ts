/**
 * The file of printed ID cards as it is made and sent (slice ID.2, docs/ID_CARDS.md "Printing"):
 * a full one is sent in pieces, a picture that doesn't load leaves only its own card out, and the
 * audit row says which cards, never whose name or code.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CARDS_A_FILE, noPictureText } from "@/lib/id-cards";

import { drawnFace, png } from "../../helpers/images";

let cards: Record<string, unknown>[] = [];
const pictures = new Map<string, Uint8Array>();
let stopped: string[] = [];

const rowsOf = (data: () => unknown) => {
  const q = {
    select: () => q,
    eq: () => q,
    in: async () => ({ data: data(), error: null }),
  };
  return q;
};
vi.mock("server-only", () => ({}));
vi.mock("@/server/pdf/logo", () => ({ loadLogoPng: async () => null }));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => rowsOf(() => cards),
    storage: {
      from: () => ({
        download: async (path: string) => {
          const bytes = pictures.get(path);
          return bytes
            ? { data: new Blob([bytes as BlobPart]), error: null }
            : { data: null, error: { message: "missing" } };
        },
      }),
    },
  }),
}));
vi.mock("@/server/people/id-cards", async (original) => ({
  ...(await original<typeof import("@/server/people/id-cards")>()),
  loadCardCompany: async () => ({
    name: "Zenith Guarding",
    logo: null,
    main: "#0A0A0A",
    ink: "#FFFFFF",
    address: null,
    phone: null,
  }),
}));

const supabase = {
  from: () => rowsOf(() => cards.map((c) => ({ id: c.id }))),
  rpc: async (name: string, args: { p_card_ids?: string[] }) => ({
    error: null,
    data:
      name === "id_card_download_allowed"
        ? true
        : args.p_card_ids!.map((id) => ({ card_id: id, works: !stopped.includes(id) })),
  }),
};
const audited: unknown[] = [];
vi.mock("@/server/identity/mutate", async (original) => ({
  ...(await original<typeof import("@/server/identity/mutate")>()),
  // The checks have their own tests: here the spec runs as somebody who may.
  mutate: async (spec: PrintSpec, input: unknown) => {
    const data = spec.schema.parse(input);
    const result = await spec.run({ supabase, organisationId: "org", data } as never);
    audited.push(spec.event({ result, data } as never));
    return result;
  },
}));
type PrintSpec = typeof import("@/server/people/id-card-print").printIdCardsSpec;
const { cardCode } = await import("@/server/people/id-card-code");
const { POST } = await import("@/app/app/people/id-cards/print/file/route");

function add(n: number, picture: Uint8Array | null) {
  const id = randomUUID();
  const path = `org/${id}.png`;
  if (picture) pictures.set(path, picture);
  cards.push({
    id,
    organisation_id: "org",
    worker_id: randomUUID(),
    card_number: 1,
    full_name: `Person ${n} Okafor`,
    job_title: "Security guard",
    department_name: null,
    staff_id: `EMP-${n}`,
    issued_on: "2026-12-22",
    valid_until: "2027-12-21",
    photo_path: path,
    code_hash: `\\x${createHash("sha256").update(cardCode(id)).digest("hex")}`,
    code_key_version: 1,
  });
  return id;
}
const ask = (cardIds: string[], layout = "card") =>
  POST(
    new Request("http://localhost/app/people/id-cards/print/file", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ cardIds, layout }),
    }),
  );
const noPicture = (r: Response) =>
  JSON.parse(decodeURIComponent(r.headers.get("x-cards-no-picture")!)) as string[];

beforeEach(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  cards = [];
  pictures.clear();
  stopped = [];
  audited.length = 0;
});

describe("a full file", () => {
  it("of 90 cards with the biggest pictures is sent in pieces, whole", async () => {
    // Random squares don't pack, so each picture is as big as one can be: just under 100 KB.
    const side = 183;
    const ids = Array.from({ length: CARDS_A_FILE }, (_, i) =>
      add(i + 1, png(side, side, [], randomBytes(side * side * 3))),
    );
    const largest = Math.max(...[...pictures.values()].map((p) => p.length));
    expect(largest).toBeGreaterThan(99_000);
    expect(largest).toBeLessThanOrEqual(102_400);
    const response = await ask(ids);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("x-cards-printed")).toBe("90");
    const got: Uint8Array[] = [];
    const reader = response.body!.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read())
      got.push(next.value);
    expect(Math.max(...got.map((p) => p.length))).toBeLessThanOrEqual(256 * 1024);
    const file = Buffer.concat(got);
    // More than the host sends in one piece.
    expect(file.length).toBeGreaterThan(4.5 * 1024 * 1024);
    expect(file.subarray(0, 5).toString()).toBe("%PDF-");
    expect(file.subarray(-8).toString()).toContain("%%EOF");
    expect(file.toString("latin1").match(/\/Type \/Page\b/g)).toHaveLength(180);
  }, 60_000);
});

describe("cards that can't be in the file", () => {
  const face = drawnFace(64, [40, 120, 180]);

  it("are left out alone: stopped ones counted, ones with no picture named", async () => {
    const fine = add(1, face);
    const ended = add(2, face);
    const broken = add(3, null);
    stopped = [ended];
    const response = await ask([fine, ended, broken]);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-cards-printed")).toBe("1");
    expect(response.headers.get("x-cards-left")).toBe("1");
    expect(noPicture(response)).toEqual(["EMP-3"]);
    expect(audited).toEqual([
      {
        action: "people.id_cards_downloaded",
        entity: "id_cards",
        entityId: fine,
        after: { cards: 1, card_ids: [fine], layout: "card" },
      },
    ]);
  });

  it("a damaged picture counts as one that didn't load", async () => {
    const fine = add(1, face);
    const response = await ask([
      fine,
      add(2, new Uint8Array(face.length)),
      add(3, new Uint8Array()),
    ]);
    expect(response.headers.get("x-cards-printed")).toBe("1");
    expect(noPicture(response)).toEqual(["EMP-2", "EMP-3"]);
    expect(response.headers.get("x-cards-no-picture-more")).toBe("0");
  });

  it("are named up to 20, and the rest counted", async () => {
    const ids = [add(0, face), ...Array.from({ length: 25 }, (_, i) => add(i + 1, null))];
    const response = await ask(ids);
    expect(noPicture(response)).toHaveLength(20);
    expect(response.headers.get("x-cards-no-picture-more")).toBe("5");
    expect(noPictureText(noPicture(response), 5)).toContain("EMP-20 and 5 more didn't load");
    const none = await (await ask(ids.slice(1))).text();
    expect(none).toContain("EMP-20 and 5 more didn't load");
  });

  it("are named when no card is left, and nothing is recorded", async () => {
    const response = await ask([add(7, null), add(8, null)]);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("EMP-7, EMP-8");
    expect(audited).toEqual([]);
  });

  it("records every card of a bigger file, with no name and no code", async () => {
    const ids = [add(1, face), add(2, face)];
    await ask(ids, "a4");
    expect(audited).toMatchObject([{ entityId: null, after: { cards: 2, card_ids: ids } }]);
    const said = JSON.stringify(audited);
    expect(said).not.toContain("Okafor");
    for (const id of ids) expect(said).not.toContain(cardCode(id));
  });
});
