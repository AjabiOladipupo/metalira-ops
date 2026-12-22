import { afterEach, describe, expect, it, vi } from "vitest";

import { chatCall, forgetAnswers } from "@/components/chat/chat-client";

/** Slice 14.2: an answer that hasn't changed isn't sent again. */

const me = { organisationId: "o", userId: "u" };

function server() {
  const asked: { have?: string }[] = [];
  let tag = "t1";
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { have?: string };
    asked.push(body);
    return Response.json(
      body.have === tag ? { ok: true, same: true } : { ok: true, data: [tag], tag },
    );
  });
  return { asked, change: (next: string) => void (tag = next) };
}

describe("an answer the page already has", () => {
  afterEach(() => {
    forgetAnswers();
    vi.unstubAllGlobals();
  });

  it("is used again when the server says it is the same, and replaced when it isn't", async () => {
    const { asked, change } = server();
    const read = (who = me) => chatCall<string[]>("/m/chat", who, "list", { limit: 30 });
    expect(await read()).toEqual({ ok: true, data: ["t1"], tag: "t1" });
    expect(await read()).toEqual({ ok: true, data: ["t1"], tag: "t1" });
    change("t2");
    expect(await read()).toEqual({ ok: true, data: ["t2"], tag: "t2" });
    expect(asked.map((a) => a.have)).toEqual([undefined, "t1", "t1"]);
    // Never offered for someone else.
    await read({ ...me, userId: "other" });
    expect(asked.at(-1)!.have).toBeUndefined();
  });

  it("goes with the chat, one still on its way included", async () => {
    const { asked } = server();
    const late = chatCall("/m/chat", me, "list", {});
    forgetAnswers();
    await late;
    await chatCall("/m/chat", me, "list", {});
    expect(asked.map((a) => a.have)).toEqual([undefined, undefined]);
  });
});
