import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ rpc: vi.fn(), post: vi.fn(), destroy: vi.fn() }));
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => ({ rpc: hoisted.rpc }) }));
vi.mock("@/server/alerts/post", () => ({
  pushAgent: () => ({ destroy: hoisted.destroy }),
  postOnce: async (url: string, init: { headers: Record<string, string>; body: Buffer }) =>
    hoisted.post(url, init) as Promise<number | string>,
}));
vi.mock("@sentry/nextjs", () => ({ suppressTracing: (work: () => unknown) => work() }));

import { sendBriefAlerts, sendChatAlerts } from "@/server/alerts/send";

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

type Post = (
  url: string,
  init: { headers: Record<string, string>; body: Buffer },
) => Promise<number | string>;
const poster = hoisted.post as unknown as ReturnType<typeof vi.fn<Post>>;

beforeEach(() => {
  hoisted.rpc.mockReset();
  poster.mockReset().mockResolvedValue(201);
  vi.stubEnv("PHONE_ALERTS_PRIVATE_KEY", randomBytes(32).toString("base64url"));
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://ops.example");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sending phone alerts", () => {
  it("without a key nothing is asked and nothing is sent", async () => {
    for (const key of ["", "not a key"]) {
      vi.stubEnv("PHONE_ALERTS_PRIVATE_KEY", key);
      vi.spyOn(console, "error").mockImplementation(() => {});
      await sendChatAlerts("m", { wait: 0 });
      expect(await sendBriefAlerts()).toBe(0);
    }
    expect(hoisted.rpc).not.toHaveBeenCalled();
    expect(poster).not.toHaveBeenCalled();
  });

  it("goes encrypted, signed and never redirected, until nobody is left", async () => {
    claims([device(1), device(2)], [device(3)]);
    await sendChatAlerts("m", { wait: 0 });
    expect(poster).toHaveBeenCalledTimes(3);
    const [url, init] = poster.mock.calls[0]!;
    expect(url).toBe("https://fcm.googleapis.com/fcm/send/1");
    const { headers, body } = init!;
    expect(headers).toMatchObject({
      "content-encoding": "aes128gcm",
      ttl: "1800",
      urgency: "normal",
    });
    expect(headers.authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(headers.topic).toMatch(/^[\w-]{32}$/);
    expect(body.toString("latin1")).not.toContain("Ngozi");
    expect(result()).toEqual([]);
  });

  it("only ever asks a push service, whatever the database holds", async () => {
    claims([
      device(1, 1, "https://169.254.169.254/latest"),
      device(2, 2, "https://evil.example/x"),
    ]);
    await sendChatAlerts("m", { wait: 0 });
    expect(poster).not.toHaveBeenCalled();
    expect(result()).toEqual([{ p_gone: ["d1", "d2"], p_failed: [], p_message_id: "m" }]);
  });

  it("a dead address goes; someone with no device reached may be told of the next one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    claims([device(1), device(2), device(3, 1), device(4), device(5)]);
    const answers = [410, 503, 201, 302, 429];
    poster.mockImplementation(async (url) => {
      return answers[Number(url.split("/").pop()) - 1]!;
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
    poster.mockRejectedValue(new Error("https://fcm.googleapis.com/fcm/send/1 refused"));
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
  const sentTo = () => poster.mock.calls.map(([url]) => String(url).split("/").pop()!);

  it("everyone in a group of 300 is told, once each", async () => {
    for (const urgent of [false, true]) {
      poster.mockClear();
      group(300, urgent);
      await sendChatAlerts("m", { wait: 0 });
      expect(sentTo()).toHaveLength(300);
      expect(new Set(sentTo()).size).toBe(300);
    }
  });

  it("a push service that is down gets one try for each person, and they are given back once", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const waiting = group(250);
    poster.mockImplementation(async () => 503);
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
    poster.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return 201;
    });
    const begun = Date.now();
    await sendChatAlerts("m", { wait: 0, stopAfter: 1_060 });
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
    poster.mockImplementation(async () => 503);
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

  it("no answer counts as sent, as it may have arrived; one never asked doesn't", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    claims([device(1), device(2), device(3), device(4)]);
    poster.mockImplementation(async (url) => {
      const n = String(url).split("/").pop();
      return n === "1" ? "silent" : n === "2" ? 504 : n === "3" ? 503 : "unreached";
    });
    await sendChatAlerts("m", { wait: 0 });
    expect(result()).toEqual([{ p_gone: [], p_failed: ["u3", "u4"], p_message_id: "m" }]);
  });

  it("a device whose key only looks like one is deleted, and stops nobody else's alert", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = Array.from({ length: 30 }, (_, i) => ({
      ...device(i + 1),
      p256dh: "A".repeat(87),
    }));
    claims([...bad, device(99)]);
    await sendChatAlerts("m", { wait: 0 });
    expect(poster.mock.calls.map(([url]) => url)).toEqual([
      "https://fcm.googleapis.com/fcm/send/99",
    ]);
    const [given] = result() as { p_gone: string[]; p_failed: string[] }[];
    expect(given!.p_gone).toHaveLength(30);
    expect(given!.p_failed).toEqual([]);
  });

  it("something urgent with no answer rings once more, at the end and with the same tag", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const urgent = (n: number) => ({ ...device(n), urgent: true });
    claims([urgent(1), urgent(2)], [urgent(3)]);
    poster.mockImplementation(async (url) => (url.endsWith("/1") ? "silent" : 201));
    await sendChatAlerts("m", { wait: 0 });
    expect(sentTo()).toEqual(["1", "2", "3", "1"]);
    const topics = poster.mock.calls
      .filter(([url]) => url.endsWith("/1"))
      .map(([, init]) => init.headers.topic);
    expect(topics[0]).toBe(topics[1]);
    expect(result()).toEqual([]);
  });

  it("something urgent that never got there is tried again, and whoever it reaches isn't given back", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const urgent = (n: number) => ({ ...device(n), urgent: true });
    claims([urgent(1), urgent(2), urgent(3), device(4)]);
    const tries = new Map<string, number>();
    poster.mockImplementation(async (url) => {
      const n = url.split("/").pop()!;
      tries.set(n, (tries.get(n) ?? 0) + 1);
      if (n === "3") return 503;
      return n === "1" && tries.get(n) === 2 ? 201 : "unreached";
    });
    await sendChatAlerts("m", { wait: 0 });
    // It answered 3 with a no; 4 isn't urgent.
    expect(Object.fromEntries(tries)).toEqual({ 1: 2, 2: 2, 3: 1, 4: 1 });
    expect(result()).toEqual([{ p_gone: [], p_failed: ["u2", "u3", "u4"], p_message_id: "m" }]);
  });

  it("each run ends its own connections, also when a claim fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    hoisted.destroy.mockClear();
    claims([device(1)]);
    await sendChatAlerts("m", { wait: 0 });
    hoisted.rpc.mockResolvedValue({ data: null, error: { code: "57014" } });
    await sendChatAlerts("m", { wait: 0 });
    expect(hoisted.destroy).toHaveBeenCalledTimes(2);
  });

  it("begins no send with under a second left", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    claims([device(1)]);
    await sendChatAlerts("m", { wait: 0, stopAfter: 900 });
    expect(poster).not.toHaveBeenCalled();
    expect(calls("phone_alert_claim_chat")).toEqual([]);
  });

  it("a push service that stopped answering isn't waited for again; the others go on", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const apple = (n: number) => device(n, n, `https://web.push.apple.com/${n}`);
    const google = Array.from({ length: 40 }, (_, i) => device(i + 1_000));
    claims([...Array.from({ length: 100 }, (_, i) => apple(i + 1)), ...google]);
    poster.mockImplementation(async (url) => {
      if (String(url).includes("apple")) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return "silent";
      }
      return 201;
    });
    await sendChatAlerts("m", { wait: 0 });
    const asked = poster.mock.calls.map(([url]) => new URL(String(url)).host);
    expect(asked.filter((h) => h === "fcm.googleapis.com")).toHaveLength(40);
    // The 25 already on their way when it went quiet, and the few begun before the tenth.
    expect(asked.filter((h) => h === "web.push.apple.com").length).toBeLessThan(40);
    const failed = (result()[0] as { p_failed: string[] }).p_failed;
    expect(failed.length).toBeGreaterThan(60);
  });
});

