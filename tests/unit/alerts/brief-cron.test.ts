import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ send: vi.fn(), rpc: vi.fn() }));
vi.mock("@/server/alerts/send", () => ({ sendBriefAlerts: hoisted.send }));
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => ({ rpc: hoisted.rpc }) }));

import { GET } from "@/app/api/cron/brief-alerts/route";

const SECRET = "test-cron-secret-0123456789";
const ask = (authorization?: string) =>
  GET(
    new Request("http://localhost/api/cron/brief-alerts", {
      headers: authorization ? { authorization } : {},
    }),
  );

describe("/api/cron/brief-alerts (slice ML.2)", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
    hoisted.send.mockReset().mockResolvedValue(3);
    hoisted.rpc.mockReset().mockResolvedValue({ data: "run", error: null });
  });

  it("isn't there without the secret, or when none is set", async () => {
    for (const header of [undefined, "Bearer wrong"]) expect((await ask(header)).status).toBe(404);
    vi.stubEnv("CRON_SECRET", "");
    expect((await ask("Bearer ")).status).toBe(404);
    expect(hoisted.send).not.toHaveBeenCalled();
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });

  it("sends, and its run is kept with the count only", async () => {
    const response = await ask(`Bearer ${SECRET}`);
    expect(await response.json()).toEqual({ told: 3 });
    expect(hoisted.rpc.mock.calls.map(([name, args]) => [name, args])).toEqual([
      ["platform_job_run_start", { p_job: "brief-alerts" }],
      [
        "platform_job_run_finish",
        { p_id: "run", p_ok: true, p_http_status: 200, p_summary: { told: 3 } },
      ],
    ]);
  });

  it("a run that couldn't ask says it failed", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    hoisted.send.mockRejectedValue(new Error("Could not claim brief alerts (57014)"));
    expect((await ask(`Bearer ${SECRET}`)).status).toBe(500);
    expect(hoisted.rpc.mock.calls.at(-1)![1]).toMatchObject({ p_ok: false, p_http_status: 500 });
    log.mockRestore();
  });
});
