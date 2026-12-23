import { describe, expect, it } from "vitest";

import { fromLastTime } from "@/components/chat/chat-phone";
import {
  matchNames,
  quoteOf,
  readExtras,
  sameExtras,
  stillNamed,
  typedName,
  whoReacted,
  withReaction,
  wordParts,
} from "@/lib/chat-extras";
import type { ChatMessage } from "@/lib/chat-types";
import { mergeMessages } from "@/lib/chat-view";

/** Slice 14.4b: replies, names and reactions, as the screens put them together. */

const message = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "m1",
  seq: 3,
  senderId: "a",
  senderName: "Ada Obi",
  mine: false,
  body: "The gate is shut",
  file: null,
  createdAt: "2026-12-23T08:00:00Z",
  editedAt: null,
  removedAt: null,
  ...over,
});

describe("what the database says beside the words", () => {
  it("is read, and anything odd in it is left out", () => {
    expect(readExtras(null)).toEqual({});
    expect(readExtras({ reply: null, mentions: [], everyone: false, reactions: [] })).toEqual({});
    expect(
      readExtras({
        reply: { state: "shown", seq: 2, mine: true, name: "Ada Obi", body: "Hi", file: null },
        mentions: [{ user_id: "b", name: "Bola" }, { name: "nobody" }],
        everyone: true,
        reactions: [
          { kind: "ok", count: 2, mine: true, names: ["Bola"] },
          { kind: "constructor", count: 1, mine: false, names: [] },
        ],
      }),
    ).toEqual({
      reply: { state: "shown", seq: 2, mine: true, name: "Ada Obi", body: "Hi", file: null },
      mentions: [{ userId: "b", name: "Bola" }],
      everyone: true,
      reactions: [{ kind: "ok", count: 2, mine: true, names: ["Bola"] }],
    });
    // Whatever else came with it, nothing of an earlier message is kept.
    expect(readExtras({ reply: { state: "earlier", body: "secret" } })).toEqual({
      reply: { state: "earlier" },
    });
  });

  it("a page read again brings a changed quote, name or reaction", () => {
    const had = [
      message({
        reply: { state: "shown", seq: 1, mine: false, name: "B", body: "old", file: null },
      }),
    ];
    const next = [message({ reply: { state: "removed", seq: 1 } })];
    expect(mergeMessages(had, next)[0]!.reply).toEqual({ state: "removed", seq: 1 });
    expect(mergeMessages(had, [{ ...had[0]! }])).toBe(had);
    const reacted = [message({ reactions: [{ kind: "ok", count: 1, mine: false, names: ["B"] }] })];
    expect(mergeMessages([message()], reacted)[0]!.reactions).toHaveLength(1);
    expect(sameExtras({}, { mentions: [], reactions: [] })).toBe(true);
  });
});

describe("a quote on its way", () => {
  it("is read from the message on screen, so an edit or a removal shows", () => {
    expect(quoteOf([message()], 3)).toMatchObject({ state: "shown", body: "The gate is shut" });
    expect(quoteOf([message({ body: null, removedAt: "x" })], 3)).toEqual({
      state: "removed",
      seq: 3,
    });
    expect(quoteOf([message()], 2)).toEqual({ state: "earlier" });
  });
});

describe("names", () => {
  const musa = { userId: "m", name: "Musa Ibrahim" };
  const short = { userId: "s", name: "Musa" };

  it("stand out only when the message really names them", () => {
    const body = "@Musa Ibrahim and @Musa, not @Ada or a@Musa Ibrahimovic. @everyone";
    const parts = wordParts(body, { mentions: [short, musa] }, "s");
    expect(parts.map((p) => p.text).join("")).toBe(body);
    expect(parts.filter((p) => p.names)).toEqual([
      { text: "@Musa Ibrahim", names: "other" },
      { text: "@Musa", names: "me" },
      // The shorter name, as the longer one goes on.
      { text: "@Musa", names: "me" },
    ]);
    expect(wordParts("@everyone now", { everyone: true }, "s")[0]).toEqual({
      text: "@everyone",
      names: "me",
    });
    expect(wordParts("@Musa", {}, "s")).toEqual([{ text: "@Musa" }]);
  });

  it("are offered after an @ that begins a word", () => {
    expect(typedName("Hi @mu", 6)).toEqual({ from: 3, typed: "mu" });
    expect(typedName("@", 1)).toEqual({ from: 0, typed: "" });
    expect(typedName("(@Musa Ib", 9)).toEqual({ from: 1, typed: "Musa Ib" });
    for (const [text, at] of [
      ["ada@work", 8],
      ["@ no", 4],
      ["@Musa\nnext", 10],
      ["@Musa Ibrahim is at the gate", 28],
      ["Hi @mu", 2],
    ] as const) {
      expect(typedName(text, at), text).toBeNull();
    }
  });

  it("are found by any word of the name, with or without accents", () => {
    const people = [{ name: "Ọlá Adéyẹmí" }, { name: "Bola Musa" }, { name: "Musa Ibrahim" }];
    expect(matchNames(people, "ade").map((p) => p.name)).toEqual(["Ọlá Adéyẹmí"]);
    expect(matchNames(people, "mus")).toHaveLength(2);
    expect(matchNames(people, "")).toHaveLength(3);
    expect(matchNames(people, "usa")).toHaveLength(0);
  });

  it("chosen and then rubbed out aren't named", () => {
    expect(stillNamed("Ask @Musa Ibrahim", [musa, { userId: "b", name: "Bola" }])).toEqual([musa]);
  });
});

describe("reactions", () => {
  const ok = { kind: "ok" as const, count: 2, mine: false, names: ["Ada", "Bola"] };

  it("one each: a new one takes the place of the old", () => {
    const first = withReaction([ok], "ok");
    expect(first).toEqual([{ ...ok, count: 3, mine: true }]);
    expect(withReaction(first, "done")).toEqual([
      ok,
      { kind: "done", count: 1, mine: true, names: [] },
    ]);
    expect(withReaction([{ kind: "ok", count: 1, mine: true, names: [] }], null)).toEqual([]);
    expect(withReaction(undefined, "sorry")).toHaveLength(1);
  });

  it("say who, or how many in a big group", () => {
    expect(whoReacted(ok)).toBe("Ada and Bola");
    expect(whoReacted({ ...ok, count: 3, mine: true })).toBe("Ada, Bola and you");
    expect(whoReacted({ ...ok, count: 40 })).toBe("Ada, Bola and 38 more");
    expect(whoReacted({ ...ok, count: 1, mine: true, names: [] })).toBe("You");
    expect(whoReacted({ ...ok, names: null })).toBe("2 people");
    expect(whoReacted({ ...ok, count: 1, names: null })).toBe("1 person");
    expect(whoReacted({ ...ok, count: 2, mine: true, names: null })).toBe("You and 1 other");
  });
});

describe("kept on a worker's phone while it waits", () => {
  it("an answer keeps the original's number, never its words", () => {
    const row = {
      key: "k",
      conversationId: "c",
      title: "Night team",
      body: "Yes",
      afterSeq: 9,
      at: "2026-12-23T08:00:00Z",
      replyTo: 7,
      mentions: ["u"],
    };
    expect(fromLastTime(row, Date.parse(row.at))).toMatchObject({ replyTo: 7, mentions: ["u"] });
  });
});
