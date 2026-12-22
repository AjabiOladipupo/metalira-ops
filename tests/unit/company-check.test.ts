/** Slice 13.15: a save made for one company never runs in another. */
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ sessions: 0 }));

vi.mock("@/lib/supabase/proxy", async () => {
  const { NextResponse } = await import("next/server");
  return {
    updateSession: vi.fn(async (request: NextRequest) => {
      seen.sessions += 1;
      return {
        response: NextResponse.next({ request }),
        userId: "a0000000-0000-4000-8000-000000000001",
        isWorker: request.nextUrl.pathname.startsWith("/m"),
        needsPassword: false,
      };
    }),
    redirectWithCookies: vi.fn(),
  };
});
vi.mock("@/server/ops/maintenance", () => ({
  MAINTENANCE_TEST_COOKIE: "t",
  maintenanceFor: async () => ({ active: false }),
}));

import {
  COMPANY_ASK_SESSION_HEADER,
  COMPANY_HEADER,
  COMPANY_NOW_HEADER,
  NO_COMPANY,
  WRONG_COMPANY,
  companyVerdict,
} from "@/lib/company-check";
import { proxy } from "@/proxy";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const ask = (
  path: string,
  {
    method = "POST",
    chosen,
    headers = {},
  }: {
    method?: string;
    chosen?: string;
    headers?: Record<string, string>;
  } = {},
) =>
  proxy(
    new NextRequest(`https://ops.example.test${path}`, {
      method,
      headers: {
        ...headers,
        ...(chosen ? { cookie: `mo_org=${chosen}; mo_org_open=${chosen}` } : {}),
      },
    }),
  );

const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);

beforeEach(() => {
  seen.sessions = 0;
  warned.mockClear();
});

describe("the comparison", () => {
  it("refuses anything but the same company, and lets a request that names none through", () => {
    expect(companyVerdict(A, A.toUpperCase())).toBe("same");
    expect(companyVerdict(A, B)).toBe("differs");
    expect(companyVerdict(A, null)).toBe("differs");
    expect(companyVerdict("", A)).toBe("differs");
    expect(companyVerdict("rubbish", A)).toBe("differs");
    expect(companyVerdict(NO_COMPANY, A)).toBe("same");
    expect(companyVerdict(null, A)).toBe("missing");
  });
});

describe("the proxy, before anything runs", () => {
  it("refuses a save made for another company, and says which one the browser is in", async () => {
    const response = await ask("/app/costs", { chosen: B, headers: { [COMPANY_HEADER]: A } });
    expect(response.status).toBe(409);
    expect(response.headers.get(COMPANY_NOW_HEADER)).toBe(B);
    expect(await response.text()).toBe(WRONG_COMPANY);
    expect(seen.sessions).toBe(0);
  });

  it("lets the same company, a read and the switch itself through", async () => {
    for (const request of [
      ask("/app/costs", { chosen: A, headers: { [COMPANY_HEADER]: A } }),
      ask("/app/costs", { method: "GET", chosen: B, headers: { [COMPANY_HEADER]: A } }),
      ask("/app/switch-company", { chosen: B, headers: { [COMPANY_HEADER]: A } }),
      ask("/app/costs", { chosen: B, headers: { [COMPANY_HEADER]: NO_COMPANY } }),
    ]) {
      expect((await request).status).toBe(200);
    }
    expect(warned).not.toHaveBeenCalled();
  });

  it("leaves it to the session when it can't tell, or when asked to", async () => {
    // Nobody chose a company; or the cookie names one the person was removed from.
    expect((await ask("/app/costs", { headers: { [COMPANY_HEADER]: A } })).status).toBe(200);
    const asked = { [COMPANY_HEADER]: A, [COMPANY_ASK_SESSION_HEADER]: "1" };
    expect((await ask("/app/costs", { chosen: B, headers: asked })).status).toBe(200);
  });

  it("counts a tab from before the deploy without refusing it or naming anyone", async () => {
    expect((await ask("/app/costs", { chosen: B })).status).toBe(200);
    expect(warned.mock.calls).toEqual([["company.header_missing"]]);
  });

  it("never touches the worker app, so a queued punch is never refused by this", async () => {
    const response = await ask("/m", { chosen: B, headers: { [COMPANY_HEADER]: A } });
    expect(response.status).toBe(200);
    expect(warned).not.toHaveBeenCalled();
    // The gate that adds the header lives in the /app layout only.
    expect(readFileSync("src/app/m/layout.tsx", "utf8")).not.toContain("CompanyWatch");
    // And a worker's own actions read the worker session, which looks at no company header.
    expect(readFileSync("src/server/identity/worker-session.ts", "utf8")).not.toMatch(
      /company-check|getSession\(/,
    );
  });
});
