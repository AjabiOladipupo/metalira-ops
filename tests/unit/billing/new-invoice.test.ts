/** Slice 13.6: what "New invoice" offers, by role, kind of company and the parts switched on. */
import { describe, expect, it, vi } from "vitest";

import { accessFromRole, BILLING_AREAS, type Access } from "@/lib/access";
import { newInvoiceRoutes, type NewInvoiceFacts } from "@/lib/billing/new-invoice";
import { ALL_MODULES_ON } from "@/lib/modules";
import { loadNewInvoiceRoutes } from "@/server/business/invoicing/new-invoice";

const facts = (over: Partial<NewInvoiceFacts> = {}): NewInvoiceFacts => ({
  canDraft: true,
  opensReadyToBill: true,
  services: true,
  depositPosted: true,
  jobContracts: [{ clientId: "c", contractId: "k" }],
  clientProjects: true,
  logsCosts: true,
  ...over,
});
const ids = (f: NewInvoiceFacts) => newInvoiceRoutes(f).map((r) => r.id);

describe("newInvoiceRoutes", () => {
  it("offers every way there is, the usual one first, each with when to use it", () => {
    const routes = newInvoiceRoutes(facts());
    expect(routes.map((r) => r.id)).toEqual(["work", "deposit", "final", "job", "stage", "cost"]);
    for (const r of routes) {
      expect(r.when, r.id).toMatch(/^For .*\.$/);
      expect(r.href, r.id).toMatch(/^\/app\//);
    }
  });

  it("keeps deposits to services companies, and the final invoice to one with a deposit", () => {
    expect(ids(facts({ services: false }))).toEqual(["work", "job", "stage", "cost"]);
    expect(ids(facts({ depositPosted: false }))).not.toContain("final");
  });

  it("goes straight to the job form for one contract, and to the clients for several", () => {
    const job = (n: number) =>
      newInvoiceRoutes(
        facts({
          jobContracts: Array.from({ length: n }, (_, i) => ({
            clientId: `c${i}`,
            contractId: `k${i}`,
          })),
        }),
      ).find((r) => r.id === "job");
    expect(job(0)).toBeUndefined();
    expect(job(1)!.href).toBe("/app/clients/c0/contracts/k0/jobs/new");
    expect(job(2)!.href).toBe("/app/clients");
  });

  it("offers nothing to someone who can't draft, or to a person who can't open the queue", () => {
    expect(ids(facts({ canDraft: false }))).toEqual([]);
    expect(ids(facts({ opensReadyToBill: false }))).not.toEqual(
      expect.arrayContaining(["work", "final"]),
    );
  });
});

describe("loadNewInvoiceRoutes", () => {
  /** Every table answers with one row, so what is left out is left out by access alone. */
  const supabase = (fail = false) => {
    const from = vi.fn((table: string) => {
      const row = { id: "k", client_id: "c", business_type: "services" };
      const result = fail
        ? { data: null, error: { code: "XX000" } }
        : { data: table === "organisations" ? row : [row], error: null };
      const query: Record<string, unknown> = {
        then: (resolve: (v: unknown) => void) => resolve(result),
        maybeSingle: () => Promise.resolve(result),
      };
      for (const m of ["select", "eq", "neq", "lte", "limit"]) query[m] = () => query;
      return query;
    });
    return { from };
  };
  const load = (access: Access, appMode: "simple" | "full" = "full", client = supabase()) =>
    loadNewInvoiceRoutes(client as never, "org", {
      access,
      modules: ALL_MODULES_ON,
      appMode,
      today: "2026-12-23",
    }).then((r) => r.map((x) => x.id));

  it("follows the role: Finance runs no projects, admins and HR draft nothing", async () => {
    expect(await load(accessFromRole("owner"))).toEqual([
      "work",
      "deposit",
      "final",
      "job",
      "stage",
      "cost",
    ]);
    expect(await load(accessFromRole("finance"))).toEqual([
      "work",
      "deposit",
      "final",
      "job",
      "cost",
    ]);
    const client = supabase();
    expect(await load(accessFromRole("admin"), "full", client)).toEqual([]);
    expect(client.from).not.toHaveBeenCalled();
  });

  it("follows a custom role's areas and the parts switched off", async () => {
    const role = accessFromRole("custom", {
      role: { id: "r", name: "Billing helper" },
      packs: ["finance"],
      areas: ["invoices"],
      liraEnabled: false,
    });
    expect(await load(role)).toEqual(["deposit"]);
    const noProjects = accessFromRole("owner", undefined, ["projects"]);
    expect(await load(noProjects)).not.toContain("stage");
    expect(await load(accessFromRole("owner", undefined, BILLING_AREAS))).not.toContain("work");
  });

  it("leaves Costs out in Simple mode, as the menu does", async () => {
    expect(await load(accessFromRole("owner"), "simple")).not.toContain("cost");
  });

  it("still offers approved work when the smaller reads fail", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await load(accessFromRole("owner"), "full", supabase(true))).toEqual(["work", "cost"]);
  });
});
