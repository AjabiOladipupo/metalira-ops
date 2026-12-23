import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import {
  accessFromRole,
  areaHiddenMessage,
  canSeeArea,
  hasAnyPack,
  type Access,
  type GateArea,
} from "@/lib/access";
import { inAppWords } from "@/lib/db-words";
import type { SendableAuditChannel } from "@/lib/audit-channel";
import { WRONG_COMPANY } from "@/lib/company-check";
import { moduleName, type ModuleId } from "@/lib/modules";
import { GENERIC_REFUSAL, PERMISSION_REFUSALS, refusalCodeOf, refusalText } from "@/lib/refusals";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Role } from "@/lib/roles";
import type { Database } from "@/types/db";

import { logAuditEvent, type AuditEvent } from "./audit";
import { getSession } from "./session";

/**
 * The one way server code changes data. Every Server Action that writes goes through
 * `mutate()`:
 *
 * 1. Authorise: a signed-in manager whose role in the active organisation is in `roles`.
 * 2. Validate: parse the raw input with the Zod `schema`.
 * 3. Run: `run()` writes with the user's own Supabase client, so row-level security applies.
 * 4. Audit: every row change is logged by the database's AFTER triggers
 *    (private.audit_row_change) in the same transaction as the write, so a change can never
 *    land without its audit row. `event` adds an app-level entry (for example a reason, or an
 *    action that changes no row) through public.log_audit after `run()` succeeds.
 *
 * A write that touches several rows, or money, belongs in one SQL function called from `run()`
 * (private definer behind a public invoker wrapper), because supabase-js has no transactions.
 */

export type MutationErrorCode = "unauthenticated" | "forbidden" | "invalid" | "failed";

export class MutationError extends Error {
  override name = "MutationError";
  constructor(
    readonly code: MutationErrorCode,
    message: string,
    fieldErrors: Partial<Record<string, string>> = {},
    options?: { cause?: unknown; forModel?: string },
  ) {
    // Shown to a person, and some are the database's own words (src/lib/db-words.ts).
    super(inAppWords(message), options);
    this.fieldErrors = Object.fromEntries(
      Object.entries(fieldErrors).map(([field, said]) => [field, said && inAppWords(said)]),
    );
    this.forModel = options?.forModel;
  }

  readonly fieldErrors: Partial<Record<string, string>>;

  /** What Lira's model is told instead, when the message names people it shouldn't be sent. */
  readonly forModel: string | undefined;
}

export interface MutationContext {
  supabase: SupabaseClient<Database>;
  userId: string;
  organisationId: string;
  /**
   * The caller's role in the organisation. A manager's for `mutate()`; the worker app's crew
   * clock-in (slice 3.6) passes `worker` for a worker-supervisor.
   */
  role: Role;
  /**
   * What the caller may do (slice CR.1): their packs. `mutate()` sets it from the session; a
   * context without it (tests, the worker app) gets the access its `role` gives.
   */
  access?: Access;
}

export interface MutationSpec<S extends z.ZodType, R> {
  /** Validates the raw input (usually form fields). */
  schema: S;
  /** Roles in the active organisation that may make this change: any pack of the caller's. */
  roles: readonly Role[];
  /**
   * Audit channel for the rows this change writes (src/lib/audit-channel.ts). Leave out for
   * the manager app (`web`); the people import commit sets `import`.
   */
  channel?: SendableAuditChannel;
  /**
   * The module switch this change belongs to (slice 3.0). `mutate()` refuses it with "This part
   * is switched off" when the company has that module off. A product switch, not a permission:
   * row-level security still governs the Data API whatever the switches say.
   */
  module?: ModuleId;
  /**
   * The part of the app this change belongs to (slice CR.4), or null when it belongs to none
   * (exports pick their list's, the worker app, Lira's own bookkeeping). `runMutation()` refuses
   * it when the caller's custom role hides the area, whatever page or card called it. Required,
   * so every new change says where it lives. A list names a change that needs several parts at
   * once (paying payslips from a bank statement needs Collections and Payroll).
   */
  area: GateArea | readonly GateArea[] | null;
  /** Makes the change. Scope every query to `organisationId`. */
  run: (args: MutationContext & { data: z.output<S> }) => Promise<R>;
  /** Optional app-level audit entry, written after `run()` succeeds. Not for row changes. */
  event?: (args: {
    result: R;
    data: z.output<S>;
  }) => Omit<AuditEvent, "organisationId"> | null | undefined;
}

/**
 * The subscription's refusals (slice 9.4, migration 20261212150000): read-only until paid
 * (MLSU1), the trial's 50 workers (MLSU2), the month's Lira questions (MLSU3) and the Services
 * plan's limits (MLSU4), and a feature paused by Metalira support (MLFK1, slice AP.4). Found on the error or anywhere down its `cause` chain, so a spec that
 * wrapped the database error still shows the database's own sentence. Null for anything else.
 */
export const SUBSCRIPTION_REFUSAL_CODES = ["MLSU1", "MLSU2", "MLSU3", "MLSU4", "MLFK1"] as const;

