/** Slice 13.15: a save made for one company never runs in another. */
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/proxy", async () => {
  const { NextResponse } = await import("next/server");
  return {
    updateSession: vi.fn(async (request: NextRequest) => ({
      response: NextResponse.next({ request }),
      userId: "a0000000-0000-4000-8000-000000000001",
      isWorker: request.nextUrl.pathname.startsWith("/m"),
      needsPassword: false,
    })),
    redirectWithCookies: vi.fn(),
  };
});
vi.mock("@/server/ops/maintenance", () => ({
  MAINTENANCE_TEST_COOKIE: "t",
  maintenanceFor: async () => ({ active: false }),
}));

import { COMPANY_HEADER, NO_COMPANY, companyVerdict } from "@/lib/company-check";
import { proxy } from "@/proxy";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const ask = (path: string, method: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(`https://ops.example.test${path}`, { method, headers }));

const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
beforeEach(() => warned.mockClear());

describe("the comparison", () => {
  it("refuses anything but the same company, and lets a request that names none through", () => {
    expect(companyVerdict(A, A.toUpperCase())).toBe("same");
    expect(companyVerdict(A, B)).toBe("differs");
    expect(companyVerdict(A, null)).toBe("differs");
    expect(companyVerdict("", A)).toBe("differs");
    expect(companyVerdict("rubbish", A)).toBe("differs");
    // Pressed while a switch is running: it must not land in the new company.
    expect(companyVerdict(NO_COMPANY, A)).toBe("differs");
    expect(companyVerdict(null, A)).toBe("missing");
  });
});

describe("the proxy", () => {
  it("counts a tab from before the deploy, without refusing it or naming anyone", async () => {
    expect((await ask("/app/costs", "POST")).status).toBe(200);
    expect(warned.mock.calls).toEqual([["company.header_missing"]]);
  });

  it("counts nothing else: a named company, a read, the switch, the worker app", async () => {
    for (const request of [
      ask("/app/costs", "POST", { [COMPANY_HEADER]: A }),
      ask("/app/costs", "POST", { [COMPANY_HEADER]: NO_COMPANY }),
      ask("/app/costs", "GET"),
      ask("/app/switch-company", "POST"),
      ask("/m", "POST"),
    ]) {
      expect((await request).status).toBe(200);
    }
    expect(warned).not.toHaveBeenCalled();
  });

  it("keeps the readable copy equal to the choice on every page read", async () => {
    const copy = async (cookie: string) =>
      (await ask("/app/costs", "GET", { cookie })).cookies.get("mo_org_open");
    expect(await copy(`mo_org=${A}`)).toMatchObject({ value: A, sameSite: "lax", path: "/" });
    expect((await copy(`mo_org=${A}`))?.httpOnly).toBeFalsy();
    expect((await copy(`mo_org=${A}; mo_org_open=${B}`))?.value).toBe(A);
    expect(await copy(`mo_org=${A}; mo_org_open=${A}`)).toBeUndefined();
    expect((await copy(`mo_org_open=${B}`))?.value).toBe("");
  });
});

describe("the worker app", () => {
  it("has no gate and looks at no company header, so a queued punch is never refused by this", () => {
    expect(readFileSync("src/app/m/layout.tsx", "utf8")).not.toContain("CompanyWatch");
    expect(readFileSync("src/server/identity/worker-session.ts", "utf8")).not.toMatch(
      /company-check|getSession\(/,
    );
  });
});
