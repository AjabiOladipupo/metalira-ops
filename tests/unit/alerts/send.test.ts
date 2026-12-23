import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => ({ rpc: hoisted.rpc }) }));
vi.mock("@sentry/nextjs", () => ({ suppressTracing: (work: () => unknown) => work() }));

import { sendChatAlerts, sendPlainAlert } from "@/server/alerts/send";

/** Slice 14.5: sending, with a pretend push service. Nothing here leaves this process. */

const point = Buffer.from(
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  "base64url",
).toString("base64url");
const device = (n: number, user = n, endpoint = `https://fcm.googleapis.com/fcm/send/${n}`) => ({
  device_id: `d${n}`,
  user_id: `u${user}`,
  endpoint,
  p256dh: point,
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  owner_mark: "mark",
  app: "m",
  show_names: true,
  conversation_id: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6b",
  direct: true,
  chat_title: null,
  sender_name: "Ngozi Eze",
  urgent: false,
  company_name: null,
});

/** Each turn's claim, then nobody. */
function claims(...turns: unknown[][]) {
  hoisted.rpc.mockImplementation(async (name: string) =>
    name.includes("_claim") ? { data: turns.shift() ?? [], error: null } : { error: null },
  );
}
const calls = (name: string) => hoisted.rpc.mock.calls.filter(([n]) => n === name);
const result = () => calls("phone_alert_result").map(([, args]) => args as unknown);