export function subscriptionRefusal(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (typeof current === "object") {
      const { code, message } = current as { code?: unknown; message?: unknown };
      if (
        typeof code === "string" &&
        (SUBSCRIPTION_REFUSAL_CODES as readonly string[]).includes(code)
      ) {
        return typeof message === "string" && message
          ? message
          : "Paused until the subscription is paid. An owner can pay on Settings > Your Metalira plan.";
      }
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return null;
}

/**
 * The error for a refusal with plain words: `forbidden` when it is about who may act (role, area,
 * hold, two-person rule; `PERMISSION_REFUSALS`), so routes that answer 403 on it still do, and
 * `invalid` for the rest. The words are the same either way.
 */
function plainRefusalError(code: string | null, plain: string, cause: unknown): MutationError {
  const kind = code !== null && PERMISSION_REFUSALS.has(code) ? "forbidden" : "invalid";
  return new MutationError(kind, plain, {}, { cause });
}

/** The parts of the app a spec's `area` names, none for null. */
export function specAreas(area: GateArea | readonly GateArea[] | null): readonly GateArea[] {
  if (area === null) return [];
  return typeof area === "string" ? [area] : area;
}

/** `mutate()` with the caller's context supplied. Used directly by tests. */
export async function runMutation<S extends z.ZodType, R>(
  ctx: MutationContext,
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<R> {
  const access = accessOf(ctx);
  if (!hasAnyPack(access, spec.roles)) {
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
  const hidden = specAreas(spec.area).find((area) => !canSeeArea(access, area));
  if (hidden) {
    throw new MutationError("forbidden", areaHiddenMessage(hidden, access));
  }

  const parsed = spec.schema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "");
      if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    throw new MutationError("invalid", "Check the highlighted fields.", fieldErrors);
  }
  const data = parsed.data as z.output<S>;

  let result: R;
  try {
    result = await spec.run({ ...ctx, access, data });
  } catch (error) {
    // Slice 9.4: a change the subscription pauses says why, whatever the spec made of it.
    const paused = subscriptionRefusal(error);
    if (paused) throw new MutationError("forbidden", paused, {}, { cause: error });
    // Slice 11.0: a refusal the database raised says why, who can do it and what to do next
    // (src/lib/refusals.ts). A spec that already gave its own words keeps them; one that only
    // wrapped the database's error in the generic sentence gets the plain words. An unknown
    // code keeps the generic sentence.
    if (error instanceof MutationError) {
      if (error.code === "failed" && error.message === GENERIC_REFUSAL) {
        const code = refusalCodeOf(error);
        const plain = refusalText(code);
        if (plain) throw plainRefusalError(code, plain, error.cause ?? error);
      }
      throw error;
    }
    const code = refusalCodeOf(error);
    const plain = refusalText(code);
    if (plain) throw plainRefusalError(code, plain, error);
    throw new MutationError("failed", GENERIC_REFUSAL, {}, { cause: error });
  }

  const event = spec.event?.({ result, data });
  if (event) {
    await logAuditEvent(ctx.supabase, { ...event, organisationId: ctx.organisationId });
  }
  return result;
}

const MODULE_COLUMNS = {
  shifts: "shifts_enabled",
  people: "people_enabled",
  payroll: "payroll_enabled",
} as const satisfies Record<ModuleId, string>;

/**
 * Refuses a change in a module the organisation has switched off (slice 3.0), read under RLS as
 * the caller. A company row the caller can't read is left to the change itself to refuse.
 */
export async function assertModuleOn(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  module: ModuleId,
): Promise<void> {
  const { data, error } = await supabase
    .from("organisations")
    .select("shifts_enabled, people_enabled, payroll_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) {
    throw new MutationError("failed", "The change was not saved.", {}, { cause: error });
  }
  if (data && data[MODULE_COLUMNS[module]] === false) {
    throw new MutationError(
      "forbidden",
      `This part is switched off. ${moduleName(module)} is off for your company.`,
    );
  }
}

/** Authorises, validates, runs and audits one change for the signed-in manager. */
export async function mutate<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<R> {
  const session = await getSession();
  if (!session) throw new MutationError("unauthenticated", "Sign in to make changes.");
  // "invalid", not "forbidden": the role is fine, and actions show these words as they are.
  if (session.madeForAnotherCompany) throw new MutationError("invalid", WRONG_COMPANY);
  if (!session.active) throw new MutationError("forbidden", "Your role can't make this change.");

  const supabase = await createServerSupabase({ channel: spec.channel });
  if (spec.module) {
    await assertModuleOn(supabase, session.active.organisationId, spec.module);
  }
  return runMutation(
    {
      supabase,
      userId: session.user.id,
      organisationId: session.active.organisationId,
      role: session.active.role,
      // Slice CR.3: the packs read with the session (a custom role's come from its row).
      access: session.active.access,
    },
    spec,
    input,
  );
}

/**
 * The packs a mutation's caller holds (CR.3): the session's access when the context carries it,
 * otherwise what the built-in `role` gives. Pass this, never `ctx.role`, to pack checks.
 */
export function accessOf(ctx: { role: Role; access?: Access }): Access {
  return ctx.access ?? accessFromRole(ctx.role);
}
