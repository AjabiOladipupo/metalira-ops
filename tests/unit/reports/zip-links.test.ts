/**
 * Slice L2.12: the accountant pack's ZIP writer and the short-lived download links.
 *
 * - The ZIP unzips to the same bytes (read back here with inflateRawSync and the CRC), the same
 *   content gives the same bytes, and an unsafe or repeated name is refused.
 * - A link works only for the person and company it was signed for, only for that file, and only
 *   for 15 minutes; a changed month, year, client or signature is refused.
 */
import { inflateRawSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isLiraDownloadHref, liraDownloadIn } from "@/lib/lira";
import {
  checkReportLink,
  REPORT_LINK_SECONDS,
  signedReportLink,
  type ReportFile,
} from "@/server/reports/links";
import { crc32, zipFiles } from "@/server/reports/zip";

function unzip(bytes: Uint8Array): Map<string, string> {
  const buf = Buffer.from(bytes);
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(endAt).toBeGreaterThan(0);
  const count = buf.readUInt16LE(endAt + 10);
  let at = buf.readUInt32LE(endAt + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(at)).toBe(0x02014b50);
    const crc = buf.readUInt32LE(at + 16);
    const packedSize = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("ascii");
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = inflateRawSync(buf.subarray(start, start + packedSize));
    expect(raw.length).toBe(size);
    expect(crc32(raw)).toBe(crc);
    out.set(name, raw.toString("utf8"));
    at += 46 + nameLen;
  }
  return out;
}

describe("zipFiles", () => {
  it("unzips to the same files", () => {
    const files = [
      { name: "README.txt", content: "Accountant pack for 2026\r\n" },
      { name: "invoices.csv", content: "﻿Invoice,Total\r\nINV-0412,642312.50\r\n" },
    ];
    const zip = zipFiles(files, "2026-12-04");
    const back = unzip(zip);
    expect([...back.keys()]).toEqual(["README.txt", "invoices.csv"]);
    expect(back.get("invoices.csv")).toBe(files[1]!.content);
    expect(zipFiles(files, "2026-12-04")).toEqual(zip);
  });

  it("knows the CRC-32 check value", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  it("refuses names that climb, start at the root or repeat", () => {
    for (const name of ["../x.csv", "/x.csv", "a/b.csv", ".hidden", "", "x y.csv"]) {
      expect(() => zipFiles([{ name, content: "" }], "2026-12-04")).toThrow(RangeError);
    }
    expect(() =>
      zipFiles(
        [
          { name: "a.csv", content: "" },
          { name: "a.csv", content: "" },
        ],
        "2026-12-04",
      ),
    ).toThrow(RangeError);
  });
});

describe("report links", () => {
  const ORG = "11111111-1111-4111-8111-111111111111";
  const USER = "22222222-2222-4222-8222-222222222222";
  const CLIENT = "33333333-3333-4333-8333-333333333333";
  const owner = { organisationId: ORG, userId: USER };
  const now = new Date("2026-12-04T10:00:00Z");
  const service: ReportFile = { kind: "service", clientId: CLIENT, month: "2026-11" };

  beforeEach(() => {
    vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function parts(href: string): { exp: string; sig: string } {
    const q = new URL(href, "https://example.test").searchParams;
    return { exp: q.get("exp")!, sig: q.get("sig")! };
  }

  it("signs a link the panel accepts, working for 15 minutes", () => {
    const link = signedReportLink(service, owner, now);
    expect(link.href.startsWith(`/app/reports/service/${CLIENT}?month=2026-11&exp=`)).toBe(true);
    expect(isLiraDownloadHref(link.href)).toBe(true);
    expect(Date.parse(link.expiresAt) - now.getTime()).toBe(REPORT_LINK_SECONDS * 1000);
    expect(checkReportLink(service, owner, parts(link.href), now)).toBe("ok");
    const pack = signedReportLink({ kind: "accountant", year: "2026" }, owner, now);
    expect(pack.href.startsWith("/app/reports/accountant?year=2026&exp=")).toBe(true);
    expect(isLiraDownloadHref(pack.href)).toBe(true);
    expect(
      liraDownloadIn({
        href: pack.href,
        label: "Accountant pack, 2026",
        format: "ZIP",
        expiresAt: pack.expiresAt,
      }),
    ).not.toBeNull();
  });

  it("expires after 15 minutes", () => {
    const link = signedReportLink(service, owner, now);
    const later = new Date(now.getTime() + (REPORT_LINK_SECONDS + 1) * 1000);
    expect(checkReportLink(service, owner, parts(link.href), later)).toBe("expired");
  });

  it("refuses another person, company, client, month, kind or a changed signature", () => {
    const p = parts(signedReportLink(service, owner, now).href);
    expect(checkReportLink(service, { ...owner, userId: CLIENT }, p, now)).toBe("invalid");
    expect(checkReportLink(service, { ...owner, organisationId: CLIENT }, p, now)).toBe("invalid");
    expect(checkReportLink({ ...service, clientId: ORG }, owner, p, now)).toBe("invalid");
    expect(checkReportLink({ ...service, month: "2026-10" }, owner, p, now)).toBe("invalid");
    expect(checkReportLink({ kind: "accountant", year: "2026" }, owner, p, now)).toBe("invalid");
    const flipped = `${p.sig.slice(0, -1)}${p.sig.endsWith("A") ? "B" : "A"}`;
    expect(checkReportLink(service, owner, { ...p, sig: flipped }, now)).toBe("invalid");
    expect(checkReportLink(service, owner, { exp: "abc", sig: p.sig }, now)).toBe("invalid");
  });

  it("refuses an expiry pushed further than a link could ever have", () => {
    const far = String(Math.floor(now.getTime() / 1000) + REPORT_LINK_SECONDS * 10);
    const p = parts(signedReportLink(service, owner, now).href);
    expect(checkReportLink(service, owner, { exp: far, sig: p.sig }, now)).toBe("invalid");
  });

  it("the panel shows only the two download routes", () => {
    expect(isLiraDownloadHref("/app/reports/accountant?year=2026")).toBe(false);
    expect(
      isLiraDownloadHref("https://evil.test/app/reports/accountant?year=2026&exp=1&sig=x"),
    ).toBe(false);
    expect(
      liraDownloadIn({ href: "/app/people", label: "x", format: "PDF", expiresAt: "" }),
    ).toBeNull();
  });
});