describe("brief alerts (slice ML.2)", () => {
  const brief = (n: number, user: number, organisation: string) => ({
    ...device(n, user),
    organisation_id: organisation,
  });

  it("have fixed words, and say how many people they reached", async () => {
    claims([brief(1, 1, "a"), brief(2, 1, "a"), brief(3, 1, "b")]);
    expect(await sendBriefAlerts()).toBe(2);
    expect(calls("phone_alert_claim_briefs")[0]![1]).toMatchObject({ p_people: 100 });
    expect(result()).toEqual([]);
  });

  it("give back whoever nothing reached, each in their own company", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    claims([brief(1, 1, "a"), brief(2, 1, "b"), brief(3, 2, "b")]);
    poster.mockImplementation(async (url) => (url.endsWith("/1") ? 201 : 503));
    expect(await sendBriefAlerts()).toBe(1);
    expect(result()).toEqual([{ p_gone: [], p_failed: ["u1", "u2"], p_failed_in: ["b", "b"] }]);
  });

  it("stop when told to, and throw when the database can't be asked, so the job says it failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let n = 0;
    hoisted.rpc.mockImplementation(async (name: string) =>
      name === "phone_alert_result"
        ? { error: null }
        : { data: [brief((n += 1), n, "a")], error: null },
    );
    poster.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return 201;
    });
    const begun = Date.now();
    await sendBriefAlerts({ stopAfter: 1_080 });
    expect(Date.now() - begun).toBeLessThan(2_000);
    hoisted.rpc.mockResolvedValue({ data: null, error: { code: "57014", message: "Ngozi Eze" } });
    await expect(sendBriefAlerts()).rejects.toThrow("Could not claim brief alerts (57014)");
  });
});
