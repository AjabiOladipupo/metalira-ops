/**
 * Slice 2.4, the parts that need no database (tests/rls/equipment.test.ts has the rest): reading a file,
 * the words of the history, the warning before 50 things, what a form may send, and Lira's read.
 */
import { describe, expect, it, vi } from "vitest";

import {
  EQUIPMENT_COLUMNS,
  equipmentColumns,
  heldWarning,
  itemLabel,
  lineSchema,
  lineText,
} from "@/lib/equipment";
import { equipmentInput, loadEquipmentForLira } from "@/server/lira/reads/equipment";
import { answerSchema, recordSchema, undoSchema } from "@/server/people/equipment";
import { equipmentFileRows } from "@/server/people/equipment-file";
import { csvPieces } from "@/server/data-export/csv";

vi.mock("server-only", () => ({}));

const ID = "00000000-0000-4000-8000-000000000001";
const file = (text: string) => ({ name: "kit.csv", bytes: new TextEncoder().encode(text) });
const TODAY = "2026-12-24";

describe("reading the file", () => {
  it("knows the template's columns and other common names, and ignores the rest", () => {
    expect(equipmentColumns(EQUIPMENT_COLUMNS.map((c) => c.header))).toEqual(
      EQUIPMENT_COLUMNS.map((c) => c.key),
    );
    expect(equipmentColumns(["KIND", "Serial No", "serial_number", "Branch", "Colour"])).toEqual([
      "kind",
      null,
      "tag",
      "site",
      null,
    ]);
  });

  it("keeps good rows, names bad ones by their row in the file, and never guesses", async () => {
    const read = await equipmentFileRows(
      file(
        [
          "Kind,Tag,Name,Condition,Staff ID,Given on,Quantity,Value,Colour",
          'Laptop,LT-1,HP 250,GOOD,EMP-1,05/01/2026,,"250,000",Blue',
          "",
          "Uniform,,Polo,,EMP-2,,3,,",
          ",X-1,,,,,,,",
          "Key,K-1,,shiny,,,,,",
          "Key,K-2,,,,25/12/2026,,,",
          "Key,K-3,,,,,1.5,,",
          "Key,K-4,,,,,,free,",
        ].join("\n"),
      ),
      TODAY,
    );
    if (!read.ok) throw new Error(read.message);
    expect(read.rows).toEqual([
      expect.objectContaining({
        line: 2,
        kind: "Laptop",
        tag: "LT-1",
        condition: "good",
        given_on: "2026-01-05",
        quantity: 1,
        value_kobo: "25000000",
      }),
      expect.objectContaining({ kind: "Uniform", name: "Polo", quantity: 3, given_on: null }),
    ]);
    expect(read.problems.map((p) => p.problem.slice(0, 12))).toEqual([
      "No kind.",
      "Condition is",
      "Write the da",
      "Quantity is ",
      "What it cost",
    ]);
    expect(read.ignored).toEqual(["Colour"]);
  });

  it("refuses a file with no kind, one column twice, nothing in it or too many rows", async () => {
    for (const text of ["Tag\nT-1", "Kind,Tag,Serial\nKey,1,2", "Kind,Tag\n", ""]) {
      expect((await equipmentFileRows(file(text), TODAY)).ok, text).toBe(false);
    }
    const many = ["Kind,Tag", ...Array.from({ length: 501 }, (_, i) => `Key,K-${i}`)].join("\n");
    expect(await equipmentFileRows(file(many), TODAY)).toMatchObject({
      ok: false,
      message: expect.stringContaining("501 rows"),
    });
  });
});

describe("words", () => {
  const line = (over: object) =>
    lineSchema.parse({
      id: ID,
      kind: "given",
      item_id: ID,
      item: "Radio R-014",
      quantity: 1,
      worker_id: ID,
      worker: "Musa Ibrahim",
      condition: "good",
      happened_on: TODAY,
      recorded_at: `${TODAY}T10:00:00Z`,
      ...over,
    });

  it("say what happened, from the item's side and from the person's", () => {
    expect(lineText(line({}), null, "item")).toBe("Given to Musa Ibrahim");
    expect(lineText(line({ quantity: 2 }), null, "person")).toBe("2 Given");
    expect(lineText(line({ kind: "lost" }), null, "item")).toBe("Lost while with Musa Ibrahim");
    expect(lineText(line({ kind: "lost", worker: null }), null, "item")).toBe("Lost");
    // A site this person may not see has no name.
    expect(lineText(line({ kind: "moved" }), null, "item")).toBe("Put at a site");
    expect(lineText(line({ kind: "corrected", corrects: "given" }), null, "item")).toBe(
      "Undone: it wasn't given",
    );
    expect(itemLabel({ kind: "Uniform", name: "Polo", tag: null, quantity: 3 }, true)).toBe(
      "3 × Polo",
    );
    expect(itemLabel({ kind: "Radio", name: null, tag: "R-014" })).toBe("Radio R-014");
  });

  it("warn before the 50th thing, and stop the 51st before it is sent", () => {
    expect(heldWarning(10, 1)).toBeNull();
    expect(heldWarning(44, 1)).toMatchObject({ full: false });
    expect(heldWarning(49, 1)).toMatchObject({ full: false });
    expect(heldWarning(50, 1)).toMatchObject({ full: true });
    expect(heldWarning(48, 3)).toMatchObject({ full: true });
  });
});

