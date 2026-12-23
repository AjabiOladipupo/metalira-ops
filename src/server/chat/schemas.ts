import { z } from "zod";

import {
  CHAT_GROUP_KINDS,
  CHAT_GROUP_WRITERS,
  CHAT_LIMITS,
  CHAT_MODES,
  groupNameOk,
  REPORT_NOTE_CHARS,
  REPORT_REASONS,
} from "@/lib/chat";
import { REACTION_KINDS } from "@/lib/chat-extras";
import { chatFileMime } from "@/lib/chat-files";

/** Slice 14.0: team chat's inputs. No message ever repeats what was typed. */

/** Characters as Postgres counts them (code points), not UTF-16 units. */
const length = (value: string) => [...value].length;

const person = z.guid("Choose a person.");
const chat = z.guid("Choose a chat.");
const message = z.guid("Choose a message.");
const seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const messageBody = z
  .string("Write a message.")
  .trim()
  .min(1, "Write a message.")
  // Postgres text can't hold a NUL character, nor half of a character.
  .refine((v) => !v.includes("\u0000") && v.isWellFormed(), "Take out the unreadable characters.")
  .refine(
    (v) => length(v) <= CHAT_LIMITS.messageChars,
    "A message can be up to 4,000 characters. Split it in two.",
  );

const groupName = z
  .string("Name the group.")
  .transform((v) => v.replace(/\s+/gu, " ").trim())
  .pipe(
    z
      .string()
      .min(1, "Name the group.")
      .refine(groupNameOk, "Use plain text for the name.")
      .refine(
        (v) => length(v) <= CHAT_LIMITS.groupNameChars,
        "A group's name can be up to 80 characters.",
      ),
  );

const people = z
  .array(person)
  .min(1, "Choose at least 1 person.")
  .max(CHAT_LIMITS.groupPeople, "A group can have up to 100 people.");

export const setCompanyChatSchema = z.strictObject({
  mode: z.enum(CHAT_MODES, "Choose off, managers only or everyone."),
});
export const setCompanyChatGroupsSchema = z.strictObject({
  groups: z.partialRecord(
    z.enum(CHAT_GROUP_KINDS),
    z.enum(CHAT_GROUP_WRITERS, "Choose who writes in each kind of group."),
  ),
});
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose the hours.");
/** Slice 14.5: the working hours used for phone alerts to people with no rota. */
export const setAlertHoursSchema = z
  .strictObject({ from: clock, to: clock })
  .refine((v) => v.from !== v.to, "Choose a start and an end that aren't the same.");
export const startDirectSchema = z.strictObject({ userId: person });
export const createGroupSchema = z.strictObject({ name: groupName, userIds: people });
export const addPeopleSchema = z.strictObject({ conversationId: chat, userIds: people });
export const removePersonSchema = z.strictObject({ conversationId: chat, userId: person });
export const leaveChatSchema = z.strictObject({ conversationId: chat });
const mentions = z.array(person).max(CHAT_LIMITS.mentionsAMessage, "Name up to 20 people.");
/** Slice 14.4b: the number of the message it answers, and whom it names. */
const beside = {
  replyTo: seq.min(1).optional(),
  mentions: mentions.optional(),
  /** A manager's, limited. */
  everyone: z.boolean().optional(),
};
export const sendMessageSchema = z.strictObject({
  conversationId: chat,
  /** Made once on the device, before the first try, and kept for every resend. */
  clientKey: z.guid("Send the message again."),
  body: messageBody,
  /** Slice 14.5: a manager's, limited: it alerts people outside their hours too. */
  urgent: z.boolean().optional(),
  ...beside,
});
/** Slice 14.4a: a message with a file, begun and checked under the same key. Its words may be empty. */
export const sendFileSchema = z.strictObject({
  conversationId: chat,
  clientKey: z.guid("Send the message again."),
  body: z.union([z.literal(""), messageBody]),
  withFile: z.literal(true),
  urgent: z.boolean().optional(),
  ...beside,
});
const file = z.guid("Choose the file again.");
export const startFileSchema = z
  .strictObject({
    conversationId: chat,
    fileId: file,
    kind: z.enum(["photo", "document", "voice"], "Choose a file."),
    ext: z.string().max(8),
    /** Cleaned on the server before it is kept. Never repeated in a refusal. */
    name: z.string().max(1000).optional(),
    bytes: z
      .number()
      .int()
      .min(1, "That file is empty. Choose another.")
      .max(CHAT_LIMITS.fileBytes, "A file can be up to 10 MB."),
  })
  .refine(
    (v) => chatFileMime(v.kind, v.ext) !== null,
    "That kind of file can't be sent in a chat.",
  );
