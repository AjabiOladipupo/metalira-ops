import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  TAKEN_HEADERS,
  CHART_START,
  chartPath,
  chartRows,
  chartStart,
  chartTree,
  ownFieldCell,
  ownFieldColumns,
  ownFieldKey,
  ownFieldText,
  type ChartNode,
} from "@/lib/own-fields";
import {
  matchesPeopleFilters,
  parseOwnFilters,
  parsePeopleFilters,
  peopleFilterParams,
  withOfferedOwnFilters,
  type FilterablePerson,
} from "@/lib/people-filters";
import { COLUMN_LABELS, TEMPLATE_COLUMNS, mapHeader } from "@/server/people/import/columns";
import { validateImportTable } from "@/server/people/import/validate";
import { PEOPLE_EXPORT_COLUMNS, peopleExportCsv } from "@/server/people/export-csv";
import { checkOwnFields } from "@/server/people/imports/own-fields";
import { buildCommitPayload, recordFromStored, toRowDoc } from "@/server/people/imports/rows";

vi.mock("server-only", () => ({}));

const node = (id: string, parent: string | null = null, name = id): ChartNode => ({
  id,
  name,
  title: null,
  department: null,
  parent,
});

describe("the org chart's branches", () => {
  it("puts people under their line manager and those with none in their own group", () => {
    const tree = chartTree([
      node("a"),
      node("c", "a"),
      node("b", "a"),
      node("d", "b"),
      node("alone"),
      node("orphan", "somebody who isn't here"),
    ]);
    expect(tree.roots.map((n) => n.id)).toEqual(["a"]);
    expect(tree.unplaced.map((n) => n.id)).toEqual(["alone", "orphan"]);
    expect(tree.children.get("a")!.map((n) => n.id)).toEqual(["b", "c"]);
    expect(tree.under.get("a")).toBe(3);
    expect(chartPath(tree, "d")).toEqual(["b", "a"]);
  });

  it("cuts a loop once, at its first person by name, and still shows everyone", () => {
    const nodes = [
      node("z", "y"),
      node("y", "x"),
      node("x", "z"),
      node("leaf", "z"),
      node("me", "me"),
    ];
    const tree = chartTree(nodes);
    expect(tree.roots.map((n) => n.id)).toEqual(["x"]);
    expect(tree.unplaced.map((n) => n.id)).toEqual(["me"]);
    expect(tree.under.get("x")).toBe(3);
    expect(chartPath(tree, "leaf")).toEqual(["z", "y", "x"]);
  });

  it("draws 2,000 people, one under the other, without running out of stack", () => {
    const nodes = Array.from({ length: 2000 }, (_, i) => node(`p${i}`, i ? `p${i - 1}` : null));
    const started = performance.now();
    expect(chartTree(nodes).under.get("p0")).toBe(1999);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("the drawn chart", () => {
  const tree = (nodes: ChartNode[]) => chartTree(nodes);

  it("opens with the top, then the next level while it stays readable", () => {
    const small = tree([
      node("a"),
      node("b", "a"),
      node("c", "a"),
      node("d", "b"),
      node("e", "d"),
      node("f", "e"),
    ]);
    // Three levels: a, then b and c, then d. What is under d waits.
    expect(chartStart(small)).toEqual(["a", "b"]);
    const wide = tree([
      node("a"),
      ...Array.from({ length: 40 }, (_, i) => node(`m${i}`, "a")),
      ...Array.from({ length: 400 }, (_, i) => node(`p${i}`, `m${i % 40}`)),
    ]);
    const open = chartStart(wide);
    expect(open[0]).toBe("a");
    expect(1 + 40 + (open.length - 1) * 10).toBeLessThanOrEqual(CHART_START);
    // One very large team is still opened, or there would be nothing to see.
    expect(
      chartStart(tree([node("a"), ...Array.from({ length: 300 }, (_, i) => node(`x${i}`, "a"))])),
    ).toEqual(["a"]);
  });

  it("puts a wide team in rows of 5, with a row of its own for whoever's team is open", () => {
    const team = Array.from({ length: 12 }, (_, i) => node(`p${i}`));
    const ids = (open: string[]) =>
      chartRows(team, (id) => open.includes(id)).map((row) => row.map((n) => n.id).join(" "));
    expect(ids([])).toEqual(["p0 p1 p2 p3 p4", "p5 p6 p7 p8 p9", "p10 p11"]);
    expect(ids(["p6"])).toEqual(["p0 p1 p2 p3 p4", "p5", "p6", "p7 p8 p9 p10 p11"]);
  });
});

describe("a field's column in a file", () => {
  it("is found whatever the spaces, dashes and capitals", () => {
    const fields = [
      { id: "1", name: "Uniform size" },
      { id: "2", name: "Grant code" },
    ];
    expect(ownFieldKey("\uFEFF Uniform-Size ")).toBe("uniform_size");
    expect(
      ownFieldColumns(["Staff ID", "UNIFORM_SIZE", "grant  code", ""], fields).map((f) => f?.id),
    ).toEqual([undefined, "1", "2", undefined]);
  });

  it("can't take a name the staff file or the export already uses", () => {
    const secret = new Set(["nin", "bank_name", "bank_account_number", "account_name", "rsa_pin"]);
    for (const name of [...TEMPLATE_COLUMNS, ...PEOPLE_EXPORT_COLUMNS]) {
      // The rest are refused by the database as personal numbers.
      if (secret.has(ownFieldKey(name))) continue;
      expect(TAKEN_HEADERS.has(ownFieldKey(name)), name).toBe(true);
    }
    for (const alias of ["staff_id", "client", "line_manager_id", "line_manager_staff_id"]) {
      expect(mapHeader([alias]).present).toHaveLength(1);
      expect(TAKEN_HEADERS.has(alias)).toBe(true);
    }
    expect(Object.keys(COLUMN_LABELS)).toHaveLength(TEMPLATE_COLUMNS.length);
  });

  it("reads back what the export wrote to stop Excel running it", () => {
    const csv = peopleExportCsv(
      [
        {
          name: "Musa",
          staffId: "S1",
          jobTitle: null,
          department: null,
          sites: [],
          lineManager: null,
          employmentType: "permanent",
          category: null,
          status: "active",
          startDate: "2026-01-01",
          endDate: null,
          own: ["=1+1", "it's"],
        },
      ],
      ["Note", "Other"],
    );
    expect(csv).toContain(",Note,Other\r\n");
    expect(csv).toContain(",'=1+1,it's\r\n");
    expect(ownFieldCell("'=1+1")).toBe("=1+1");
    expect(ownFieldCell("'-5 ")).toBe("-5");
    expect(ownFieldCell("it's")).toBe("it's");
    expect(ownFieldCell("'quoted'")).toBe("'quoted'");
  });

  it("writes answers out for people", () => {
    expect(ownFieldText("date", "2027-01-31")).toBe("31 Jan 2027");
    expect(ownFieldText("number", "-1234567.5")).toBe("-1,234,567.5");
    expect(ownFieldText("text", "1234567")).toBe("1234567");
  });
});

const ID = "11111111-1111-4111-8111-111111111111";

describe("filtering people by an own field", () => {
  const person = (own?: Record<string, string>) =>
    ({
      firstName: "Musa",
      lastName: "Bello",
      staffId: "S1",
      departmentId: null,
      departmentPath: [],
      siteIds: [],
      lineManager: "",
      jobTitle: null,
      category: null,
      appRole: null,
      payType: null,
      status: "active",
      invited: false,
      ...(own ? { own } : {}),
    }) satisfies FilterablePerson;
  const filters = (params: Record<string, string>) => ({
    ...parsePeopleFilters(params),
    own: parseOwnFilters(params),
  });

  it("matches the answer, or nobody when the field isn't theirs to filter by", () => {
    const large = filters({ [`own_${ID}`]: "Large" });
    expect(matchesPeopleFilters(person({ [ID]: "Large" }), large)).toBe(true);
    expect(matchesPeopleFilters(person({ [ID]: "Small" }), large)).toBe(false);
    expect(matchesPeopleFilters(person({ [ID]: "" }), filters({ [`own_${ID}`]: "none" }))).toBe(
      true,
    );
    for (const wanted of ["Large", "none"]) {
      expect(matchesPeopleFilters(person(), filters({ [`own_${ID}`]: wanted }))).toBe(false);
    }
  });

  it("does nothing in a shared link for someone who isn't offered the field", () => {
    const shared = filters({ [`own_${ID}`]: "Moving house", q: "mu" });
    for (const options of [{}, { own: [] }]) {
      const theirs = withOfferedOwnFilters(shared, options);
      expect(theirs).toEqual(filters({ q: "mu" }));
      // The page's own links and its export no longer name it either.
      expect(peopleFilterParams(theirs).toString()).toBe("q=mu");
      expect(matchesPeopleFilters(person({}), theirs)).toBe(true);
    }
    const offered = { own: [{ fieldId: ID, label: "Welfare note", options: [] }] };
    expect(withOfferedOwnFilters(shared, offered)).toEqual(shared);
  });

  it("is kept in the address, and left out of a list that doesn't have it", () => {
    const params = { [`own_${ID}`]: "Large", own_nonsense: "x", q: "mu" };
    expect(Object.fromEntries(peopleFilterParams(filters(params)))).toEqual({
      q: "mu",
      [`own_${ID}`]: "Large",
    });
    expect(parsePeopleFilters(params).own).toBeUndefined();
  });
});

describe("own fields in the people import", () => {
  const FIELD = { id: ID, name: "Uniform size" };
  const HEADER = [...TEMPLATE_COLUMNS.slice(0, 15), "Uniform size", "Shoe"];
  const ROW = [
    "S-1",
    "Musa",
    "Bello",
    "08031234567",
    "",
    "Guard",
    "Security",
    "permanent",
    "2026-01-05",
    ...Array.from({ length: 6 }, () => ""),
  ];
  const context = { departments: [{ id: "d", name: "Security" }] };
  const read = (cell: string) => {
    const result = validateImportTable([HEADER, [...ROW, cell, "42"]], context, "csv", {
      ownFields: [FIELD],
    });
    if (!result.ok) throw new Error(result.problems[0]!.message);
    return result;
  };
  const database = (problems: object[]) =>
    ({
      rpc: vi.fn(async () => ({
        data: { people: 0, changes: 0, problems, cells: [] },
        error: null,
      })),
    }) as never;

  it("reads its column, and still says which others are ignored", () => {
    const result = read(" Large ");
    expect(result.rows[0]!.own).toEqual({ [ID]: "Large" });
    expect(result.columns.ignored).toEqual(["Shoe"]);
    expect(result.fileNotes.join(" ")).toContain("your own fields: Uniform size");
  });

  it("stores the answer with the row and sends it with the person, never through Lira", async () => {
    const result = read("Large");
    await checkOwnFields(database([]), "org", result, [FIELD]);
    const doc = toRowDoc("org", "row", result.rows[0]!, []);
    const back = recordFromStored("org", { ...doc, fixes: [] } as never);
    expect(back.own).toEqual({ [ID]: "Large" });
    const rows = [{ rowId: "row", result: result.rows[0]! }];
    expect(buildCommitPayload("org", rows)[0]!.own_fields).toEqual({ [ID]: "Large" });
    expect(buildCommitPayload("org", rows, () => "w", false)[0]).not.toHaveProperty("own_fields");
  });

  it("never holds the person back or stores what it can't keep", async () => {
    const result = read("12345678901");
    await checkOwnFields(
      database([{ row: 1, field_id: ID, message: "Choose one from the list: Small." }]),
      "org",
      result,
      [FIELD],
    );
    const row = result.rows[0]!;
    expect(row.status).toBe("warning");
    expect(row.normalised).not.toBeNull();
    expect(row.warnings.at(-1)!.message).toBe(
      "Uniform size left out. Choose one from the list: Small.",
    );
    expect(result.summary).toMatchObject({ held: 0, needFixing: 1, importable: 1, ready: 0 });
    const doc = toRowDoc("org", "row", row, []);
    expect(JSON.stringify(doc)).not.toContain("12345678901");
    // Said again on the next check, though the cell is gone.
    const stored = recordFromStored("org", { ...doc, fixes: [] } as never);
    expect(stored.own).toEqual({});
    expect(Object.values(stored.ownSkipped!)).toHaveLength(1);
  });

  it("leaves out a field archived since", async () => {
    const result = read("Large");
    await checkOwnFields(database([]), "org", result, []);
    expect(result.rows[0]!.own).toEqual({});
    expect(result.rows[0]!.warnings.at(-1)!.message).toContain("no longer used");
  });
});

describe("information only", () => {
  /** Every file under a folder. */
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });

  it("is imported by the staff file's own screens and nothing else", () => {
    const users = ["src/server", "src/app", "src/lib"]
      .flatMap(files)
      .filter((path) => /\.tsx?$/.test(path) && path !== "src/lib/own-fields.ts")
      .filter((path) =>
        /(from "[^"]*\/own-fields(-actions)?"|person_fields|person_field_)/.test(
          readFileSync(path, "utf8"),
        ),
      )
      .sort();
    expect(users).toEqual([
      "src/app/app/people/_components/data-request-section.tsx", // says a copy holds HR-only answers
      "src/app/app/people/_components/own-fields-form.tsx",
      "src/app/app/people/_components/own-fields-section.tsx",
      "src/app/app/people/import/template/route.ts",
      "src/app/app/people/org-chart/chart-canvas.tsx",
      "src/app/app/people/org-chart/chart-person.tsx",
      "src/app/app/people/org-chart/org-chart-tree.tsx",
      "src/app/app/people/org-chart/page.tsx",
      "src/app/app/people/own-fields/file-form.tsx",
      "src/app/app/people/own-fields/page.tsx",
      "src/app/app/settings/own-fields/own-field-forms.tsx",
      "src/app/app/settings/own-fields/page.tsx",
      "src/app/m/(app)/me/page.tsx",
      "src/lib/change-history/words.ts", // the log's words for them, never an answer (2.6b)
      "src/server/capabilities/registry.ts",
      "src/server/data-export/readme.ts",
      "src/server/data-export/worker-export.ts", // the fields' names in a person's copy
      "src/server/lira/reads/own-fields.ts",
      "src/server/people/bulk.ts",
      "src/server/people/import/index.ts",
      "src/server/people/import/validate.ts",
      "src/server/people/imports/batches.ts",
      "src/server/people/imports/own-fields.ts",
      "src/server/people/own-fields-actions.ts",
      "src/server/people/own-fields.ts",
      "src/server/people/people-data.ts",
      "src/server/people/people-scope.ts",
    ]);
  });
});
