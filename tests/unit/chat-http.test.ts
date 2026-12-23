import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  me: null as { organisationId: string; userId: string; supabase: { rpc: unknown } } | null,
  rpc: vi.fn(),
}));
vi.mock("@/server/chat/context", async (original) => ({
  ...(await original<typeof import("@/server/chat/context")>()),
  chatContext: async () => hoisted.me,
}));

import { handleChatRequest } from "@/server/chat/http";

/** Slice 14.1: the chat screens' one way in. */

const input = {
  conversationId: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6b",
  clientKey: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6c",
  body: "hello",
};
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://ops.example.com/app/chat/api/send", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("the chat route", () => {
  beforeEach(() => {
    hoisted.rpc.mockReset().mockResolvedValue({
      data: { id: "m", seq: 1, created_at: "t", repeated: false },
      error: null,
    });
    hoisted.me = { organisationId: "o", userId: "u", supabase: { rpc: hoisted.rpc } };
  });

  it("sends as the person the page was drawn for, and is never kept", async () => {
    const response = await handleChatRequest(post({ as: "o:u", input }), "send");
    expect(await response.json()).toMatchObject({ ok: true, data: { id: "m", seq: 1 } });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(hoisted.rpc.mock.calls[0]?.[1]).toMatchObject({ p_organisation_id: "o" });
  });

  it("someone else signed in on this phone, or another company opened: nothing is sent", async () => {
    for (const as of ["o:other", "other:u", undefined]) {
      const response = await handleChatRequest(post({ as, input }), "send");
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "signed_out" });
    }
    hoisted.me = null;
    expect((await handleChatRequest(post({ as: "o:u", input }), "send")).status).toBe(401);
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });

  it("refuses another site, a form, a broken or huge body, and an unknown name", async () => {
    const good = { as: "o:u", input };
    const results = [
      await handleChatRequest(post(good, { "sec-fetch-site": "cross-site" }), "send"),
      await handleChatRequest(post(good, { "content-type": "text/plain" }), "send"),
      await handleChatRequest(post("{"), "send"),
      await handleChatRequest(post({ ...good, more: "x".repeat(50_000) }), "send"),
      await handleChatRequest(post(good), "constructor"),
      await handleChatRequest(post("null"), "send"),
    ];
    expect(results.map((r) => r.status)).toEqual([403, 403, 400, 413, 404, 401]);
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });

  it("a read the asker already has comes back as a few bytes, once something changed in full", async () => {
    const people = [{ user_id: "a", name: "Ada" }];
    const row = (body: string) => ({ id: "m", seq: 1, body, created_at: "t", people });
    hoisted.rpc.mockResolvedValue({ data: [row("hello")], error: null });
    const ask = async (have?: string) => {
      const read = { conversationId: input.conversationId };
      const text = await (
        await handleChatRequest(post({ as: "o:u", input: read, have }), "messages")
      ).text();
      return { text, json: JSON.parse(text) as { tag?: string; same?: boolean; data?: unknown } };
    };
    const first = await ask();
    expect(first.json.data).toHaveLength(1);
    const again = await ask(first.json.tag);
    expect(again.text).toBe('{"ok":true,"same":true}');
    // The database was still asked, as this person, before "same" was said.
    const reads = hoisted.rpc.mock.calls.filter(([name]) => name === "chat_messages_page");
    expect(reads).toHaveLength(2);
    hoisted.rpc.mockResolvedValue({ data: [row("changed")], error: null });
    expect((await ask(first.json.tag)).json.data).toMatchObject([{ body: "changed" }]);
    hoisted.rpc.mockResolvedValue({ data: null, error: { code: "42501" } });
    expect((await ask(first.json.tag)).json).toMatchObject({ ok: false, code: "42501" });
  });

  it("checks what it is given", async () => {
    const bad = { as: "o:u", input: { ...input, conversationId: "x" } };
    const response = await handleChatRequest(post(bad), "send");
    expect(await response.json()).toMatchObject({ ok: false });
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });
});