export const finishFileSchema = z.strictObject({
  fileId: file,
  /** A photo's small one, in base64. */
  small: z
    .string()
    .max(Math.ceil((CHAT_LIMITS.smallPhotoBytes * 4) / 3) + 4)
    .optional(),
  durationMs: z
    .number()
    .int()
    .min(1)
    .max((CHAT_LIMITS.voiceSeconds + 5) * 1000)
    .optional(),
});
export const fileIdSchema = z.strictObject({ fileId: file });
export const openFilesSchema = z.strictObject({
  fileIds: z.array(file).min(1).max(50),
  small: z.boolean().default(false),
});
export const editMessageSchema = z.strictObject({
  messageId: message,
  body: messageBody,
  mentions: mentions.optional(),
  everyone: z.boolean().optional(),
});
/** Null takes one's own back. */
export const reactSchema = z.strictObject({
  messageId: message,
  kind: z.enum(REACTION_KINDS, "Choose one of the five.").nullable(),
});
export const removeMessageSchema = z.strictObject({ messageId: message });
export const markChatReadSchema = z.strictObject({ conversationId: chat, seq });

export const muteChatSchema = z.strictObject({ conversationId: chat, muted: z.boolean() });

const reportNote = z
  .string()
  .trim()
  .refine((v) => !v.includes("\u0000") && v.isWellFormed(), "Take out the unreadable characters.")
  .refine((v) => length(v) <= REPORT_NOTE_CHARS, "Write up to 1,000 characters.");
const reportWords = {
  reason: z.enum(REPORT_REASONS, "Choose what is wrong with it."),
  note: reportNote.optional(),
  /** Also other people's messages around it. */
  around: z.boolean().default(false),
};
export const checkReportSchema = z.strictObject({ messageId: message });
export const reportMessageSchema = z.strictObject({ messageId: message, ...reportWords });
export const reportLeftSchema = z.strictObject({
  conversationId: chat,
  aboutUserId: person,
  ...reportWords,
});
export const blockSchema = z.strictObject({ conversationId: chat, blocked: z.boolean() });
export const readNoticeSchema = z.strictObject({ version: z.string().max(12) });
export const listReportsSchema = z.strictObject({ closed: z.boolean().default(false) });
const report = z.guid("Choose a report.");
export const openReportSchema = z.strictObject({ reportId: report });
export const reportFilesSchema = openFilesSchema.extend({ reportId: report });
export const actOnReportSchema = z.discriminatedUnion("action", [
  z.strictObject({
    reportId: report,
    action: z.enum(["note", "close"]),
    note: reportNote.pipe(z.string().min(1, "Write a note.")),
  }),
  z.strictObject({ reportId: report, action: z.literal("remove"), note: reportNote.optional() }),
]);

export const listChatsSchema = z.strictObject({
  before: z
    .strictObject({ activeAt: z.iso.datetime({ offset: true }), conversationId: chat })
    .optional(),
  limit: z.number().int().min(1).max(100).default(30),
});
export const readMessagesSchema = z
  .strictObject({
    conversationId: chat,
    beforeSeq: seq.optional(),
    afterSeq: seq.optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .refine(
    (v) => v.beforeSeq === undefined || v.afterSeq === undefined,
    "Read messages before or after one, not both.",
  );
export const chatFacesSchema = z.strictObject({ userIds: z.array(person).min(1).max(100) });
export const openChatSchema = z.strictObject({ conversationId: chat });
export const findPeopleSchema = z.strictObject({
  search: z.string().trim().max(80).optional(),
  after: z.strictObject({ name: z.string().max(200), userId: person }).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