const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  hoisted.rpc.mockReset();
  fetcher.mockReset().mockResolvedValue(new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", fetcher);
  vi.stubEnv("PHONE_ALERTS_PRIVATE_KEY", randomBytes(32).toString("base64url"));
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://ops.example");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sending phone alerts", () => {
  it("without a key nothing is asked and nothing is sent", async () => {
    for (const key of ["", "not a key"]) {
      vi.stubEnv("PHONE_ALERTS_PRIVATE_KEY", key);
      vi.spyOn(console, "error").mockImplementation(() => {});
      await sendChatAlerts("m", { wait: 0 });
      expect(await sendPlainAlert("morning_brief", { organisationId: "o", userIds: ["u"] })).toBe(
        0,
      );
    }
    expect(hoisted.rpc).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("goes encrypted, signed and never redirected, until nobody is left", async () => {
    claims([device(1), device(2)], [device(3)]);
    await sendChatAlerts("m", { wait: 0 });
    expect(fetcher).toHaveBeenCalledTimes(3);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://fcm.googleapis.com/fcm/send/1");
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    const headers = init!.headers as Record<string, string>;
    expect(headers).toMatchObject({
      "content-encoding": "aes128gcm",
      ttl: "1800",
      urgency: "normal",
    });
    expect(headers.authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(headers.topic).toMatch(/^[\w-]{32}$/);
    expect(Buffer.from(init!.body as Uint8Array).toString("latin1")).not.toContain("Ngozi");
    expect(result()).toEqual([]);
  });

  it("only ever asks a push service, whatever the database holds", async () => {
    claims([
      device(1, 1, "https://169.254.169.254/latest"),
      device(2, 2, "https://evil.example/x"),
    ]);
    await sendChatAlerts("m", { wait: 0 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(result()).toEqual([{ p_gone: ["d1", "d2"], p_failed: [], p_message_id: "m" }]);
  });

  it("a dead address goes; someone with no device reached may be told of the next one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    claims([device(1), device(2), device(3, 1), device(4), device(5)]);
    const answers = [410, 503, 201, 302, 0];
    fetcher.mockImplementation(async (url) => {
      const status = answers[Number(String(url).split("/").pop()) - 1]!;
      if (status === 0) throw new Error(`no route to ${String(url)}`);
      return new Response(null, { status });
    });
    await sendChatAlerts("m", { wait: 0 });
    expect(result()).toEqual([{ p_gone: ["d1"], p_message_id: "m", p_failed: ["u2", "u4", "u5"] }]);
  });

  it("never throws, and logs no address, name or message", async () => {
    const said: string[] = [];
    for (const how of ["error", "warn"] as const) {
      vi.spyOn(console, how).mockImplementation((...args) => void said.push(args.join(" ")));
    }
    claims([device(1)]);
    fetcher.mockRejectedValue(new Error("https://fcm.googleapis.com/fcm/send/1 refused"));
    await sendChatAlerts("m", { wait: 0 });
    hoisted.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "Ngozi Eze" } });
    await sendChatAlerts("m", { wait: 0 });
    expect(said).toHaveLength(2);
    expect(said.join("\n")).not.toMatch(/googleapis|Ngozi/);
    expect(said.join("\n")).toContain("XX000");
  });

  /** A database that claims people once, and again for those given back. */
  function group(size: number, urgent = false) {
    const waiting = Array.from({ length: size }, (_, i) => i + 1);
    hoisted.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "phone_alert_result") {
        waiting.push(...(args.p_failed as string[]).map((u) => Number(u.slice(1))));
        return { error: null };
      }
      const next = waiting.splice(0, Number(args.p_people));
      return { data: next.map((n) => ({ ...device(n), urgent })), error: null };
    });
    return waiting;
  }
  const sentTo = () => fetcher.mock.calls.map(([url]) => String(url).split("/").pop()!);

  it("everyone in a group of 300 is told, once each", async () => {
    for (const urgent of [false, true]) {
      fetcher.mockClear();
      group(300, urgent);
      await sendChatAlerts("m", { wait: 0 });
      expect(sentTo()).toHaveLength(300);
      expect(new Set(sentTo()).size).toBe(300);
    }
  });

  it("a push service that is down gets one try for each person, and they are given back once", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const waiting = group(250);
    fetcher.mockImplementation(async () => new Response(null, { status: 503 }));
    await sendChatAlerts("m", { wait: 0 });
    expect(sentTo()).toHaveLength(250);
    expect(new Set(sentTo()).size).toBe(250);
    expect(calls("phone_alert_result")).toHaveLength(1);
    expect(waiting).toHaveLength(250);
    expect(warned.mock.calls).toEqual([["phone_alerts.chat_not_sent: 250 of 250"]]);
  });

  it("stops when the time is up, gives back whoever it didn't reach, and says so in numbers", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const waiting = group(300);
    fetcher.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return new Response(null, { status: 201 });
    });
    const begun = Date.now();
    await sendChatAlerts("m", { wait: 0, stopAfter: 60 });
    expect(Date.now() - begun).toBeLessThan(1_000);
    const reached = 300 - waiting.length;
    expect(reached).toBeGreaterThan(0);
    expect(reached).toBeLessThan(300);
    expect(warned.mock.calls.flat()).toContain(
      `phone_alerts.chat_stopped_early: ${reached} people reached`,
    );
  });

  it("a claim that fails half-way still gives back whoever wasn't reached", async () => {
    for (const how of ["error", "warn"] as const)
      vi.spyOn(console, how).mockImplementation(() => {});
    fetcher.mockImplementation(async () => new Response(null, { status: 503 }));
    let turn = 0;
    hoisted.rpc.mockImplementation(async (name: string) => {
      if (name === "phone_alert_result") return { error: null };
      turn += 1;
      return turn === 1
        ? { data: [device(1)], error: null }
        : { data: null, error: { code: "57014" } };
    });
    await sendChatAlerts("m", { wait: 0 });
    expect(result()).toEqual([{ p_gone: [], p_failed: ["u1"], p_message_id: "m" }]);
  });

  it("a plain alert has fixed words and says how many it reached", async () => {
    claims([device(1), device(2, 1)]);
    const options = { organisationId: "o", userIds: ["u1", "u2"] };
    expect(await sendPlainAlert("morning_brief", options)).toBe(1);
    expect(calls("phone_alert_claim")[0]![1]).toMatchObject({
      p_organisation_id: "o",
      p_user_ids: ["u1", "u2"],
      p_kind: "morning_brief",
    });
  });
});
