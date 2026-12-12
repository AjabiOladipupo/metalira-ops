/**
 * Slice L2.12 (decisions 31 and 41): Lira's two download reads and the dispatcher's download
 * channel.
 *
 * - The service report read is for owner, super admin and ops_manager; the pack for owner, super
 *   admin and Finance. Others are refused before anything is read.
 * - The client is matched by name; no match or several are refused with names to pick from.
 *   A future month or year is refused; with none given, the previous month and this year.
 * - The link is signed for the person asking; the model never sees it: the dispatcher takes it
 *   out of the result and the toolbox hands it to the panel.
 * - What the file holds follows the role (sections and files), and the note says Lira never
 *   emails it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ALL_MODULES_ON } from "@/lib/modules";
import { findCapability } from "@/server/capabilities/registry";
import type { ReadContext } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import {
  accountantPackLink,
  accountantPackSections,
  serviceReportLink,
  serviceReportSections,
} from "@/server/lira/reads/downloads";
import { accessFromRole } from "@/lib/access";
import {
  createLiraToolbox,
  runLiraRead,
  takeDownload,
  type LiraToolContext,
} from "@/server/lira/tools";
import type { ManagerRole } from "@/lib/roles";
import { checkReportLink } from "@/server/reports/links";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const COAST = "00000000-0000-4000-8000-0000000000c1";
const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];

const CLIENTS = [
  { id: COAST, name: "Coastline Logistics Ltd" },
  { id: "00000000-0000-4000-8000-0000000000c2", name: "Apapa Foods Ltd" },
  { id: "00000000-0000-4000-8000-0000000000c3", name: "Apapa Ports Ltd" },
];

const deps = {
  clients: async () => CLIENTS,
  today: async () => "2026-12-04",
  now: () => new Date("2026-12-04T10:00:00Z"),
};

function readCtx(role: ManagerRole): ReadContext {
  return {
    supabase,
    organisationId: ORG,
    viewer: { userId: USER, role, modules: ALL_MODULES_ON, businessType: "workforce" },
  };
}

function q(href: string) {
  const p = new URL(href, "https://example.test").searchParams;
  return { exp: p.get("exp")!, sig: p.get("sig")! };
}

beforeEach(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("reports.service_report_link", () => {
  it("is registered for owner, super admin and ops_manager", () => {
    const cap = findCapability("reports.service_report_link")!;
    expect(cap.kind).toBe("read");
    expect(cap.agent).toBe(true);
    expect([...cap.roles].sort()).toEqual(["ops_manager", "owner", "super_admin"]);
  });

  it("signs a link for the person asking, for last month by default", async () => {
    const out = await serviceReportLink(readCtx("ops_manager"), { client: "coastline" }, deps);
    expect(out.client).toBe("Coastline Logistics Ltd");
    expect(out.month).toBe("November 2026");
    expect(out.download.format).toBe("PDF");
    expect(out.download.label).toBe("Service report, Coastline Logistics Ltd, November 2026");
    expect(out.note).toContain("never emails");
    const file = { kind: "service", clientId: COAST, month: "2026-11" } as const;
    expect(
      checkReportLink(
        file,
        { organisationId: ORG, userId: USER },
        q(out.download.href),
        deps.now(),
      ),
    ).toBe("ok");
    // ops_manager doesn't read payments (owner's answer: ops_manager gets no payments section).
    expect(out.sections).not.toContain("Payments received this month");
    expect(out.sections).toContain("Staff on your sites (full names)");
  });

  it("gives the owner every section", async () => {
    const out = await serviceReportLink(
      readCtx("owner"),
      { client: "Coastline Logistics Ltd", month: "2026-12" },
      deps,
    );
    expect(out.sections).toEqual([
      "Shift coverage",
      "Attendance",
      "Patrol rounds",
      "Invoices issued this month",
      "Payments received this month",
      "Staff on your sites (full names)",
    ]);
    expect(out.partMonth).toContain("so far");
  });

  it("refuses roles that don't make it, before reading", async () => {
    const clients = vi.fn(deps.clients);
    for (const role of ["finance", "hr", "admin", "line_manager"] as const) {
      await expect(
        serviceReportLink(readCtx(role), { client: "Coastline" }, { ...deps, clients }),
      ).rejects.toMatchObject({ code: "forbidden" });
    }
    expect(clients).not.toHaveBeenCalled();
  });

  it("refuses a future month, an unknown client and an ambiguous one", async () => {
    await expect(
      serviceReportLink(readCtx("owner"), { client: "Coastline", month: "2027-01" }, deps),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      serviceReportLink(readCtx("owner"), { client: "Lekki Gardens" }, deps),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(serviceReportLink(readCtx("owner"), { client: "Apapa" }, deps)).rejects.toThrow(
      /Apapa Foods Ltd, Apapa Ports Ltd/,
    );
  });

  it("refuses without a viewer", async () => {
    await expect(
      serviceReportLink({ supabase, organisationId: ORG }, { client: "Coastline" }, deps),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("leaves out sections whose parts are off", () => {
    expect(
      serviceReportSections(accessFromRole("owner"), {
        shifts: false,
        people: false,
        payroll: false,
      }),
    ).toEqual(["Invoices issued this month", "Payments received this month"]);
  });

  it("lists staff names only when the PDF reads them (security review L1)", () => {
    // People off: no attendance days, so no names in the PDF and none promised here.
    const peopleOff = serviceReportSections(accessFromRole("owner"), {
      shifts: true,
      people: false,
      payroll: true,
    });
    expect(peopleOff).not.toContain("Attendance");
    expect(peopleOff).not.toContain("Staff on your sites (full names)");
    expect(serviceReportSections(accessFromRole("ops_manager"), ALL_MODULES_ON)).toContain(
      "Staff on your sites (full names)",
    );
  });
});

describe("reports.accountant_pack_link", () => {
  it("is registered for owner, super admin and finance", () => {
    const cap = findCapability("reports.accountant_pack_link")!;
    expect([...cap.roles].sort()).toEqual(["finance", "owner", "super_admin"]);
  });

  it("signs a link for this year by default and lists the files", async () => {
    const out = await accountantPackLink(readCtx("finance"), {}, deps);
    expect(out.year).toBe("2026");
    expect(out.download).toMatchObject({ format: "ZIP", label: "Accountant pack, 2026" });
    expect(
      checkReportLink(
        { kind: "accountant", year: "2026" },
        { organisationId: ORG, userId: USER },
        q(out.download.href),
        deps.now(),
      ),
    ).toBe("ok");
    expect(out.files).toContain("vat-by-month.csv");
    expect(out.files).toContain(
      "payroll-per-worker.csv (names and staff IDs, no personal numbers)",
    );
  });

  it("refuses a future year and roles that don't make it", async () => {
    await expect(
      accountantPackLink(readCtx("owner"), { year: "2027" }, deps),
    ).rejects.toMatchObject({ code: "invalid" });
    for (const role of ["ops_manager", "hr", "admin", "line_manager"] as const) {
      await expect(accountantPackLink(readCtx(role), {}, deps)).rejects.toMatchObject({
        code: "forbidden",
      });
    }
  });

  it("leaves payroll out when Payroll is off", () => {
    const files = accountantPackSections(accessFromRole("owner"), {
      shifts: true,
      people: true,
      payroll: false,
    });
    expect(files.some((f) => f.startsWith("payroll"))).toBe(false);
    expect(files[0]).toBe("README.txt");
  });
});

describe("the download channel", () => {
  const href =
    "/app/reports/accountant?year=2026&exp=1796380000&sig=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

  it("takes the link out of a result", () => {
    const split = takeDownload({
      year: "2026",
      download: {
        href,
        label: "Accountant pack, 2026",
        format: "ZIP",
        expiresAt: "2026-12-04T10:15:00Z",
      },
    });
    expect(split.data).toEqual({ year: "2026" });
    expect(split.download?.href).toBe(href);
    // Anything that isn't one of the two download routes is dropped.
    expect(
      takeDownload({ download: { href: "/app/people", label: "x", format: "PDF", expiresAt: "" } })
        .download,
    ).toBeNull();
  });

  function toolCtx(role: LiraToolContext["role"]): LiraToolContext {
    return {
      supabase,
      userId: USER,
      organisationId: ORG,
      role,
      modules: ALL_MODULES_ON,
      businessType: "workforce",
    };
  }

  it("never gives the model the signed link, and hands it to the panel", async () => {
    const cap = findCapability("reports.accountant_pack_link")!;
    const read = vi.fn(async () => ({
      year: "2026",
      download: {
        href,
        label: "Accountant pack, 2026",
        format: "ZIP",
        expiresAt: "2026-12-04T10:15:00Z",
      },
    }));
    const out = await runLiraRead(toolCtx("owner"), { ...cap, read }, {});
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(JSON.stringify(out.data)).not.toContain("sig=");
    expect(out.download?.href).toBe(href);

    const toolbox = createLiraToolbox(toolCtx("owner"), async () => out);
    const t = Object.entries(toolbox.tools).find(([name]) =>
      name.includes("accountant_pack_link"),
    )?.[1] as unknown as { execute: (i: unknown, o: unknown) => Promise<unknown> };
    expect(t).toBeDefined();
    const toModel = await t.execute({}, { toolCallId: "x", messages: [] });
    expect(JSON.stringify(toModel)).not.toContain("sig=");
    expect(toolbox.downloads?.()).toEqual([out.download]);
  });

  it("is refused at execution for a role that doesn't make the file, before reading", async () => {
    for (const [name, role] of [
      ["reports.accountant_pack_link", "hr"],
      ["reports.service_report_link", "finance"],
    ] as const) {
      const read = vi.fn(async () => ({}));
      const out = await runLiraRead(toolCtx(role), { ...findCapability(name)!, read }, {});
      expect(out.ok).toBe(false);
      expect(read).not.toHaveBeenCalled();
    }
  });
});
