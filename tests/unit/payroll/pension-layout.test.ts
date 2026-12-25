import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PENSION_COLUMNS, STANDARD_PENSION_COLUMNS } from "@/lib/payroll/pension-layout";
import {
  renderPensionLayout,
  renderSchedule,
  type ScheduleWorkerRow,
} from "@/server/payroll/schedules/render";

const row = (over: Partial<ScheduleWorkerRow>): ScheduleWorkerRow => ({
  staffId: "A-1",
  name: "Ada Obi",
  firstName: "Ada",
  lastName: "Obi",
  tin: null,
  rsaPin: "PEN100000000001",
  pfaName: "Some PFA",
  month: "2026-12",
  grossKobo: 30_000_000n,
  annualTaxableKobo: null,
  basicKobo: 15_000_000n,
  housingKobo: 5_000_000n,
  transportKobo: 2_500_001n,
  payeKobo: 0n,
  pensionEmployeeKobo: 1_800_000n,
  pensionEmployerKobo: 2_250_000n,
  nhfKobo: 0n,
  nsitfKobo: 0n,
  itfKobo: 0n,
  ...over,
});

const rows = [
  row({ staffId: "B-2", name: "Bayo, Jr", rsaPin: null }),
  row({}),
  row({ staffId: "C-3", pensionEmployeeKobo: 0n, pensionEmployerKobo: 0n }),
];
const text = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

describe("pension file columns (slice 3.8)", () => {
  it("the standard columns give the standard file, byte for byte", () => {
    const standard = renderSchedule("pension", rows);
    const same = renderPensionLayout(rows, {
      columns: STANDARD_PENSION_COLUMNS,
      totalsRow: true,
    });
    expect(text(same.bytes)).toBe(text(standard.bytes));
    expect(same.totalKobo).toBe(standard.totalKobo);
    expect(same.workerCount).toBe(2);
  });

  it("writes the chosen columns in the chosen order, with the same workers and total", () => {
    const made = renderPensionLayout(rows, {
      columns: ["rsa_pin", "total", "last_name", "first_name", "month", "transport"],
      totalsRow: true,
    });
    expect(text(made.bytes)).toBe(
      "﻿RSA PIN,Total (NGN),Last name,First name,Month,Transport (NGN)\r\n" +
        "PEN100000000001,40500.00,Obi,Ada,2026-12,25000.01\r\n" +
        "Not on file,40500.00,Obi,Ada,2026-12,25000.01\r\n" +
        "Total,81000.00,2 workers,,,50000.02\r\n",
    );
    expect(made.totalKobo).toBe(8_100_000n);
  });

  it("leaves the totals row out when asked, and keeps formulas as text", () => {
    const made = renderPensionLayout([row({ name: "=1+1" })], {
      columns: ["name"],
      totalsRow: false,
    });
    expect(text(made.bytes)).toBe("﻿Name\r\n'=1+1\r\n");
    expect(made.totalKobo).toBe(4_050_000n);
  });

  it("offers exactly the columns the database accepts", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/20270115120000_health_register_pension_layouts.sql"),
      "utf8",
    );
    const list = /columns <@ array\[([^\]]+)\]/.exec(sql)?.[1] ?? "";
    expect([...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual([...PENSION_COLUMNS]);
  });
});
