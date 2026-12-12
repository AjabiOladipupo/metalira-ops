/**
 * The worker Lira notice (slice 9.6; docs/legal/worker-lira-notice.md, a DRAFT for the owner's
 * lawyer). A notice, not consent (CLAUDE.md rule 9; the employment lawyer's answer of 4 Dec 2026):
 * the worker reads it before first use and "I have read this" records the reading with its version
 * (public.record_worker_lira_choice, kind 'notice_read'). Worker Lira rests on the employer's
 * legitimate interests in answering staff questions about their own records [confirm with the
 * lawyer]; each worker can switch it off for themselves at any time.
 *
 * Version 1.0: nobody can read it until the shipping gate opens (the lawyer approves the Worker
 * Privacy Notice and the AI service agreement is confirmed), so its words can still change as the
 * lawyer asks while it stays 1.0. Once read by anyone, a change of meaning is a new version here
 * and in `private.worker_lira_notice_known`. tests/unit/lira/worker-lira-settings.test.ts checks this
 * text equals the Markdown draft.
 */

export const WORKER_LIRA_NOTICE = {
  version: "1.0",
  title: "Lira, your assistant",
  paragraphs: [
    'Lira answers questions about your own work record: your shifts, your hours, your leave, your payslips and your pay so far this cycle. It can also get a leave request or a "this day is wrong" message ready for you. Nothing is sent until you press Confirm, and a person at your company decides.',
    'To answer, your question and the parts of your own record it needs are sent to our external AI processor (OpenRouter), hosted outside Nigeria, under strict zero-retention data protection terms: nothing is kept and nothing is used for training. Names are replaced by codes, such as "Worker W1", before anything is sent, and put back on your screen.',
    "Lira never sees or sends your bank details, NIN, BVN, pension numbers, phone, email, photos or location, and it never answers about another worker.",
    "Your questions and Lira's answers are not stored. The app keeps a record that you asked (when, and how long the answer was) for up to 400 days. You can ask 5 questions a day and 30 a month.",
    "Lira is there to help you, not to check on you. You can switch it off at any time on Me, then Lira, and nothing else changes: every screen works as before.",
  ],
  acknowledge: "I have read this",
} as const;

export const workerLiraMessages = {
  meLink: "Lira",
  meLinkHint: "Your assistant for shifts, hours, leave and pay",
  title: "Lira",
  noticeHeading: "Before you use Lira",
  readOn: (date: string) => `You read this on ${date}.`,
  notRead: "Read this before you ask Lira anything.",
  saved: "Saved.",
  failed: "That was not saved. Try again in a minute.",
  switchOff: "Switch Lira off",
  switchOn: "Switch Lira on",
  isOn: "Lira is on for you",
  isOff: "Lira is off for you",
  offLine: "Lira is off. Switch it on here to ask it again.",
  usage: (today: number, month: number) =>
    `Asked today: ${today} of 5 · this month: ${month} of 30`,
  notAvailable: "Lira isn't available for your company.",
  // Slice 9.7: the Ask box on Help and its entries on Pay, Leave, Hours and Shifts.
  ask: "Ask Lira",
  askTitle: "Ask Lira",
  askDescription: "About your own shifts, hours, leave and pay. Lira can't see anyone else's.",
  placeholder: "Ask about your shifts, hours, leave or pay…",
  send: "Ask",
  looking: "Lira is looking…",
  tryThese: "Try one of these:",
  offline: "Lira needs a connection.",
  offlineLine: "Your screens still work offline. Ask again when you are back online.",
  askFailed: "Lira couldn't answer just now. Try again in a minute.",
  notConnected: "Lira isn't connected yet. Every screen works as usual.",
  readFirst: "Read the Lira notice first, on Me, then Lira.",
  readFirstLink: "Open Me, then Lira",
  switchedOff: "You switched Lira off. Switch it on again on Me, then Lira.",
  examples: {
    help: ["When is my next shift?", "How many leave days do I have?", "Explain my last payslip"],
    pay: ["Explain my last payslip", "How much have I earned so far this cycle?"],
    leave: ["How many leave days do I have?", "Is my leave request decided?"],
    hours: ["Are any of my days waiting for approval?", "How much overtime do I have this period?"],
    shifts: ["When is my next shift?", "Where am I working this week?"],
  },
  entryLine: {
    help: "About your own record",
    pay: "Explain your payslip or pay so far",
    leave: "Your leave days and requests",
    hours: "Your days this pay period",
    shifts: "Your next shifts",
  },
  notYet:
    "Lira isn't on for your company yet. You can switch it off now, so it stays off for you when it comes.",
} as const;

export type WorkerLiraTopic = keyof typeof workerLiraMessages.examples;

export function isWorkerLiraTopic(value: unknown): value is WorkerLiraTopic {
  return typeof value === "string" && Object.hasOwn(workerLiraMessages.examples, value);
}
