/**
 * Slice 6.4b: XLSX files whose zip uses data descriptors (general-purpose flag bit 3), as
 * streaming writers and the bank's export write them. The reader extracts the entries through
 * the central directory under the zip-bomb guard and repacks them for the parser; the people
 * import shares the reader. The guard's extraction also checks every entry's declared size,
 * CRC-32 and name.
 */
import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { readImportFile } from "@/server/people/import/read-file";
import { readXlsxRows } from "@/server/people/import/xlsx";
import {
  extractZipEntries,
  isSafeEntryName,
  packStoredZip,
} from "@/server/people/import/zip-guard";

import { streamingXlsx, zipWithDataDescriptors } from "../helpers/streaming-xlsx";

const limits = { maxEntries: 10, maxExpandedBytes: 1024 * 1024 };
const enc = new TextEncoder();

describe("readXlsxRows with data descriptors", () => {
  it.each([true, false])("reads the sheet (sizes in the local header: %s)", async (localSizes) => {
    const bytes = streamingXlsx(
      [
        ["Name", "Amount", "When"],
        ["Ada Pilot", { n: "1234.5599999999999" }, { n: "46327.604166666664" }],
      ],
      { localSizes },
    );
    expect(await readXlsxRows(bytes)).toEqual({
      ok: true,
      rows: [
        ["Name", "Amount", "When"],
        ["Ada Pilot", "1234.5599999999999", "46327.604166666664"],
      ],
      numeric: [
        [false, false, false],
        [false, true, true],
      ],
    });
  });

  it("serves the people import too", async () => {
    const bytes = streamingXlsx([
      ["employee_id", "first_name"],
      ["E001", "Ada"],
    ]);
    const result = await readImportFile({ name: "staff.xlsx", bytes });
    expect(result).toMatchObject({
      ok: true,
      format: "xlsx",
      rows: [
        ["employee_id", "first_name"],
        ["E001", "Ada"],
      ],
    });
  });

  it("still refuses a data-descriptor bomb before parsing", async () => {
    const bomb = zipWithDataDescriptors([
      ["xl/worksheets/sheet1.xml", new Uint8Array(60 * 1024 * 1024)],
    ]);
    expect(await readXlsxRows(bomb)).toEqual({ ok: false, reason: "too_large" });
  });
});

