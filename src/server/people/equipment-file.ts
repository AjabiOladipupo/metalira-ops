import "server-only";

import {
  CONDITIONS,
  EQUIPMENT_FILE_ROWS,
  equipmentColumns,
  type EquipmentColumn,
} from "@/lib/equipment";
import { parseNairaToKobo } from "@/lib/money";

import { readImportFile, type ImportFile } from "./import/read-file";
import { parseImportDate } from "./import/values";

/** One row as public.import_equipment takes it. The database checks the rest. */
export interface EquipmentFileRow {
  line: number;
  kind: string;
  name: string | null;
  tag: string | null;
  condition: string | null;
  staff_id: string | null;
  site: string | null;
  given_on: string | null;
  quantity: number;
  value_kobo: string | null;
}

export type EquipmentFile =
  | {
      ok: true;
      rows: EquipmentFileRow[];
      /** Rows left out because a cell can't be read. */
      problems: { line: number; problem: string }[];
      ignored: string[];
    }
  | { ok: false; message: string };

/** Reads the register's first load from a CSV or Excel file (slice 2.4). Nothing is looked up here. */
export async function equipmentFileRows(file: ImportFile, today: string): Promise<EquipmentFile> {
  const read = await readImportFile(file);
  if (!read.ok) return { ok: false, message: read.problem.message };
  const start = read.rows.findIndex((r) => r.some((c) => c.trim() !== ""));
  const header = read.rows[start];
  if (!header) return { ok: false, message: "The file has no rows." };
  const columns = equipmentColumns(header);
  if (!columns.includes("kind")) {
    return {
      ok: false,
      message: "The file needs a Kind column, such as Laptop, Radio or Uniform.",
    };
  }
  const used = columns.filter((c): c is EquipmentColumn => c !== null);
  if (new Set(used).size !== used.length) {
    return { ok: false, message: "Two columns mean the same thing. Keep one and try again." };
  }
  const body = read.rows
    .map((cells, i) => ({ cells, line: i + 1 }))
    .slice(start + 1)
    .filter((r) => r.cells.some((c) => c.trim() !== ""));
  if (body.length === 0)
    return { ok: false, message: "The file has a header but nothing under it." };
  if (body.length > EQUIPMENT_FILE_ROWS) {
    return {
      ok: false,
      message: `The file has ${body.length.toLocaleString("en-NG")} rows. Split it into files of ${EQUIPMENT_FILE_ROWS}.`,
    };
  }

  const rows: EquipmentFileRow[] = [];
  const problems: { line: number; problem: string }[] = [];
  for (const { cells, line } of body) {
    const cell = (key: EquipmentColumn) => {
      const i = columns.indexOf(key);
      return i < 0 ? null : (cells[i] ?? "").replace(/\s+/g, " ").trim() || null;
    };
    const kind = cell("kind");
    if (!kind) {
      problems.push({ line, problem: "No kind." });
      continue;
    }
    const condition = cell("condition")?.toLowerCase() ?? null;
    if (condition !== null && !(CONDITIONS as readonly string[]).includes(condition)) {
      problems.push({ line, problem: "Condition is New, Good, Worn or Damaged." });
      continue;
    }
    const on = cell("given_on");
    const date = on === null ? null : parseImportDate(on);
    if (date && (!date.ok || date.value > today)) {
      problems.push({ line, problem: "Write the date like 05/01/2026, today or earlier." });
      continue;
    }
    const many = cell("quantity");
    if (many !== null && !/^[1-9]\d{0,2}$|^1000$/.test(many)) {
      problems.push({ line, problem: "Quantity is a whole number from 1 to 1,000." });
      continue;
    }
    const cost = cell("value");
    let kobo: string | null = null;
    if (cost !== null) {
      try {
        const parsed = parseNairaToKobo(cost);
        if (parsed <= 0n || parsed > 100_000_000_000n) throw new RangeError();
        kobo = parsed.toString();
      } catch {
        problems.push({ line, problem: "What it cost is an amount in naira, such as 250,000." });
        continue;
      }
    }
    rows.push({
      line,
      kind,
      name: cell("name"),
      tag: cell("tag"),
      condition,
      staff_id: cell("staff_id"),
      site: cell("site"),
      given_on: date?.ok ? date.value : null,
      quantity: many === null ? 1 : Number(many),
      value_kobo: kobo,
    });
  }
  return {
    ok: true,
    rows,
    problems,
    ignored: header.filter((h, i) => columns[i] === null && h.trim() !== "").map((h) => h.trim()),
  };
}
