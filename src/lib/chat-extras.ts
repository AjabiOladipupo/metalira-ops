import { readChatFile } from "./chat-files";
import type {
  ChatExtras,
  ChatMention,
  ChatMessage,
  ChatQuote,
  ChatReaction,
  ChatReactionKind,
} from "./chat-types";

/**
 * Slice 14.4b: what a message says beside its words: the one it answers, whom it names, and what
 * people answered it with. Pure (tests/unit/chat-extras.test.ts).
 */

/** The five answers, in the order they are offered. Drawn icons with these names, never emoji. */
export const REACTIONS: Record<ChatReactionKind, string> = {
  ok: "OK",
  done: "Done",
  thanks: "Thank you",
  funny: "Funny",
  sorry: "Sorry",
};
export const REACTION_KINDS = Object.keys(REACTIONS) as ChatReactionKind[];
const isKind = (value: unknown): value is ChatReactionKind =>
  typeof value === "string" && Object.hasOwn(REACTIONS, value);

export const EVERYONE = "everyone";

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function readQuote(value: unknown): ChatQuote | null {
  const q = object(value);
  if (!q) return null;
  if (q.state === "removed" && typeof q.seq === "number") return { state: "removed", seq: q.seq };
  if (q.state !== "shown" || typeof q.seq !== "number") return { state: "earlier" };
  return {
    state: "shown",
    seq: q.seq,
    mine: q.mine === true,
    name: typeof q.name === "string" ? q.name : "Someone who left",
    body: typeof q.body === "string" ? q.body : null,
    file: readChatFile(q.file),
  };
}

/** As the database tells it (`private.chat_message_extras`). Only what there is. */
export function readExtras(value: unknown): ChatExtras {
  const row = object(value);
  if (!row) return {};
  const reply = readQuote(row.reply);
  const mentions = list(row.mentions).flatMap((m): ChatMention[] => {
    const one = object(m);
    return typeof one?.user_id === "string" && typeof one.name === "string"
      ? [{ userId: one.user_id, name: one.name }]
      : [];
  });
  const reactions = list(row.reactions).flatMap((r): ChatReaction[] => {
    const one = object(r);
    if (!one || !isKind(one.kind)) return [];
    return [
      {
        kind: one.kind,
        count: Number(one.count) || 1,
        mine: one.mine === true,
        names: Array.isArray(one.names) ? one.names.filter((n) => typeof n === "string") : null,
      },
    ];
  });
  return {
    ...(row.by_company === true ? { byCompany: true } : {}),
    ...(reply ? { reply } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
    ...(row.everyone === true ? { everyone: true } : {}),
    ...(reactions.length > 0 ? { reactions } : {}),
  };
}

const said = ({ byCompany, reply, mentions, everyone, reactions }: ChatExtras) =>
  JSON.stringify([byCompany, reply ?? null, mentions ?? [], everyone ?? false, reactions ?? []]);
/** Whether two copies of a message say the same beside its words. */
export const sameExtras = (a: ChatExtras, b: ChatExtras) => said(a) === said(b);

/** The quote of a message on screen, for a reply still being written or on its way. */
export function quoteOf(messages: readonly ChatMessage[], seq: number): ChatQuote {
  const m = messages.find((one) => one.seq === seq);
  if (!m) return { state: "earlier" };
  if (m.removedAt !== null) return { state: "removed", seq };
  return {
    state: "shown",
    seq,
    mine: m.mine,
    name: m.senderName,
    body: m.body,
    file: m.file ?? null,
  };
}

/** One's own reaction put on, changed or taken back, before the server has answered. */
export function withReaction(
  reactions: readonly ChatReaction[] | undefined,
  kind: ChatReactionKind | null,
): ChatReaction[] {
  const others = (reactions ?? []).flatMap((r) =>
    !r.mine ? [r] : r.count > 1 ? [{ ...r, mine: false, count: r.count - 1 }] : [],
  );
  if (!kind) return others;
  return others.some((r) => r.kind === kind)
    ? others.map((r) => (r.kind === kind ? { ...r, mine: true, count: r.count + 1 } : r))
    : [...others, { kind, count: 1, mine: true, names: [] }];
}

/** "Musa Ibrahim, Ada Obi and you", or how many where the names aren't shown. */
export function whoReacted({ count, mine, names }: ChatReaction): string {
  if (names === null) {
    const others = count - (mine ? 1 : 0);
    if (!mine) return count === 1 ? "1 person" : `${count} people`;
    return others === 0 ? "You" : `You and ${others} ${others === 1 ? "other" : "others"}`;
  }
  const more = count - names.length - (mine ? 1 : 0);
  const all = [...names, ...(more > 0 ? [`${more} more`] : []), ...(mine ? ["you"] : [])];
  const last = all.pop() ?? "";
  if (all.length === 0) return last === "you" ? "You" : last;
  return `${all.join(", ")} and ${last}`;
}

/** Letters or digits right after a name mean it is part of a longer word. */
const GOES_ON = /^[\p{L}\p{N}]/u;

export interface WordPart {
  text: string;
  /** A name the message really names: `me` when it is the reader. */
  names?: "me" | "other";
}

/** A message's words cut where they name someone. A name nobody chose from the list stays words. */
export function wordParts(
  body: string,
  { mentions = [], everyone = false }: ChatExtras,
  me: string,
): WordPart[] {
  const names = [
    ...mentions.map((m) => ({ text: `@${m.name}`, me: m.userId === me })),
    ...(everyone ? [{ text: `@${EVERYONE}`, me: true }] : []),
  ].sort((a, b) => b.text.length - a.text.length || Number(b.me) - Number(a.me));
  if (names.length === 0) return [{ text: body }];
  const parts: WordPart[] = [];
  let from = 0;
  for (let at = body.indexOf("@"); at >= 0; at = body.indexOf("@", at + 1)) {
    const name = names.find(
      (n) => body.startsWith(n.text, at) && !GOES_ON.test(body.slice(at + n.text.length)),
    );
    if (!name) continue;
    if (at > from) parts.push({ text: body.slice(from, at) });
    parts.push({ text: name.text, names: name.me ? "me" : "other" });
    from = at + name.text.length;
    at = from - 1;
  }
  if (from < body.length) parts.push({ text: body.slice(from) });
  return parts;
}

/** What is being typed after an "@", with where it begins, or null. Names have spaces, so up to 3 words. */
export function typedName(text: string, caret: number): { from: number; typed: string } | null {
  const before = text.slice(0, caret);
  const from = before.lastIndexOf("@");
  if (from < 0 || (from > 0 && !/[\s(]/u.test(before[from - 1]!))) return null;
  const typed = before.slice(from + 1);
  return typed.length > 40 || /\n|^\s|\s\s|(?:\S+\s){3}/u.test(typed) ? null : { from, typed };
}

const plain = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** The people whose name, or a word of it, begins with what was typed. */
export function matchNames<T extends { name: string }>(
  people: readonly T[],
  typed: string,
  most = 6,
): T[] {
  const looked = plain(typed);
  const found = people.filter(({ name }) => {
    const whole = plain(name);
    return whole.startsWith(looked) || whole.includes(` ${looked}`);
  });
  return found.slice(0, most);
}

/** Of the people chosen, those whose name is still in the words. */
export function stillNamed(text: string, chosen: readonly ChatMention[]): ChatMention[] {
  return chosen.filter((c) => text.includes(`@${c.name}`));
}
