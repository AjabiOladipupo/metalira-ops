/**
 * Slice 14.0: team chat's pure parts and its boundaries (docs/PHASE_14.md "What 14.0 built").
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_LIMITS, PRIVATE_NUMBER_WARNINGS, privateNumberIn } from "@/lib/chat";
import { REFUSALS } from "@/lib/refusals";
import { messageBody, readMessagesSchema, sendMessageSchema } from "@/server/chat/schemas";

vi.mock("server-only", () => ({}));

const session = vi.hoisted(() => ({
  worker: { type: "not_worker" } as unknown,
  manager: null as unknown,
  rpc: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ rpc: session.rpc }),
}));
vi.mock("@/server/identity/worker-session", () => ({
  lookupWorkerSession: async () => session.worker,
}));
vi.mock("@/server/identity/session", () => ({ getSession: async () => session.manager }));

describe("a warning before a personal number is sent", () => {
  it.each([
    ["my bvn is 22123456789", "bvn_or_nin"],
    ["NIN12345678901", "bvn_or_nin"],
    ["221 2345 6789", "bvn_or_nin"],
    ["221-2345-6789, thanks", "bvn_or_nin"],
    ["２２１２３４５６７８９", "bvn_or_nin"],
    ["٢٢١٢٣٤٥٦٧٨٩", "bvn_or_nin"],
    ["Pay GTBank 0123456789", "account_number"],
    ["0123 456 789", "account_number"],
    ["0123456789 5000", "account_number"],
    ["send 5000 to 0123 456 789", "account_number"],
    ["a/c0123456789", "account_number"],
    ["PEN 1234 5678 9012", "pension_pin"],
    ["pen123456789012", "pension_pin"],
  ])("%s: %s", (text, kind) => {
    expect(privateNumberIn(text)).toBe(kind);
  });

  it.each([
    "Hello, I'm at the gate",
    "Call me on 08031234567",
    "+234 803 123 4567",
    "0803 123 4567 or 0901-234-5678",
    "Shift 2026-12-22T14:08:03Z",
    "22/12/2026 08:00 to 23/12/2026 20:00",
    "₦1,500,000,000 approved",
    "₦22123456789",
    "Invoice INV-000123, 12 people, 3 sites",
    "Ref 6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6b",
    "123456789",
    "Tracking 123456789012345",
  ])("leaves alone: %s", (text) => {
    expect(privateNumberIn(text)).toBeNull();
  });

  it("says what it looks like, never the number", () => {
    for (const text of Object.values(PRIVATE_NUMBER_WARNINGS)) expect(text).not.toMatch(/\d/);
  });
});

describe("inputs", () => {
  it("a message is trimmed, counted in characters as the database counts, and never quoted back", () => {
    expect(messageBody.parse("  hi \n")).toBe("hi");
    expect(messageBody.safeParse("👍".repeat(CHAT_LIMITS.messageChars)).success).toBe(true);
    const long = messageBody.safeParse("secret ".repeat(1000));
    expect(long.success).toBe(false);
    expect(JSON.stringify(long.error?.issues)).not.toContain("secret");
    for (const bad of ["", "   ", "a\u0000b", "\ud83d", 5, null]) {
      expect(messageBody.safeParse(bad).success).toBe(false);
    }
  });

  it("takes no company, no sender and no other field", () => {
    const base = {
      conversationId: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6b",
      clientKey: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6c",
      body: "Hi",
    };
    expect(sendMessageSchema.safeParse(base).success).toBe(true);
    expect(sendMessageSchema.safeParse({ ...base, organisationId: base.clientKey }).success).toBe(
      false,
    );
    expect(sendMessageSchema.safeParse({ ...base, senderId: base.clientKey }).success).toBe(false);
    expect(
      readMessagesSchema.safeParse({ conversationId: base.clientKey, beforeSeq: 1, afterSeq: 1 })
        .success,
    ).toBe(false);
  });
});

describe("the actions", () => {
  const input = {
    conversationId: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6b",
    clientKey: "6f1b8f0e-6b0a-4a51-9d8f-1c2d3e4f5a6c",
    body: "my private words",
  };

  beforeEach(() => {
    session.worker = { type: "not_worker" };
    session.manager = null;
    session.rpc.mockReset();
  });

  it("nobody signed in sends nothing", async () => {
    const { sendMessageAction } = await import("@/server/chat/actions");
    expect(await sendMessageAction(input)).toMatchObject({ ok: false, code: "signed_out" });
    expect(session.rpc).not.toHaveBeenCalled();
  });

  it("a worker's own company, and a manager's active one", async () => {
    const { sendMessageAction } = await import("@/server/chat/actions");
    session.rpc.mockResolvedValue({
      data: { id: "m", seq: 1, created_at: "t", repeated: false },
      error: null,
    });
    session.worker = { type: "worker", session: { userId: "w", organisationId: "worker-co" } };
    expect(await sendMessageAction(input)).toEqual({
      ok: true,
      data: { id: "m", seq: 1, createdAt: "t", repeated: false, file: null },
    });
    session.worker = { type: "not_worker" };
    session.manager = { user: { id: "u" }, active: { organisationId: "manager-co" } };
    await sendMessageAction(input);
    expect(session.rpc.mock.calls.map((c) => c[1].p_organisation_id)).toEqual([
      "worker-co",
      "manager-co",
    ]);
  });

  it("a failure logs a code only: never the words, nor a row the database quotes", async () => {
    const { sendMessageAction } = await import("@/server/chat/actions");
    session.manager = { user: { id: "u" }, active: { organisationId: "c" } };
    session.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message: "failed for my private words",
        details: "Failing row contains (my private words)",
      },
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await sendMessageAction(input);
      expect(result).toMatchObject({ ok: false, code: "failed" });
      expect(JSON.stringify([result, log.mock.calls])).not.toContain("private words");
      expect(JSON.stringify(log.mock.calls)).toContain("23514");
    } finally {
      log.mockRestore();
    }
    session.rpc.mockResolvedValue({ data: null, error: { code: "MLCHF", message: "x" } });
    expect(await sendMessageAction(input)).toMatchObject({ ok: false, code: "MLCHF" });
  });
});

describe("boundaries", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? files(full) : /\.tsx?$/.test(name) ? [full] : [];
    });

  it("no file reads chats with the secret key, or straight from the tables", () => {
    const offenders = files("src").filter((file) => {
      if (file.endsWith(path.join("types", "db.ts"))) return false;
      const text = readFileSync(file, "utf8");
      return (
        /from\(\s*["'`]chat_/.test(text) ||
        (/["'`]chat_[a-z_]+["'`]/.test(text) && /supabase\/admin|createAdminSupabase/.test(text))
      );
    });
    // Slice 14.4a: files need the server's key, for their bytes and these four functions only. None of
    // them reads a chat or decides who may: files.ts asks that as the person.
    const storage = path.join("src", "server", "chat", "file-storage.ts");
    expect(offenders).toEqual([storage]);
    const asked = readFileSync(storage, "utf8").match(/rpc\(\s*"[a-z_]+"/g);
    expect(asked?.map((a) => a.replace(/.*"(.*)"/s, "$1")).sort()).toEqual([
      "chat_file_dropped",
      "chat_file_ready",
      "chat_files_swept",
      "chat_files_to_sweep",
    ]);
  });

  it("the database's chat refusals never quote what was typed", () => {
    const sql = [
      "supabase/migrations/20270103100000_team_chat.sql",
      "supabase/migrations/20270108140000_chat_attachments.sql",
    ]
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const raised = [
      ...sql.matchAll(/raise exception '((?:[^']|'')*)'([^;]*)using errcode = 'ML(?:CH|FI)/g),
    ];
    expect(raised.length).toBeGreaterThan(25);
    for (const [, text, args] of raised) {
      expect(text).not.toContain("%");
      expect(args!.trim()).toBe("");
    }
    for (const code of "0123456789ABCDEFG") expect(REFUSALS).toHaveProperty(`MLCH${code}`);
    for (const code of "123456789") expect(REFUSALS).toHaveProperty(`MLFI${code}`);
  });
});
