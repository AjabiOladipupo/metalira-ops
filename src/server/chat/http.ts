import "server-only";

import { createHash } from "node:crypto";

import { after } from "next/server";

import type { ChatReply, SentMessage } from "@/lib/chat-types";
import { isCrossSiteRequest } from "@/lib/cross-site";
import { alertKey } from "@/server/alerts/keys";
import { sendChatAlerts } from "@/server/alerts/send";

import {
  actOnReportAction,
  addPeopleAction,
  blockAction,
  cancelFileAction,
  chatFacesAction,
  checkReportAction,
  createGroupAction,
  editMessageAction,
  fileSpaceAction,
  findPeopleAction,
  finishFileAction,
  leaveChatAction,
  leftGroupsAction,
  listChatsAction,
  listReportsAction,
  markReadAction,
  muteChatAction,
  openChatAction,
  openReportAction,
  openReportFilesAction,
  openFilesAction,
  reactAction,
  readMessagesAction,
  readNoticeAction,
  removeMessageAction,
  removePersonAction,
  reportLeftAction,
  reportMessageAction,
  sendMessageAction,
  startDirectAction,
  startFileAction,
} from "./actions";
import { chatContext, type ChatContext } from "./context";

/**
 * Slice 14.1: the chat screens' one way in, `POST <chat page>/api/<op>`, for the manager app and
 * the worker app alike. A route and not Server Actions called from the page: those run one at a
 * time in the browser, so a message stuck on a bad network would hold up everything else, and they
 * can't be given up on and sent again. POST also keeps ids and searched names out of addresses, and
 * so out of request logs. It runs the same functions as before: each checks the session, parses
 * its input with Zod and lets the database decide.
 */
const OPS = {
  list: listChatsAction,
  open: openChatAction,
  messages: readMessagesAction,
  people: findPeopleAction,
  faces: chatFacesAction,
  start: startDirectAction,
  group: createGroupAction,
  add: addPeopleAction,
  "take-out": removePersonAction,
  leave: leaveChatAction,
  send: sendMessageAction,
  edit: editMessageAction,
  remove: removeMessageAction,
  react: reactAction,
  read: markReadAction,
  mute: muteChatAction,
  // Slice 14.6.
  "report-check": checkReportAction,
  report: reportMessageAction,
  left: leftGroupsAction,
  "report-left": reportLeftAction,
  block: blockAction,
  notice: readNoticeAction,
  reports: listReportsAction,
  "report-open": openReportAction,
  "report-files": openReportFilesAction,
  "report-act": actOnReportAction,
  // Slice 14.4a. The file itself goes straight to Storage: this app's server takes 4.5 MB at most.
  "file-start": startFileAction,
  "file-done": finishFileAction,
  "file-cancel": cancelFileAction,
  "file-space": fileSpaceAction,
  files: openFilesAction,
} as const satisfies Record<
  string,
  (input: unknown, me?: ChatContext) => Promise<ChatReply<unknown>>
>;

/** Reads a page repeats: each goes out with a mark, and not again to someone who has it. */
const MARKED: ReadonlySet<string> = new Set(["list", "open", "messages"]);

/** A message of 4,000 characters is at most 16 KB; 100 people's ids are under 4 KB. */
const MAX_BODY_BYTES = 40_000;
/** With a photo's small one, 64 KB, in base64. */
const MAX_FILE_DONE_BYTES = 100_000;

const answer = (body: ChatReply<unknown>, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "private, no-store" } });

const refuse = (code: string, message: string, status: number) =>
  answer({ ok: false, code, message }, status);

export async function handleChatRequest(request: Request, op: string): Promise<Response> {
  if (!Object.hasOwn(OPS, op)) return refuse("unknown", "That isn't here.", 404);
  // The session cookie is SameSite=Lax; a JSON body also can't come from another site's form.
  const json = request.headers.get("content-type")?.toLowerCase().startsWith("application/json");
  if (isCrossSiteRequest(request) || !json) {
    return refuse("cross_site", "Open team chat in Metalira Ops and try again.", 403);
  }
  let body: { as?: unknown; input?: unknown; have?: unknown } | null;
  try {
    const text = await request.text();
    if (text.length > (op === "file-done" ? MAX_FILE_DONE_BYTES : MAX_BODY_BYTES))
      return refuse("invalid", "That is too long to send.", 413);
    body = JSON.parse(text) as typeof body;
  } catch {
    return refuse("invalid", "That didn't arrive whole. Try again.", 400);
  }
  // The page says who it was drawn for. On a shared phone someone else may have signed in since,
  // and a message still waiting must never go out under their name.
  const me = await chatContext();
  if (!me || body?.as !== `${me.organisationId}:${me.userId}`) {
    return refuse("signed_out", "Sign in again to use team chat.", 401);
  }
  const reply: ChatReply<unknown> = await OPS[op as keyof typeof OPS](body.input, me);
  if (op === "send" && reply.ok && "data" in reply) {
    // Slice 14.5: once for each message, however often its sending is repeated.
    const sent = reply.data as SentMessage;
    if (!sent.repeated && alertKey()) after(() => sendChatAlerts(sent.id));
  }
  if (!MARKED.has(op) || !reply.ok || !("data" in reply)) return answer(reply);
  // Read as this person, now, before the marks are compared: "same" says only that it hasn't changed.
  const tag = createHash("sha256")
    .update(JSON.stringify(reply.data))
    .digest("base64url")
    .slice(0, 22);
  return answer(body.have === tag ? { ok: true, same: true } : { ...reply, tag });
}
