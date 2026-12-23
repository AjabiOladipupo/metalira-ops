// Slice 13.1: a payroll problem opens the person at the section that fixes it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { activationFixLink } from "@/lib/activation";
import {
  anomalyFixLinks,
  isTaxRecordAnomaly,
  workerFixHref,
  type WorkerFix,
} from "@/lib/worker-fix-link";

const name = (id: string) => (id === "w-1" ? "Ada Obi" : "Bola Musa");
const link = (
  code: string,
  detail: Record<string, unknown> = {},
  workerId: string | null = "w-1",
  offerTaxRecords = true,
) => anomalyFixLinks({ code, workerId, detail }, name, offerTaxRecords);

describe("anomalyFixLinks", () => {
  it.each([
    ["no_pay_rate", "/app/people/w-1?tab=pay#pay"],
    ["bank_missing", "/app/people/w-1?tab=pay#bank"],
    ["bank_in_hold", "/app/people/w-1?tab=pay#bank"],
    ["no_tax_state", "/app/people/w-1/edit#tax"],
    ["no_pension_details", "/app/people/w-1/edit#tax"],
    ["no_rostered_days", "/app/people/w-1/edit#job"],
    ["no_opening_balance", "/app/people/w-1?tab=pay#tax"],
  ])("%s opens %s", (code, href) => {
    expect(link(code).map((l) => l.href)).toEqual([href]);
  });

  it("a shared account opens each person, by name", () => {
    expect(link("bank_shared", { worker_ids: ["w-1", "w-2", 3] }, null)).toEqual([
      { label: "Open Ada Obi's bank details", href: "/app/people/w-1?tab=pay#bank" },
      { label: "Open Bola Musa's bank details", href: "/app/people/w-2?tab=pay#bank" },
    ]);
  });

  it("offers nothing for a problem that isn't on a person's page, or has no person", () => {
    expect(link("net_below_zero")).toEqual([]);
    expect(link("no_pay_rate", {}, null)).toEqual([]);
  });

  it("offers the tax records only when asked to: a draft, and whoever prepares it (review M1, L1)", () => {
    for (const code of ["no_opening_balance", "rent_relief_unverified", "nhf_not_deducted"]) {
      expect(isTaxRecordAnomaly(code), code).toBe(true);
      expect(link(code), code).toHaveLength(1);
      expect(link(code, {}, "w-1", false), code).toEqual([]);
    }
    expect(isTaxRecordAnomaly("bank_missing")).toBe(false);
    expect(link("bank_missing", {}, "w-1", false)).toHaveLength(1);
  });

  it("every section it opens is on the page", () => {
    const part = (name: string) =>
      readFileSync(`src/app/app/people/_components/${name}.tsx`, "utf8");
    // Slice 13.5: the page's sections are in its tabs' own files.
    const page = part("person-pay") + part("person-more") + part("pay-exclusion-section");
    const form = part("worker-form");
    const reliefs = part("tax-reliefs");
    for (const fix of ["pay", "bank", "reliefs", "tax", "job", "end", "paid_here"] as WorkerFix[]) {
      const [path, id] = workerFixHref("w", fix).split("#");
      const source = path!.endsWith("/edit") ? form : page + reliefs;
      expect(source, fix).toContain(`id="${id}"`);
    }
  });
});

describe("activationFixLink", () => {
  it("opens the part of the contract each check is about", () => {
    const at = (code: Parameters<typeof activationFixLink>[0]) =>
      activationFixLink(code, "c-1", "k-1")?.href;
    expect(at("MLCT6")).toMatch(/^\/app\/clients\/c-1\/contracts\/k-1\?tab=/);
    expect(at("MLCT4")).toMatch(/^\/app\/clients\/c-1\/contracts\/k-1\?tab=/);
    expect(at("MLCT4")).not.toBe(at("MLCT6"));
  });
});