describe("extractZipEntries", () => {
  it("returns the kept entries, inflated and checked", () => {
    const zip = zipWithDataDescriptors([
      ["a.xml", enc.encode("<a/>")],
      ["docProps/thumbnail.jpeg", new Uint8Array(10)],
    ]);
    const result = extractZipEntries(zip, limits, (name) => name.endsWith(".xml"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...result.entries.keys()]).toEqual(["a.xml"]);
    expect(new TextDecoder().decode(result.entries.get("a.xml"))).toBe("<a/>");
  });

  it.each(["../evil.xml", "/abs.xml", "C:/win.xml", "xl\\sheet.xml", "a/./b.xml", "a\u0000.xml"])(
    "refuses the entry name %j",
    (name) => {
      expect(isSafeEntryName(name)).toBe(false);
      const zip = zipWithDataDescriptors([[name, enc.encode("<a/>")]]);
      expect(extractZipEntries(zip, limits, () => true)).toEqual({
        ok: false,
        reason: "unsupported",
      });
    },
  );

  it("accepts ordinary part names", () => {
    for (const name of ["[Content_Types].xml", "_rels/.rels", "xl/worksheets/sheet1.xml"]) {
      expect(isSafeEntryName(name)).toBe(true);
    }
  });

  it("refuses an entry whose CRC-32 or declared size doesn't match its data", () => {
    const zip = zipWithDataDescriptors([["a.xml", enc.encode("<a/>")]]);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const central = zip.length - 22 - (46 + "a.xml".length);
    const badCrc = zip.slice();
    new DataView(badCrc.buffer).setUint32(
      central + 16,
      view.getUint32(central + 16, true) ^ 1,
      true,
    );
    expect(extractZipEntries(badCrc, limits, () => true)).toEqual({ ok: false, reason: "not_zip" });
    const badSize = zip.slice();
    new DataView(badSize.buffer).setUint32(central + 24, 3, true);
    expect(extractZipEntries(badSize, limits, () => true)).toEqual({
      ok: false,
      reason: "not_zip",
    });
  });

  it("refuses declared sizes past the cap before inflating anything", () => {
    const zip = zipWithDataDescriptors([["a.xml", deflateRawSync(new Uint8Array(10))]]);
    const central = zip.length - 22 - (46 + "a.xml".length);
    new DataView(zip.buffer).setUint32(central + 24, 2 * 1024 * 1024, true);
    expect(extractZipEntries(zip, limits, () => true)).toEqual({
      ok: false,
      reason: "too_large",
    });
  });

  it("refuses two entries with one name", () => {
    const zip = zipWithDataDescriptors([
      ["a.xml", enc.encode("<a/>")],
      ["a.xml", enc.encode("<b/>")],
    ]);
    expect(extractZipEntries(zip, limits, () => true)).toEqual({ ok: false, reason: "not_zip" });
  });

  it("refuses names that differ only in case, and names that aren't UTF-8", () => {
    const cased = zipWithDataDescriptors([
      ["xl/worksheets/sheet1.xml", enc.encode("<a/>")],
      ["xl/worksheets/Sheet1.xml", enc.encode("<b/>")],
    ]);
    expect(extractZipEntries(cased, limits, () => true)).toEqual({ ok: false, reason: "not_zip" });
    const bad = zipWithDataDescriptors([["aé.xml", enc.encode("<a/>")]]);
    // Overwrite the two UTF-8 bytes of the accent with an invalid sequence, in both headers.
    for (let i = 0; i + 1 < bad.length; i += 1) {
      if (bad[i] === 0xc3 && bad[i + 1] === 0xa9) {
        bad[i] = 0xff;
        bad[i + 1] = 0xfe;
      }
    }
    expect(extractZipEntries(bad, limits, () => true)).toEqual({
      ok: false,
      reason: "unsupported",
    });
  });

  it("stops an entry that lies about its size one byte past what it declared", () => {
    const zip = zipWithDataDescriptors([["a.xml", new Uint8Array(512 * 1024)]]);
    const central = zip.length - 22 - (46 + "a.xml".length);
    new DataView(zip.buffer).setUint32(central + 24, 10, true);
    expect(extractZipEntries(zip, limits, () => true)).toEqual({ ok: false, reason: "not_zip" });
  });

  it("refuses too many entries and an unknown compression method", () => {
    const many = zipWithDataDescriptors(
      Array.from(
        { length: 11 },
        (_, i) => [`p${i}.xml`, enc.encode("<a/>")] as [string, Uint8Array],
      ),
    );
    expect(extractZipEntries(many, limits, () => true)).toEqual({ ok: false, reason: "too_large" });
    const method = zipWithDataDescriptors([["a.xml", enc.encode("<a/>")]]);
    const central = method.length - 22 - (46 + "a.xml".length);
    new DataView(method.buffer).setUint16(central + 10, 14, true);
    new DataView(method.buffer).setUint16(8, 14, true);
    expect(extractZipEntries(method, limits, () => true)).toEqual({
      ok: false,
      reason: "unsupported",
    });
  });

  it("repacks entries into a plain zip the guard reads back", () => {
    const entries = new Map([
      ["a.xml", enc.encode("<a/>")],
      ["b/c.xml", enc.encode("<c>text</c>")],
    ]);
    const back = extractZipEntries(packStoredZip(entries), limits, () => true);
    expect(back.ok && [...back.entries].map(([k, v]) => [k, new TextDecoder().decode(v)])).toEqual([
      ["a.xml", "<a/>"],
      ["b/c.xml", "<c>text</c>"],
    ]);
  });
});
