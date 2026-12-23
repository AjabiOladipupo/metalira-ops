import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  joins: [] as { topic: string; options: unknown; say: (status: string) => void }[],
}));
vi.mock("@/lib/supabase/client", () => ({
  createBrowserSupabase: () => ({
    realtime: { setAuth: async () => {} },
    removeChannel: async () => "ok",
    channel: (topic: string, options: unknown) => {
      const join: (typeof hoisted.joins)[number] = { topic, options, say: () => {} };
      const channel = {
        on: () => channel,
        subscribe: (say: (status: string) => void) => {
          join.say = say;
          return channel;
        },
      };
      hoisted.joins.push(join);
      return channel;
    },
  }),
}));

import { listenToChat } from "@/components/chat/chat-live";

import { sourceFiles } from "./helpers/source-files";

/**
 * Slice 14.1 (asked for by 14.0's security review): the app joins its channel as a private one,
 * always. Realtime checks who may listen on private channels only.
 */
describe("the live channel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hoisted.joins.length = 0;
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
    });
    vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is joined with private: true, the first time and after every drop", async () => {
    const heard: (string | null)[] = [];
    const stop = listenToChat("u1", { onSignal: (id) => heard.push(id) });
    for (const status of ["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"]) {
      await vi.advanceTimersByTimeAsync(120_000);
      hoisted.joins.at(-1)!.say("SUBSCRIBED");
      hoisted.joins.at(-1)!.say(status);
    }
    await vi.advanceTimersByTimeAsync(120_000);
    expect(hoisted.joins).toHaveLength(4);
    for (const join of hoisted.joins) {
      expect(join.topic).toBe("chat:u1");
      expect(join.options).toEqual({ config: { private: true } });
    }
    stop();
  });

  it("refused because too many people are online: says so at once, tries less and less often, and never gives up", async () => {
    const states: string[] = [];
    const stop = listenToChat("u201", { onSignal: () => {}, onState: (s) => states.push(s) });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 8; i += 1) {
      hoisted.joins.at(-1)!.say("CHANNEL_ERROR");
      await vi.advanceTimersByTimeAsync(30_000);
    }
    // "down" is what makes the open screens read by themselves every 15 seconds (use-chat-signals.ts).
    expect(states).toEqual(["connecting", "down"]);
    expect(hoisted.joins).toHaveLength(9);
    hoisted.joins.at(-1)!.say("SUBSCRIBED");
    expect(states.at(-1)).toBe("live");
    stop();
  });

  it("nowhere else in the app opens one", () => {
    const places = sourceFiles().filter(
      ({ file, text }) => file.startsWith("src/") && /\.channel\(/.test(text),
    );
    expect(places.map((p) => p.file)).toEqual(["src/components/chat/chat-live.ts"]);
    const calls = places[0]!.text.match(/\.channel\([^\n]*/g)!;
    for (const call of calls) expect(call).toContain("{ config: { private: true } }");
  });
});
