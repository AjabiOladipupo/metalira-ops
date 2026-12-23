import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  me: null as unknown,
  rpc: vi.fn(),
  after: vi.fn(),
  sendChatAlerts: vi.fn(),
}));
vi.mock("next/server", () => ({ after: hoisted.after }));
vi.mock("@/server/alerts/send", () => ({ sendChatAlerts: hoisted.sendChatAlerts }));
vi.mock("@/server/chat/context", async (original) => ({
  ...(await original<typeof import("@/server/chat/context")>()),
  chatContext: async () => hoisted.me,
}));

import { handleAlertsRequest } from "@/server/alerts/http";
import { alertKey } from "@/server/alerts/keys";
import { handleChatRequest } from "@/server/chat/http";

/** Slice 14.5: a person's own alerts, by the one way in; and a sent message's alerts. */

const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://ops.example.com/m/alerts/api/save", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const device = () => ({
  endpoint: "https://fcm.googleapis.com/fcm/send/secret-address",
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "a".repeat(22),
  key: alertKey()!.publicKey,
});

beforeEach(() => {
  vi.stubEnv("PHONE_ALERTS_PRIVATE_KEY", randomBytes(32).toString("base64url"));
  hoisted.rpc.mockReset().mockResolvedValue({ data: "mark", error: null });
  hoisted.after.mockReset();
  hoisted.me = { organisationId: "o", userId: "u", supabase: { rpc: hoisted.rpc } };
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the alerts route", () => {
  it("saves this device for whoever the page was drawn for", async () => {
    const response = await handleAlertsRequest(
      request({ as: "o:u", input: device() }),
      "save",
      "m",
    );
    expect(await response.json()).toEqual({ ok: true, data: { mark: "mark" } });
    expect(hoisted.rpc).toHaveBeenCalledWith(
      "phone_alert_save",
      expect.objectContaining({ p_organisation_id: "o", p_app: "m", p_key_id: alertKey()!.id }),
    );
  });

  it("refuses someone else, another site, another address and a changed key", async () => {
    const good = { as: "o:u", input: device() };
    const ask = async (body: unknown, headers?: Record<string, string>, op = "save") =>
      (await handleAlertsRequest(request(body, headers), op, "m")).status;
    expect(await ask({ ...good, as: "o:other" })).toBe(401);
    expect(await ask(good, { "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await ask(good, { "content-type": "text/plain" })).toBe(403);
    expect(await ask("{")).toBe(400);
    expect(await ask({ ...good, more: "x".repeat(5_000) })).toBe(413);
    expect(await ask(good, {}, "constructor")).toBe(404);
    expect(await ask({ ...good, input: { ...device(), endpoint: "https://evil.example/x" } })).toBe(
      400,
    );
    expect(await ask({ ...good, input: { ...device(), key: "another" } })).toBe(400);
    // The right shape, but no key at all.
    expect(await ask({ ...good, input: { ...device(), p256dh: "A".repeat(87) } })).toBe(400);
    expect(await ask({ ...good, input: { ...device(), p256dh: "B".repeat(87) } })).toBe(400);
    hoisted.me = null;
    expect(await ask(good)).toBe(401);
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });

  it("isn't there without a key", async () => {
    const input = device();
    vi.stubEnv("PHONE_ALERTS_PRIVATE_KEY", "");
    const response = await handleAlertsRequest(request({ as: "o:u", input }), "save", "m");
    expect(response.status).toBe(404);
  });

  it("never says or logs the address, whatever goes wrong", async () => {
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args) => void said.push(args.join(" ")));
    hoisted.rpc.mockResolvedValue({ error: { code: "23514", message: "row: secret-address" } });
    const response = await handleAlertsRequest(
      request({ as: "o:u", input: device() }),
      "save",
      "m",
    );
    expect(response.status).toBe(500);
    expect(said).toHaveLength(1);
    expect(`${said.join()}${await response.text()}`).not.toContain("secret-address");
    hoisted.rpc.mockResolvedValue({ error: { code: "MLAL1" } });
    const refused = await handleAlertsRequest(request({ as: "o:u", input: device() }), "save", "m");
    expect(await refused.json()).toMatchObject({ ok: false, message: /can't show alerts/ });
  });
});

describe("a sent message", () => {
  const send = (sent: object, input: object = {}) => {
    hoisted.rpc.mockResolvedValue({
      data: { id: "m1", seq: 1, created_at: "t", ...sent },
      error: null,
    });
    return handleChatRequest(
      request({
        as: "o:u",
        input: {
          conversationId: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6b",
          clientKey: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6c",
          body: "hello",
          ...input,
        },
      }),
      "send",
    );
  };

  it("alerts after its answer, once however often it is sent again", async () => {
    await send({ repeated: false });
    expect(hoisted.after).toHaveBeenCalledOnce();
    expect(hoisted.sendChatAlerts).not.toHaveBeenCalled();
    (hoisted.after.mock.calls[0]![0] as () => void)();
    expect(hoisted.sendChatAlerts).toHaveBeenCalledWith("m1");
    await send({ repeated: true });
    vi.stubEnv("PHONE_ALERTS_PRIVATE_KEY", "");
    await send({ repeated: false });
    expect(hoisted.after).toHaveBeenCalledOnce();
  });

  it("goes the urgent way only when asked", async () => {
    await send({ repeated: false });
    await send({ repeated: false }, { urgent: true });
    expect(hoisted.rpc.mock.calls.map(([name]) => name as string)).toEqual([
      "chat_send",
      "chat_send_urgent",
    ]);
  });
});
