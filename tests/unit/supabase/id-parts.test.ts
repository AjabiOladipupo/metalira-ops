/** Slice PS.1: a payroll read never stops at 1,000 rows and never sends an address too long to be answered. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  idParts,
  peopleAndRuns,
  readAllById,
  readParts,
  type QueryById,
} from "@/server/supabase/read-all";

const ids = (n: number, from = 0) =>
  Array.from(
    { length: n },
    (_, i) => `00000000-0000-4000-8000-${String(from + i).padStart(12, "0")}`,
  );

describe("lists of ids", () => {
  it("cover every person with every run, in addresses the gateway answers", () => {
    const people = ids(1_500);
    const runs = ids(120, 5_000);
    const parts = peopleAndRuns(people, runs);
    const pairs = new Set(parts.flatMap((p) => p.people.flatMap((w) => p.runs.map((r) => w + r))));
    expect(pairs.size).toBe(1_500 * 120);
    for (const p of parts) {
      // Two lists, each comma sent as %2C, and room for the columns asked for.
      expect(encodeURIComponent([...p.people, ...p.runs].join(",")).length + 1_500).toBeLessThan(
        8_000,
      );
    }
    expect(idParts([])).toEqual([]);
  });

  it("are read four requests at a time, the rows in the parts' order", async () => {
    let now = 0;
    let most = 0;
    const out = await readParts(idParts(ids(1_050)), async (part) => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((done) => setTimeout(done, part[0]!.endsWith("000") ? 5 : 1));
      now -= 1;
      return part;
    });
    expect(out).toEqual(ids(1_050));
    expect(most).toBe(4);
  });
});

describe("readAllById", () => {
  it("asks again after the last id until a page is empty", async () => {
    const rows = ids(2_345).map((id) => ({ id }));
    const asked: (string | null)[] = [];
    const query = (): QueryById<{ id: string }> => {
      let after: string | null = null;
      const q = {
        gt: (_: "id", value: string) => ((after = value), q),
        order: () => q,
        limit: (n: number) => {
          asked.push(after);
          const data = rows.filter((r) => after === null || r.id > after).slice(0, n);
          return Promise.resolve({ data, error: null }) as unknown as QueryById<{ id: string }>;
        },
      } as unknown as QueryById<{ id: string }>;
      return q;
    };
    const { data, error } = await readAllById(query);
    expect(error).toBeNull();
    expect(data).toEqual(rows);
    expect(asked).toHaveLength(4);
  });
});

it("no payroll read names more than 100 ids in one request", () => {
  const folder = join(process.cwd(), "src/server/payroll");
  const over = readdirSync(folder)
    .filter((f) => f.endsWith(".ts"))
    .flatMap((f) =>
      [
        ...readFileSync(join(folder, f), "utf8").matchAll(
          /const CHUNK = (\d+)|slice\([ij], [ij] \+ (\d+)\)/g,
        ),
      ]
        .filter((m) => Number(m[1] ?? m[2]) > 100)
        .map((m) => `${f}: ${m[0]}`),
    );
  expect(over).toEqual([]);
});

it("no payroll read asks for more than 1,000 rows at once: the API would cut it without saying", () => {
  const folder = join(process.cwd(), "src/server/payroll");
  const over = readdirSync(folder)
    .filter((f) => f.endsWith(".ts"))
    .flatMap((f) =>
      [...readFileSync(join(folder, f), "utf8").matchAll(/\.limit\(([\d_]+)\)/g)]
        .filter((m) => Number(m[1]!.replaceAll("_", "")) > 1_000)
        .map((m) => `${f}: ${m[0]}`),
    );
  expect(over).toEqual([]);
});
