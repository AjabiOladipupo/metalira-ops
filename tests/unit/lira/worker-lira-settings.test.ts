/**
 * Slice 9.6 (docs/PHASE_9.md "What 9.6 built"): worker Lira's settings, notice, caps and gate,
 * without a database. The database's own checks are in tests/rls/worker-lira.test.ts.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { WORKER_LIRA_NOTICE } from "@/lib/messages/worker-lira";
import {
  parseWorkerLiraState,
  workerLiraEntry,
  workerLiraGateOpen,
  workerLiraWaitingFor,
  workerLiraWaitingMessage,
  WORKER_LIRA_DAY_CAP,
  WORKER_LIRA_MAX_OUTPUT_TOKENS,
  WORKER_LIRA_MAX_STEPS,
  WORKER_LIRA_MONTH_CAP,
} from "@/lib/worker-lira";
import { MutationError, runMutation, type MutationContext } from "@/server/identity/mutate";
import { workerLiraConfig, workerLiraGate } from "@/server/lira/worker/config";
import { makeSetWorkerLiraSpec } from "@/server/lira/worker/settings";

const MIGRATION = readFileSync(
  "supabase/migrations/20261212170000_worker_lira_settings.sql",
  "utf8",
);

const env = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv;

const CLOSED = { privacyApproved: false, transferConfirmed: false };
const OPEN = { privacyApproved: true, transferConfirmed: true };

describe("the owner's caps (decision 4, 11 Dec 2026)", () => {
  it("are 5 a day, 30 a month, 3 tool steps and 300 output tokens", () => {
    expect(WORKER_LIRA_DAY_CAP).toBe(5);
    expect(WORKER_LIRA_MONTH_CAP).toBe(30);
    expect(WORKER_LIRA_MAX_STEPS).toBe(3);
    expect(WORKER_LIRA_MAX_OUTPUT_TOKENS).toBe(300);
  });

  it("are the database's too", () => {
    expect(MIGRATION).toMatch(
      /\) >= 5 then\s+raise exception 'You''ve asked 5 questions today\.' using errcode = 'MLWL2'/,
    );
    expect(MIGRATION).toMatch(
      /\) >= 30 then\s+raise exception 'You''ve asked 30 questions this month\.' using errcode = 'MLWL3'/,
    );
    expect(MIGRATION).toContain("2 * (");
  });
});

describe("the shipping gate (owner, 12 Dec 2026)", () => {
  it("opens only when both the privacy notice and the AI agreement are in place", () => {
    expect(workerLiraGateOpen(CLOSED)).toBe(false);
    expect(workerLiraGateOpen({ privacyApproved: true, transferConfirmed: false })).toBe(false);
    expect(workerLiraGateOpen({ privacyApproved: false, transferConfirmed: true })).toBe(false);
    expect(workerLiraGateOpen(OPEN)).toBe(true);
  });

  it("tells the owner what it waits for", () => {
    expect(workerLiraWaitingMessage(CLOSED)).toBe(
      "Waiting for: the lawyer's approval of the privacy notice, and the AI service agreement.",
    );
    expect(workerLiraWaitingFor({ privacyApproved: true, transferConfirmed: false })).toEqual([
      "the AI service agreement",
    ]);
    expect(workerLiraWaitingMessage(OPEN)).toBeNull();
  });

  it("is closed today on the server, whatever LEGAL_DOCS_APPROVED says", () => {
    // The Worker Privacy Notice is a 0.1 draft and the agreement isn't confirmed.
    expect(workerLiraGateOpen(workerLiraGate(env({ LEGAL_DOCS_APPROVED: "true" })))).toBe(false);
    expect(workerLiraGate(env({})).transferConfirmed).toBe(false);
    expect(workerLiraGate(env({ LEGAL_DOCS_APPROVED: "true" })).privacyApproved).toBe(false);
  });

  it("is in the database: the approved version and the agreement setting", () => {
    expect(MIGRATION).toContain(
      "private.legal_document_known('worker_privacy', p_privacy_version)",
    );
    expect(MIGRATION).toContain("p_privacy_version !~ '^0\\.'");
    expect(MIGRATION).toContain("s.key = 'lira_transfer_scc'");
  });
});

type RpcCall = { name: string; args: Record<string, unknown> };

function ownerCtx(rpc: (name: string) => { data: unknown; error: unknown }) {
  const calls: RpcCall[] = [];
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return rpc(name);
    },
  };
  const ctx: MutationContext = {
    supabase: client as unknown as MutationContext["supabase"],
    userId: "00000000-0000-4000-8000-000000000001",
    organisationId: "00000000-0000-4000-8000-0000000000aa",
    role: "owner",
  };
  return { ctx, calls };
}

describe("the owner's switch", () => {
  it("is refused while the gate is closed, before the database is asked", async () => {
    const { ctx, calls } = ownerCtx(() => ({ data: null, error: null }));
    const spec = makeSetWorkerLiraSpec({ gate: () => CLOSED });
    await expect(runMutation(ctx, spec, { enabled: true })).rejects.toMatchObject({
      code: "forbidden",
      message:
        "Waiting for: the lawyer's approval of the privacy notice, and the AI service agreement.",
    });
    expect(calls).toEqual([]);
  });

  it("can always be turned off", async () => {
    const { ctx, calls } = ownerCtx(() => ({
      data: { enabled: false, daily_cap: 100, changed: true },
      error: null,
    }));
    const spec = makeSetWorkerLiraSpec({ gate: () => CLOSED });
    await expect(runMutation(ctx, spec, { enabled: false })).resolves.toEqual({
      enabled: false,
      dailyCap: 100,
      changed: true,
    });
    expect(calls[0]).toMatchObject({ name: "set_worker_lira", args: { p_enabled: false } });
  });

  it("sends the Worker Privacy Notice's version once the gate is open", async () => {
    const { ctx, calls } = ownerCtx(() => ({
      data: { enabled: true, daily_cap: 40, changed: true },
      error: null,
    }));
    const spec = makeSetWorkerLiraSpec({ gate: () => OPEN });
    await runMutation(ctx, spec, { enabled: true, dailyCap: "40" });
    expect(calls[0]!.args).toMatchObject({
      p_enabled: true,
      p_daily_cap: 40,
      p_privacy_version: "0.1",
    });
  });

  it("passes the database's refusal on", async () => {
    const { ctx } = ownerCtx(() => ({
      data: null,
      error: { code: "MLWL8", message: "Lira for workers waits for the lawyer." },
    }));
    const spec = makeSetWorkerLiraSpec({ gate: () => OPEN });
    const error = await runMutation(ctx, spec, { enabled: true }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MutationError);
    expect(error).toMatchObject({ code: "forbidden" });
  });

  it("is the owner's alone", () => {
    expect(makeSetWorkerLiraSpec().roles).toEqual(["owner"]);
    expect(MIGRATION).toContain("not private.has_role(p_organisation_id, array['owner'])");
  });
});

describe("the worker's state and entry", () => {
  const state = {
    available: true,
    notice_version: "1.0",
    notice_read_at: "2026-12-12T10:00:00Z",
    switched_off: false,
    used_today: 2,
    used_month: 9,
  };

  it("parses the database's answer", () => {
    expect(parseWorkerLiraState(state)).toEqual({
      available: true,
      noticeVersion: "1.0",
      noticeReadAt: "2026-12-12T10:00:00Z",
      switchedOff: false,
      usedToday: 2,
      usedMonth: 9,
    });
    expect(parseWorkerLiraState({ ...state, used_today: -1 })).toBeNull();
  });

  it("shows nothing unless available; the notice first; off when the worker switched it off", () => {
    const parsed = parseWorkerLiraState(state)!;
    expect(workerLiraEntry(null, "1.0")).toBeNull();
    expect(workerLiraEntry({ ...parsed, available: false }, "1.0")).toBeNull();
    expect(workerLiraEntry({ ...parsed, switchedOff: true }, "1.0")).toBe("off");
    expect(workerLiraEntry({ ...parsed, noticeVersion: null }, "1.0")).toBe("notice");
    expect(workerLiraEntry(parsed, "2.0")).toBe("notice");
    expect(workerLiraEntry(parsed, "1.0")).toBe("ask");
  });
});

describe("the model", () => {
  const vars = {
    LIRA_MODEL_BASE_URL: "https://openrouter.ai/api/v1",
    LIRA_MODEL_API_KEY: "k",
    LIRA_MODEL: "manager/model",
  };

  it("uses LIRA_WORKER_MODEL, else the manager model, on the same endpoint", () => {
    expect(workerLiraConfig(env(vars))?.model).toBe("manager/model");
    expect(workerLiraConfig(env({ ...vars, LIRA_WORKER_MODEL: "cheap/model" }))).toEqual({
      baseURL: "https://openrouter.ai/api/v1",
      apiKey: "k",
      model: "cheap/model",
    });
    expect(workerLiraConfig(env({ ...vars, LIRA_WORKER_MODEL: "bad model" }))).toBeNull();
    expect(workerLiraConfig(env({ LIRA_WORKER_MODEL: "cheap/model" }))).toBeNull();
  });
});

describe("the worker Lira notice (a draft for the lawyer)", () => {
  const draft = readFileSync("docs/legal/worker-lira-notice.md", "utf8");

  it("is marked DRAFT and matches the text the app shows", () => {
    expect(draft).toContain("**DRAFT, not approved: for the owner's lawyer.** Version 1.0");
    for (const p of WORKER_LIRA_NOTICE.paragraphs) expect(draft).toContain(p);
    expect(draft).toContain(`[${WORKER_LIRA_NOTICE.acknowledge}]`);
  });

  it("is a notice, never consent, and its version is known to the database", () => {
    const text = WORKER_LIRA_NOTICE.paragraphs.join(" ");
    expect(text).not.toMatch(/\b(agree|consent)\b/i);
    expect(text).toContain("switch it off at any time");
    expect(text).toContain("Names are replaced by codes");
    expect(MIGRATION).toContain(`select p_version in ('${WORKER_LIRA_NOTICE.version}')`);
  });

  it("claims no Standard Contractual Clauses until the owner confirms them", () => {
    expect(WORKER_LIRA_NOTICE.paragraphs.join(" ")).not.toContain("Standard Contractual Clauses");
  });
});