describe("what a form may send", () => {
  const record = (over: object) =>
    recordSchema.safeParse({
      action: "give",
      items: [{ itemId: ID, seen: 0 }],
      workerId: ID,
      press: ID,
      ...over,
    }).success;

  it("needs a person to give to, a place to put it, and a reason for a loss", () => {
    expect(record({})).toBe(true);
    expect(record({ workerId: "" })).toBe(false);
    expect(record({ action: "to_site", workerId: "", siteId: "" })).toBe(false);
    expect(record({ action: "to_site", workerId: "", siteId: ID })).toBe(true);
    expect(record({ action: "lost" })).toBe(false);
    expect(record({ action: "lost", reason: "Left on a bus" })).toBe(true);
    expect(record({ action: "lost", reason: "Call 0803 123 4567" })).toBe(false);
    expect(record({ press: "again" })).toBe(false);
    expect(record({ items: [{ itemId: ID, seen: 0, quantity: "1.5" }] })).toBe(false);
  });

  it("an answer that something is wrong says what; an undo says why", () => {
    const answer = (over: object) =>
      answerSchema.safeParse({ movementId: ID, received: false, ...over }).success;
    expect(answer({ received: true })).toBe(true);
    expect(answer({})).toBe(false);
    expect(answer({ why: "never_got" })).toBe(true);
    expect(answer({ why: "other", note: " " })).toBe(false);
    expect(answer({ why: "other", note: "My BVN is 22212345678" })).toBe(false);
    expect(answer({ why: "other", note: "The charger is missing" })).toBe(true);
    expect(undoSchema.safeParse({ itemId: ID, seen: 2, reason: "" }).success).toBe(false);
  });
});

describe("a tag that looks like a formula", () => {
  it("is text in every copy, with accents kept", async () => {
    const read = await equipmentFileRows(
      file('Kind,Tag,Name\nKey,"=HYPERLINK(""x"")",Ọkẹkẹ́'),
      TODAY,
    );
    if (!read.ok) throw new Error(read.message);
    expect(read.rows[0]).toMatchObject({ tag: '=HYPERLINK("x")', name: "Ọkẹkẹ́" });
    async function* pages() {
      yield [{ tag: read.ok ? read.rows[0]!.tag : "", name: "Ọkẹkẹ́" }];
    }
    let csv = "";
    for await (const piece of csvPieces(["tag", "name"], pages())) csv += piece;
    expect(csv).toContain(`"'=HYPERLINK(""x"")",Ọkẹkẹ́`);
  });
});

describe("Lira's read", () => {
  const client = (on: boolean, answer: unknown) =>
    ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { people_enabled: true, equipment_enabled: on },
              error: null,
            }),
          }),
        }),
      }),
      rpc: async () => ({ data: answer, error: null }),
    }) as never;

  it("gives names, tags and dates only, whatever the database sends", async () => {
    const answer = await loadEquipmentForLira(
      client(true, {
        scope: "team",
        total: 31,
        rows: [
          {
            item_id: ID,
            kind: "Radio",
            tag: "R-014",
            counted: false,
            state: "with_person",
            condition: "good",
            quantity: 1,
            worker_id: ID,
            worker: "Musa Ibrahim",
            staff_id: "PF-0001",
            has_left: true,
            left_on: "2026-12-20",
            since_on: "2026-01-05",
            answer: null,
            seen: 1,
            value_kobo: 5_000_000,
          },
        ],
      }),
      ID,
      equipmentInput.parse({ which: "not_returned" }),
    );
    expect(answer).toMatchObject({ total: 31, more: 30 });
    expect(answer.note).toContain("own team");
    expect(answer.equipment[0]).toEqual({
      item: "Radio R-014",
      kind: "Radio",
      howMany: 1,
      person: "Musa Ibrahim",
      staffId: "PF-0001",
      since: "2026-01-05",
      leftOn: "2026-12-20",
      confirmed: false,
    });
    expect(JSON.stringify(answer)).not.toContain("5000000");
  });

  it("says the part is off instead of nobody holding anything", async () => {
    const answer = await loadEquipmentForLira(client(false, null), ID, equipmentInput.parse({}));
    expect(answer.note).toContain("switched off");
  });
});
