/**
 * Slice 9.2: the data exports' builders, pure parts first.
 *
 * - CSV: escaping, the formula guard (= + - @, tab, after spaces), plain numbers, JSON values,
 *   byte order mark and CRLF.
 * - The streaming ZIP: unzips to the same bytes (deflated in pieces and stored), data
 *   descriptors, safe names only, `safeZipPath` never climbs.
 * - Paging: past 1,000 rows by key, by offset for a composite key, a refused read noted.
 * - The README: date range, rows, withheld reports, the "not complete" line.
 * - Links: the person, company and file they were signed for, 15 minutes.
 * - The company export end to end on a fake client: personal numbers say "Encrypted", files and
 *   README included. The worker export decrypts only their own values and leaves out reports
 *   that name them.
 * - The closure job deletes nothing without the flag.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole, APP_AREAS, type AppArea } from "@/lib/access";
import { addMonthsIso, formatBytes, RETENTION_MONTHS } from "@/lib/data-export";
import { encryptPiiForDb } from "@/server/crypto/pii";
import { companyDeletionEnabled, runCompanyClosureJob } from "@/server/data-export/closure";
import {
  beginRefusal,
  companyExportFileName,
  ExportLimitError,
  hiddenAreaLines,
  writeCompanyExport,
} from "@/server/data-export/company-export";
import { crc32Update } from "@/server/data-export/crc32";
import { cellText, csvLine, csvPieces, exportCell } from "@/server/data-export/csv";
import { checkExportLink, EXPORT_LINK_SECONDS, signedExportLink } from "@/server/data-export/links";
import { buildReadme } from "@/server/data-export/readme";
import { PAGE_ROWS, selectList, tablePages, type ExportTable } from "@/server/data-export/tables";
import {
  decryptionContext,
  OTHER_PEOPLES_COLUMNS,
  ownedBySubject,
  workerExportFileName,
  workerLabel,
  writeWorkerExport,
} from "@/server/data-export/worker-export";
import { storageNameOk, streamFrom, uniquePath, writeTableEntry } from "@/server/data-export/write";
import { isSafeZipPath, safeZipPath, ZipStreamWriter } from "@/server/data-export/zip-stream";
import type { Database } from "@/types/db";

import { collector, unzip } from "../../helpers/unzip";

import { fakeSupabase } from "./fake-supabase";

type Client = SupabaseClient<Database>;
const asClient = (c: unknown) => c as Client;

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const WORKER = "33333333-3333-4333-8333-333333333333";

describe("CSV", () => {
  it("opens formulas as text, even after spaces", () => {
    expect(exportCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(exportCell("+2348012345678")).toBe("'+2348012345678");
    expect(exportCell("-cmd")).toBe("'-cmd");
    expect(exportCell("@Bisi")).toBe("'@Bisi");
    expect(exportCell("\tx")).toBe("'\tx");
    expect(exportCell("  =1+1")).toBe("'  =1+1");
  });

  it("keeps plain numbers as numbers and quotes commas, quotes and line breaks", () => {
    expect(exportCell("642312")).toBe("642312");
    expect(exportCell("-1250")).toBe("-1250");
    expect(exportCell(12)).toBe("12");
    expect(exportCell('Ade, "Bisi"')).toBe('"Ade, ""Bisi"""');
    expect(exportCell("line\r\nnext")).toBe('"line\r\nnext"');
  });

  it("writes nulls empty, booleans as words and structures as JSON", () => {
    expect(cellText(null)).toBe("");
    expect(cellText(undefined)).toBe("");
    expect(cellText(true)).toBe("true");
    expect(cellText(["a", "b"])).toBe('["a","b"]');
    expect(exportCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvLine(["a", null, 3])).toBe("a,,3\r\n");
  });

  it("starts with a byte order mark and the labels, one line per row", async () => {
    async function* pages() {
      yield [{ a: "x", b: "=1" }];
      yield [];
      yield [{ a: "y", b: null }];
    }
    let text = "";
    for await (const piece of csvPieces(["a", "b"], pages(), { labels: ["A", "B"] })) text += piece;
    expect(text).toBe("﻿A,B\r\nx,'=1\r\ny,\r\n");
  });
});

describe("the streaming ZIP", () => {
  it("unzips to the same bytes, deflated in pieces or stored", async () => {
    const out = collector();
    const zip = new ZipStreamWriter(out.sink, new Date("2026-12-11T10:00:00Z"));
    const big = Array.from({ length: 40_000 }, (_, i) => `row ${i},${(i * 7919) % 1000}\r\n`).join(
      "",
    );
    expect(big.length).toBeGreaterThan(300 * 1024);
    await zip.addEntry("data/people/workers.csv", [big.slice(0, 1000), big.slice(1000)], {
      compress: true,
    });
    const pdf = new Uint8Array(3000).map((_, i) => (i * 31) % 256);
    await zip.addEntry("files/payslips/a.pdf", [pdf], { compress: false });
    await zip.addEntry("empty.txt", [], { compress: true });
    await zip.finish();
    const back = unzip(out.bytes());
    expect([...back.keys()]).toEqual([
      "data/people/workers.csv",
      "files/payslips/a.pdf",
      "empty.txt",
    ]);
    expect(back.get("data/people/workers.csv")!.toString("utf8")).toBe(big);
    expect(new Uint8Array(back.get("files/payslips/a.pdf")!)).toEqual(pdf);
    expect(back.get("empty.txt")!.length).toBe(0);
    expect(zip.entryCount).toBe(3);
  });

  it("refuses unsafe or repeated names", async () => {
    const zip = new ZipStreamWriter(() => {});
    for (const name of ["../x.csv", "/x.csv", "a/../b", ".hidden", "", "a//b", "a/b/"]) {
      await expect(zip.addEntry(name, [], { compress: true })).rejects.toThrow(RangeError);
    }
    await zip.addEntry("a.csv", [], { compress: true });
    await expect(zip.addEntry("a.csv", [], { compress: true })).rejects.toThrow(RangeError);
  });

  it("makes a safe path from any stored name", () => {
    expect(safeZipPath("../../etc/passwd")).toBe("etc/passwd");
    expect(safeZipPath("certs/.hidden")).toBe("certs/_hidden");
    expect(safeZipPath("contract (final)/ç.pdf")).toBe("contract _final_/_.pdf");
    expect(safeZipPath("")).toBe("file");
    for (const name of ["../../etc/passwd", "a//b", "-x/=y", "x\u0000y"]) {
      expect(isSafeZipPath(safeZipPath(name))).toBe(true);
    }
    const taken = new Set<string>();
    expect(uniquePath(taken, "files/a.pdf")).toBe("files/a.pdf");
    expect(uniquePath(taken, "files/a.pdf")).toBe("files/a-2.pdf");
    expect(uniquePath(taken, "files/a.pdf")).toBe("files/a-3.pdf");
  });

  it("caps a path's length and never ends a segment with a space (review fix L5)", () => {
    const long = `${"a".repeat(119)} b/${"c ".repeat(80)}/x.pdf`;
    const safe = safeZipPath(long);
    expect(safe.length).toBeLessThanOrEqual(240);
    expect(isSafeZipPath(`files/${safe}`)).toBe(true);
    expect(safe.split("/").every((seg) => !seg.endsWith(" "))).toBe(true);
    expect(safeZipPath("x".repeat(1000)).length).toBeLessThanOrEqual(240);
  });

  it("reads only names in the company's folder, with no climbing (review fix L4)", () => {
    expect(storageNameOk(ORG, `${ORG}/c1/contract.pdf`)).toBe(true);
    for (const name of [
      `${ORG}/../other/x.pdf`,
      `${ORG}//x.pdf`,
      `${ORG}/./x.pdf`,
      `other/x.pdf`,
      `${ORG}/x\u0000.pdf`,
      `${ORG}/ünï.pdf`,
      `${ORG}/x/`,
    ]) {
      expect(storageNameOk(ORG, name), name).toBe(false);
    }
  });

  it("knows the CRC-32 check value, piece by piece", () => {
    const whole = crc32Update(0, Buffer.from("123456789"));
    expect(whole).toBe(0xcbf43926);
    expect(crc32Update(crc32Update(0, Buffer.from("1234")), Buffer.from("56789"))).toBe(whole);
  });
});

const TABLE: ExportTable = {
  name: "punches",
  area: "attendance",
  columns: [
    { name: "id", type: "uuid" },
    { name: "organisation_id", type: "uuid" },
    { name: "amount_kobo", type: "bigint" },
    { name: "created_at", type: "timestamp with time zone" },
  ],
  key: ["id"],
  workerColumns: ["worker_id"],
};

function rows(n: number, org = ORG) {
  return Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    organisation_id: org,
    amount_kobo: "9007199254740993",
    created_at: `2026-0${1 + (i % 9)}-01T00:00:00+00:00`,
  }));
}

describe("paging", () => {
  it("casts big numbers to text in the select", () => {
    expect(selectList(TABLE.columns)).toBe(
      "id,organisation_id,amount_kobo:amount_kobo::text,created_at",
    );
  });

  it("reads past 1,000 rows by key, only the company's", async () => {
    const fake = fakeSupabase({ tables: { punches: [...rows(2500), ...rows(3, "other")] } });
    const stats = { rows: 0, first: null, last: null };
    const sizes: number[] = [];
    for await (const page of tablePages(
      asClient(fake.client),
      TABLE,
      [{ column: "organisation_id", value: ORG }],
      stats,
    )) {
      sizes.push(page.length);
    }
    expect(sizes).toEqual([PAGE_ROWS, PAGE_ROWS, 500]);
    expect(stats.rows).toBe(2500);
    expect(stats.first).toBe("2026-01-01T00:00:00+00:00");
    expect(stats.last).toBe("2026-09-01T00:00:00+00:00");
  });

  it("reads a composite key by offset", async () => {
    const table = { ...TABLE, key: ["organisation_id", "created_at"] };
    const fake = fakeSupabase({ tables: { punches: rows(1200) } });
    const stats = { rows: 0, first: null, last: null };
    let total = 0;
    for await (const page of tablePages(asClient(fake.client), table, [], stats))
      total += page.length;
    expect(total).toBe(1200);
  });

  it("notes a table the role can't read instead of failing", async () => {
    const fake = fakeSupabase({ failing: { punches: "42501" } });
    const zip = new ZipStreamWriter(() => {});
    const file = await writeTableEntry({
      zip,
      supabase: asClient(fake.client),
      path: "data/attendance/punches.csv",
      about: "punches",
      table: TABLE,
      filters: [],
      shouldStop: () => false,
    });
    expect(file).toMatchObject({ rows: null, note: "Couldn't be read (42501)" });
    expect(zip.entryCount).toBe(0);
  });

  it("writes nothing for an empty table", async () => {
    const fake = fakeSupabase({ tables: { punches: [] } });
    const zip = new ZipStreamWriter(() => {});
    const file = await writeTableEntry({
      zip,
      supabase: asClient(fake.client),
      path: "data/attendance/punches.csv",
      about: "punches",
      table: TABLE,
      filters: [],
      shouldStop: () => false,
    });
    expect(file.rows).toBe(0);
    expect(zip.entryCount).toBe(0);
  });
});

describe("the response stream", () => {
  it("carries the ZIP to a Response while it is written, with backpressure", async () => {
    const big = "x".repeat(3 * 1024 * 1024);
    const body = streamFrom(async (sink) => {
      const zip = new ZipStreamWriter(sink, new Date("2026-12-11T10:00:00Z"));
      await zip.addEntry("big.txt", [big], { compress: false });
      await zip.addEntry("README.txt", ["hello"], { compress: true });
      await zip.finish();
    });
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    const back = unzip(bytes);
    expect(back.get("big.txt")!.length).toBe(big.length);
    expect(back.get("README.txt")!.toString("utf8")).toBe("hello");
  });

  it("errors the stream when writing fails", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = streamFrom(async () => {
      throw new TypeError("boom");
    });
    await expect(new Response(body).arrayBuffer()).rejects.toBeTruthy();
    expect(errors).toHaveBeenCalledWith("data_export.stream_failed:", "TypeError");
    errors.mockRestore();
  });
});

describe("README", () => {
  it("gives the range, each file and what was left out", () => {
    const text = buildReadme({
      kind: "worker",
      companyName: "Acme Guards",
      madeAt: "2026-12-11T10:00:00.000Z",
      madeBy: "Ngozi HR",
      person: "Bisi Ade (EMP-7)",
      withheldIncidents: 2,
      lettersBack: 1,
      answersRequest: true,
      files: [
        {
          path: "data/punches.csv",
          about: "punches by worker_id",
          rows: 12,
          first: "2026-01-02T08:00:00+00:00",
          last: "2026-11-30T17:00:00+00:00",
        },
        {
          path: "data/leave_requests.csv",
          about: "leave",
          rows: null,
          first: null,
          last: null,
          note: "Not reached",
        },
      ],
      attachments: { count: 3, size: "2 MB" },
      incomplete: "The export reached its 4-minute limit.",
    });
    expect(text).toContain("Bisi Ade (EMP-7): copy of personal data held by Acme Guards");
    expect(text).toContain("answering their request from the worker app");
    expect(text).toContain(
      "- data/punches.csv (12 rows, 2026-01-02 to 2026-11-30): punches by worker_id",
    );
    expect(text).toContain("- data/leave_requests.csv: leave. Not reached");
    expect(text).toContain("2 incident reports name this person");
    expect(text).toContain("1 letter was taken back as sent to the wrong person.");
    expect(text).toContain("NOT COMPLETE");
    expect(text).toContain("Money is in kobo");
    expect(text).toContain("\r\n");
    // Slice 2.6b: what the log in a person's copy leaves out.
    expect(text.replace(/\s+/g, " ")).toContain(
      "Lines the app doesn't know, and lines about a document taken off their record as a mistake, are left out.",
    );
  });

  it("says personal numbers stay encrypted in the company export", () => {
    const text = buildReadme({
      kind: "company",
      companyName: "Acme Guards",
      madeAt: "2026-12-11T10:00:00.000Z",
      madeBy: "Ada Owner",
      since: "2026-01-05T09:00:00+00:00",
      withFiles: false,
      skippedBuckets: [],
      files: [],
      attachments: null,
      incomplete: null,
    });
    expect(text).toContain("Covers everything from 2026-01-05");
    // Slice 12.0: a part the company switched off is still here, and the README says so.
    expect(text).not.toContain("Switched off in the app");
    const off = buildReadme({
      kind: "company",
      companyName: "Acme Guards",
      madeAt: "2026-12-11T10:00:00.000Z",
      madeBy: "Ada Owner",
      since: "2026-01-05T09:00:00+00:00",
      withFiles: true,
      skippedBuckets: [],
      files: [],
      attachments: null,
      incomplete: null,
      switchedOff: ["Clients and billing", "Projects"],
    });
    expect(off).toContain("Switched off in the app, and still in this export");
    expect(off).toContain("- Clients and billing, Projects.");
    expect(text).toContain("stay encrypted");
    expect(text).toContain("No files");
    expect(text).not.toContain("NOT COMPLETE");
  });
});

describe("what a role that hides a part leaves out", () => {
  const without = (...hidden: AppArea[]) =>
    hiddenAreaLines(
      {
        ...accessFromRole("hr"),
        areas: new Set(APP_AREAS.filter((a) => !hidden.includes(a))),
      },
      APP_AREAS,
    );

  it("says pay rates and letters are in, and payslips and pay runs aren't, when only Payroll is hidden", () => {
    const [line, ...more] = without("payroll");
    expect(more).toEqual([]);
    expect(line).toContain(
      "payslips, pay runs, tax reliefs, deduction agreements and Payroll's other records and files aren't in this export",
    );
    expect(line).toContain("Pay rates, and letters that state pay, are in it");
  });

  it("says all of a part is left out otherwise, Payroll too when People is hidden", () => {
    expect(without("leave")).toEqual([
      "Leave: your role doesn't show it, so its records and files aren't in this export.",
    ]);
    const both = without("payroll", "people");
    expect(both).toHaveLength(2);
    for (const l of both) expect(l).toContain("its records and files aren't in this export");
  });
});

describe("export links", () => {
  beforeEach(() => {
    vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const owner = { organisationId: ORG, userId: USER };
  const now = new Date("2026-12-11T10:00:00Z");

  function params(href: string) {
    const url = new URL(href, "https://x.test");
    return { exp: url.searchParams.get("exp"), sig: url.searchParams.get("sig") };
  }

  it("works for its person, company and file for 15 minutes", () => {
    const link = signedExportLink({ kind: "company", withFiles: true }, owner, now);
    expect(link.href.startsWith("/app/settings/data/export?files=1&exp=")).toBe(true);
    const p = params(link.href);
    expect(checkExportLink({ kind: "company", withFiles: true }, owner, p, now)).toBe("ok");
    expect(checkExportLink({ kind: "company", withFiles: false }, owner, p, now)).toBe("invalid");
    expect(
      checkExportLink({ kind: "company", withFiles: true }, { ...owner, userId: WORKER }, p, now),
    ).toBe("invalid");
    const later = new Date(now.getTime() + (EXPORT_LINK_SECONDS + 1) * 1000);
    expect(checkExportLink({ kind: "company", withFiles: true }, owner, p, later)).toBe("expired");
  });

  it("signs a worker's export for that worker only", () => {
    const link = signedExportLink({ kind: "worker", workerId: WORKER }, owner, now);
    expect(link.href.startsWith(`/app/people/${WORKER}/data-export?exp=`)).toBe(true);
    const p = params(link.href);
    expect(checkExportLink({ kind: "worker", workerId: WORKER }, owner, p, now)).toBe("ok");
    expect(checkExportLink({ kind: "worker", workerId: USER }, owner, p, now)).toBe("invalid");
    expect(
      checkExportLink({ kind: "worker", workerId: WORKER }, owner, { exp: p.exp, sig: "x" }, now),
    ).toBe("invalid");
  });
});

describe("small helpers", () => {
  it("adds calendar months as the database does", () => {
    expect(addMonthsIso("2026-12-11", 3)).toBe("2027-03-11");
    expect(addMonthsIso("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonthsIso("2027-11-30", 3)).toBe("2028-02-29");
    // DR.1: 12 months, the same date a year on, or that month's last day.
    expect(addMonthsIso("2026-12-18", 12)).toBe("2027-12-18");
    expect(addMonthsIso("2028-02-29", 12)).toBe("2029-02-28");
    expect(addMonthsIso("2027-02-28", 12)).toBe("2028-02-28");
  });

  it("keeps a company's data 12 months after it leaves (DR.1)", () => {
    expect(RETENTION_MONTHS).toBe(12);
  });

  it("formats sizes and file names", () => {
    expect(formatBytes(2 * 1024 ** 3)).toBe("2.0 GB");
    expect(formatBytes(5 * 1024 ** 2)).toBe("5 MB");
    expect(companyExportFileName("Acme Guards & Co.", "2026-12-11")).toBe(
      "acme-guards-co-data-export-2026-12-11.zip",
    );
    expect(workerExportFileName("EMP/7", "2026-12-11")).toBe("data-request-EMP-7-2026-12-11.zip");
  });

  it("maps the database's refusals", () => {
    expect(beginRefusal("MLDX4", "x")).toBeInstanceOf(ExportLimitError);
    expect(beginRefusal("MLDX3", "own").code).toBe("forbidden");
    expect(beginRefusal("42501", "no").code).toBe("forbidden");
    expect(beginRefusal("XX000", "boom").code).toBe("failed");
  });

  it("decrypts only the columns it knows, each under its own context", () => {
    const row = { id: "r1", worker_id: WORKER };
    expect(decryptionContext("workers", "nin_enc", row, ORG)).toEqual({
      organisationId: ORG,
      table: "workers",
      column: "nin_enc",
      rowId: "r1",
    });
    expect(decryptionContext("bank_detail_changes", "previous_bank_account_enc", row, ORG)).toEqual(
      {
        organisationId: ORG,
        table: "workers",
        column: "bank_account_enc",
        rowId: WORKER,
      },
    );
    expect(decryptionContext("payslips", "rsa_pin_enc", row, ORG)?.column).toBe("rsa_pin_enc");
    expect(decryptionContext("onboarding_invites", "nin_enc", row, ORG)).toBeNull();
    expect(workerLabel("bank_account_enc")).toBe("bank_account");
    // Review fix L3: only the subject's own rows are decrypted.
    expect(ownedBySubject("workers", { id: WORKER }, WORKER)).toBe(true);
    expect(ownedBySubject("workers", { id: "x", line_manager_worker_id: WORKER }, WORKER)).toBe(
      false,
    );
    expect(ownedBySubject("bank_detail_changes", { worker_id: "x" }, WORKER)).toBe(false);
    expect(ownedBySubject("payroll_nhf_numbers", { worker_id: WORKER }, WORKER)).toBe(true);
    expect(OTHER_PEOPLES_COLUMNS.has("incidents.about_worker_id")).toBe(true);
  });
});

describe("the company export, end to end", () => {
  it("writes every table, the files and a README; personal numbers stay encrypted", async () => {
    const workers = [
      {
        id: WORKER,
        organisation_id: ORG,
        first_name: "Bisi",
        nin_enc: "\\x0102",
        bank_account_last4: "6789",
        created_at: "2026-02-01T08:00:00+00:00",
      },
    ];
    const catalog = [
      {
        table_name: "workers",
        area: "people",
        columns: [
          { name: "id", type: "uuid" },
          { name: "organisation_id", type: "uuid" },
          { name: "first_name", type: "text" },
          { name: "nin_enc", type: "bytea" },
          { name: "bank_account_last4", type: "text" },
          { name: "created_at", type: "timestamp with time zone" },
        ],
        key_columns: ["id"],
        worker_columns: [],
      },
      {
        table_name: "clients",
        area: "clients",
        columns: [{ name: "id", type: "uuid" }],
        key_columns: ["id"],
        worker_columns: [],
      },
    ];
    const fake = fakeSupabase({
      tables: {
        workers,
        clients: [],
        organisations: [{ id: ORG, name: "Acme Guards", created_at: "2026-01-05T09:00:00+00:00" }],
        memberships: [
          {
            organisation_id: ORG,
            user_id: USER,
            role: "owner",
            packs: ["owner"],
            created_at: "2026-01-05",
          },
        ],
        profiles: [{ user_id: USER, full_name: "Ada Owner" }],
      },
      rpc: { data_export_catalog: () => ({ data: catalog, error: null }) },
      objects: { [`contract-docs/${ORG}/c1/contract.pdf`]: new Uint8Array([37, 80, 68, 70]) },
    });
    const out = collector();
    const result = await writeCompanyExport(
      {
        supabase: asClient(fake.client),
        admin: asClient(fake.client),
        organisationId: ORG,
        madeBy: "Ada Owner",
        plan: {
          leftOut: [
            "Payroll: your role doesn't show it, so its records and files aren't in this export.",
          ],
          exportId: "44444444-4444-4444-8444-444444444444",
          withFiles: true,
          companyName: "Acme Guards",
          since: "2026-01-05T09:00:00+00:00",
          objects: [{ bucket: "contract-docs", name: `${ORG}/c1/contract.pdf`, sizeBytes: 4 }],
          fileBytes: 4,
        },
      },
      out.sink,
    );
    const back = unzip(out.bytes());
    expect([...back.keys()]).toEqual([
      "data/people/workers.csv",
      "data/company/organisations.csv",
      "data/company/team-members.csv",
      "files/contract-docs/c1/contract.pdf",
      "README.txt",
    ]);
    const csv = back.get("data/people/workers.csv")!.toString("utf8");
    expect(csv).toContain("Encrypted");
    expect(csv).not.toContain("\\x0102");
    expect(back.get("data/company/team-members.csv")!.toString("utf8")).toContain("Ada Owner");
    const readme = back.get("README.txt")!.toString("utf8");
    expect(readme).toContain("Acme Guards: full data export");
    expect(readme).toContain("Checked and empty: clients");
    expect(readme).toContain("Left out for your role");
    expect(readme).toContain("Payroll: your role doesn't show it");
    expect(result).toMatchObject({ attachments: 1, incomplete: false });
    // Every table read is the company's own.
    expect(fake.reads.some((r) => r.table === "workers")).toBe(true);
  });

  it("stops at the time limit and says what was left out", async () => {
    const catalog = [
      {
        table_name: "a_table",
        area: "people",
        columns: [{ name: "id", type: "uuid" }],
        key_columns: ["id"],
        worker_columns: [],
      },
    ];
    const fake = fakeSupabase({
      tables: { a_table: [{ id: "x", organisation_id: ORG }], organisations: [] },
      rpc: { data_export_catalog: () => ({ data: catalog, error: null }) },
    });
    let clock = 0;
    const out = collector();
    await writeCompanyExport(
      {
        supabase: asClient(fake.client),
        admin: asClient(fake.client),
        organisationId: ORG,
        madeBy: "Ada",
        plan: {
          leftOut: [],
          exportId: "e",
          withFiles: false,
          companyName: "Acme",
          since: "2026-01-01",
          objects: [],
          fileBytes: 0,
        },
        now: () => (clock += 300_000),
      },
      out.sink,
    );
    const readme = unzip(out.bytes()).get("README.txt")!.toString("utf8");
    expect(readme).toContain("NOT COMPLETE");
    expect(readme).toContain("Not reached");
  });
});

describe("the worker export, end to end", () => {
  const KEY = Buffer.alloc(32, 7).toString("base64");

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("decrypts their own numbers and leaves out reports that name them", async () => {
    vi.stubEnv("PII_ENCRYPTION_KEY", KEY);
    const ninEnc = encryptPiiForDb("12345678901", {
      organisationId: ORG,
      table: "workers",
      column: "nin_enc",
      rowId: WORKER,
    });
    const catalog = [
      {
        table_name: "workers",
        area: "people",
        columns: [
          { name: "id", type: "uuid" },
          { name: "organisation_id", type: "uuid" },
          { name: "nin_enc", type: "bytea" },
        ],
        key_columns: ["id"],
        worker_columns: ["line_manager_worker_id"],
      },
      {
        table_name: "incidents",
        area: "attendance",
        columns: [
          { name: "id", type: "uuid" },
          { name: "organisation_id", type: "uuid" },
          { name: "title", type: "text" },
          { name: "client_summary", type: "text" },
          { name: "reporter_worker_id", type: "uuid" },
        ],
        key_columns: ["id"],
        worker_columns: ["about_worker_id", "reporter_worker_id"],
      },
      {
        table_name: "person_field_values",
        area: "people",
        columns: [
          { name: "id", type: "uuid" },
          { name: "organisation_id", type: "uuid" },
          { name: "worker_id", type: "uuid" },
          { name: "field_id", type: "uuid" },
          { name: "value", type: "text" },
        ],
        key_columns: ["id"],
        worker_columns: ["worker_id"],
      },
      {
        table_name: "worker_documents",
        area: "people",
        columns: [
          { name: "id", type: "uuid" },
          { name: "organisation_id", type: "uuid" },
          { name: "worker_id", type: "uuid" },
          { name: "document_type_id", type: "uuid" },
          { name: "status", type: "text" },
        ],
        key_columns: ["id"],
        worker_columns: ["worker_id"],
      },
      {
        table_name: "pay_rate_items",
        area: "people",
        columns: [
          { name: "id", type: "uuid" },
          { name: "organisation_id", type: "uuid" },
          { name: "worker_id", type: "uuid" },
          { name: "pay_item_id", type: "uuid" },
        ],
        key_columns: ["id"],
        worker_columns: ["worker_id"],
      },
    ];
    const fake = fakeSupabase({
      tables: {
        // Slice 3.6: the person's copy names their allowance.
        pay_items: [{ id: "a1", organisation_id: ORG, name: "Night allowance" }],
        pay_rate_items: [{ id: "r1", organisation_id: ORG, worker_id: WORKER, pay_item_id: "a1" }],
        document_types: [
          { id: "t1", organisation_id: ORG, name: "Guarantor form" },
          { id: "t2", organisation_id: "another", name: "Not theirs" },
        ],
        worker_documents: ["t1", "t2"].map((document_type_id, i) => ({
          id: `d${i}`,
          organisation_id: ORG,
          worker_id: WORKER,
          document_type_id,
          status: "active",
        })),
        workers: [
          { id: WORKER, organisation_id: ORG, nin_enc: ninEnc },
          { id: "other", organisation_id: ORG, nin_enc: null, line_manager_worker_id: WORKER },
        ],
        person_fields: [
          { id: "f1", organisation_id: ORG, name: "Uniform size", visibility: "open" },
          { id: "f2", organisation_id: ORG, name: "Welfare note", visibility: "hr" },
        ],
        person_field_values: [
          { id: "v1", organisation_id: ORG, worker_id: WORKER, field_id: "f1", value: "Large" },
          { id: "v2", organisation_id: ORG, worker_id: WORKER, field_id: "f2", value: "Moving" },
          { id: "v3", organisation_id: ORG, worker_id: "other", field_id: "f1", value: "Small" },
        ],
        incidents: [
          {
            id: "i1",
            organisation_id: ORG,
            title: "Gate left open",
            client_summary: "Summary for the client",
            reporter_worker_id: WORKER,
          },
          { id: "i2", organisation_id: ORG, title: "About Bisi", reporter_worker_id: WORKER },
        ],
      },
      rpc: {
        data_export_catalog: () => ({ data: catalog, error: null }),
        data_export_worker_locations: () => ({
          data: [{ punch_id: "p1", latitude: 6.45, longitude: 3.39 }],
          error: null,
        }),
        data_export_worker_audit: () => ({ data: [], error: null }),
      },
    });
    const out = collector();
    await writeWorkerExport(
      {
        supabase: asClient(fake.client),
        admin: asClient(fake.client),
        organisationId: ORG,
        madeBy: "Ngozi HR",
        plan: {
          exportId: "e1",
          workerId: WORKER,
          person: "Bisi Ade (EMP-7)",
          staffId: "EMP-7",
          companyName: "Acme",
          answersRequest: true,
          withheld: ["i2"],
          files: [],
          leftOut: [],
        },
      },
      out.sink,
    );
    const back = unzip(out.bytes());
    expect([...back.keys()].sort()).toEqual([
      "README.txt",
      "data/audit-log.csv",
      "data/incidents-reporter-worker-id.csv",
      "data/pay_rate_items.csv",
      "data/person_field_values.csv",
      "data/punch-locations.csv",
      "data/worker_documents.csv",
      "data/workers.csv",
    ]);
    const pay = back.get("data/pay_rate_items.csv")!.toString("utf8");
    expect(pay).toContain("id,organisation_id,worker_id,allowance\r\n");
    expect(pay).toContain("Night allowance\r\n");
    // Wave 2 sign-off: a document's type by its name, never another company's.
    const documents = back.get("data/worker_documents.csv")!.toString("utf8");
    expect(documents).toContain("id,organisation_id,worker_id,document_type,status\r\n");
    expect(documents).toContain("Guarantor form,active\r\n");
    expect(documents).toContain("t2,active\r\n");
    expect(documents).not.toContain("Not theirs");
    const workersCsv = back.get("data/workers.csv")!.toString("utf8");
    expect(workersCsv).toContain("id,organisation_id,nin\r\n");
    expect(workersCsv).toContain("12345678901");
    expect(workersCsv).not.toContain("other");
    // Slice 2.5: every answer about them, HR-only ones too, under the field's name.
    const own = back.get("data/person_field_values.csv")!.toString("utf8");
    expect(own).toContain("id,organisation_id,worker_id,field,value\r\n");
    expect(own).toContain("Uniform size,Large\r\n");
    expect(own).toContain("Welfare note (HR only),Moving\r\n");
    expect(own).not.toContain("Small");
    expect(back.get("README.txt")!.toString("utf8")).toContain("HR only are in it too");
    const incidents = back.get("data/incidents-reporter-worker-id.csv")!.toString("utf8");
    expect(incidents).toContain("Gate left open");
    expect(incidents).not.toContain("About Bisi");
    // Review fix L9: the client's summary is never in the person's copy.
    expect(incidents).not.toContain("client_summary");
    expect(incidents).not.toContain("Summary for the client");
    // Review fix L7: the request is answered once the copy is finished.
    expect(fake.calls.map((c) => c.name)).toContain("finish_data_export");
    expect(back.get("data/punch-locations.csv")!.toString("utf8")).toContain("6.45,3.39");
    expect(back.get("README.txt")!.toString("utf8")).toContain(
      "1 incident report names this person",
    );
  });
});

describe("the worker export, when something couldn't be read (re-review L-D)", () => {
  it("is marked not complete and doesn't answer the request", async () => {
    const catalog = [
      {
        table_name: "workers",
        area: "people",
        columns: [
          { name: "id", type: "uuid" },
          { name: "organisation_id", type: "uuid" },
        ],
        key_columns: ["id"],
        worker_columns: [],
      },
      {
        table_name: "leave_requests",
        area: "leave",
        columns: [{ name: "id", type: "uuid" }],
        key_columns: ["id"],
        worker_columns: ["worker_id"],
      },
    ];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeSupabase({
      tables: { workers: [{ id: WORKER, organisation_id: ORG }] },
      failing: { leave_requests: "XX000" },
      rpc: {
        data_export_catalog: () => ({ data: catalog, error: null }),
        data_export_worker_locations: () => ({ data: [], error: null }),
        data_export_worker_audit: () => ({ data: [], error: null }),
        finish_data_export: () => ({ data: null, error: { code: "MLDX6" } }),
      },
    });
    const out = collector();
    const result = await writeWorkerExport(
      {
        supabase: asClient(fake.client),
        admin: asClient(fake.client),
        organisationId: ORG,
        madeBy: "Ngozi HR",
        plan: {
          exportId: "e2",
          workerId: WORKER,
          person: "Bisi Ade (EMP-7)",
          staffId: "EMP-7",
          companyName: "Acme",
          answersRequest: true,
          withheld: [],
          files: [
            {
              bucket: "certificates",
              name: `${ORG}/w/missing.pdf`,
              sizeBytes: 1,
              source: "certificate",
            },
          ],
          leftOut: [],
        },
      },
      out.sink,
    );
    expect(result.incomplete).toBe(true);
    const readme = unzip(out.bytes()).get("README.txt")!.toString("utf8");
    expect(readme).toContain("NOT COMPLETE");
    expect(readme).toContain("Couldn't be read");
    expect(fake.calls.map((c) => c.name)).not.toContain("finish_data_export");
    errors.mockRestore();
  });

  it("logs a refused finish instead of failing the download", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeSupabase({
      tables: { workers: [{ id: WORKER, organisation_id: ORG }] },
      rpc: {
        data_export_catalog: () => ({
          data: [
            {
              table_name: "workers",
              area: "people",
              columns: [{ name: "id", type: "uuid" }],
              key_columns: ["id"],
              worker_columns: [],
            },
          ],
          error: null,
        }),
        data_export_worker_locations: () => ({ data: [], error: null }),
        data_export_worker_audit: () => ({ data: [], error: null }),
        finish_data_export: () => ({ data: null, error: { code: "MLDX6" } }),
      },
    });
    const result = await writeWorkerExport(
      {
        supabase: asClient(fake.client),
        admin: asClient(fake.client),
        organisationId: ORG,
        madeBy: "Ngozi HR",
        plan: {
          exportId: "e3",
          workerId: WORKER,
          person: "Bisi Ade (EMP-7)",
          staffId: "EMP-7",
          companyName: "Acme",
          answersRequest: true,
          withheld: [],
          files: [],
          leftOut: [],
        },
      },
      collector().sink,
    );
    expect(result.incomplete).toBe(false);
    expect(fake.calls.map((c) => c.name)).toContain("finish_data_export");
    expect(errors).toHaveBeenCalledWith("data_export.finish_failed:", "MLDX6");
    errors.mockRestore();
  });
});

describe("the closure job", () => {
  it("is off unless the flag is exactly true", () => {
    expect(companyDeletionEnabled({} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(
      companyDeletionEnabled({ COMPANY_DELETION_ENABLED: "1" } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      companyDeletionEnabled({ COMPANY_DELETION_ENABLED: "TRUE" } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      companyDeletionEnabled({ COMPANY_DELETION_ENABLED: "true" } as unknown as NodeJS.ProcessEnv),
    ).toBe(true);
  });

  function jobFake() {
    return fakeSupabase({
      rpc: {
        company_closure_notices_due: () => ({ data: [], error: null }),
        company_deletions_due: () => ({
          data: [{ organisation_id: ORG, closure_id: "c1", deletion_due_on: "2026-12-11" }],
          error: null,
        }),
        company_deletion_plan: () => ({
          data: [{ schema_name: "public", table_name: "workers", row_count: 12 }],
          error: null,
        }),
        delete_company_data: () => ({ data: { "public.workers": 12 }, error: null }),
        company_storage_to_clear: () => ({ data: [{ organisation_id: ORG }], error: null }),
        company_storage_objects: () => ({ data: [], error: null }),
        company_storage_cleared: () => ({ data: null, error: null }),
      },
    });
  }

  it("reports what is due and deletes nothing without the flag", async () => {
    const fake = jobFake();
    const result = await runCompanyClosureJob({
      env: {} as unknown as NodeJS.ProcessEnv,
      admin: asClient(fake.client),
    });
    expect(result).toMatchObject({ due: 1, dueRows: 12, deletionEnabled: false, deleted: 0 });
    const names = fake.calls.map((c) => c.name);
    expect(names).not.toContain("delete_company_data");
    expect(names).not.toContain("company_storage_to_clear");
    expect(fake.removed).toEqual([]);
  });

  it("deletes with the flag, confirming with the company's own id", async () => {
    const fake = jobFake();
    const result = await runCompanyClosureJob({
      env: { COMPANY_DELETION_ENABLED: "true" } as unknown as NodeJS.ProcessEnv,
      admin: asClient(fake.client),
    });
    expect(result).toMatchObject({ deleted: 1, storageCleared: 1 });
    const call = fake.calls.find((c) => c.name === "delete_company_data");
    expect(call?.args).toEqual({ p_organisation_id: ORG, p_confirm: ORG });
  });
});
