import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  ATTENDANCE_LABELS,
  type AttendanceScope,
  type AttendanceVersion,
} from "@/lib/attendance-groups";
import { formatDate } from "@/lib/dates";
import { WORKER_CATEGORY_LABELS } from "@/lib/people";
import type { ManagerRole } from "@/lib/roles";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { throwAttendanceRefusal } from "./attendance-refusal";

/**
 * Who clocks in (slice 12.9, docs/PHASE_12.md 12.9): on or off for a staff category, a department,
 * an office or one person, from a date. The owner, a super admin or HR sets it on screen: never
 * through Lira, never for themselves. The database decides everything (`public.set_attendance`);
 * this words its answer. Nobody paid by the day or hour can be off, and booked shifts come off the
 * roster first.
 */

type Client = SupabaseClient<Database>;
type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

/** Who sets it. The database checks the same. */
export const ATTENDANCE_WRITERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

/** Who reads the settings (RLS on `attendance_settings`). */
export const ATTENDANCE_READERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

export const attendanceSchema = z.object({
  scope: z.enum(["worker", "category", "department", "site"], "Choose who it is for"),
  /** An id, or the staff category. */
  target: z.string().trim().min(1, "Choose who it is for").max(60, "Choose who it is for"),
  attendance: z.enum(["on", "off", "follow"], "Choose one"),
  effectiveFrom: z.iso.date("Choose the date"),
  noApproverKnown: z
    .literal("on")
    .optional()
    .transform((v) => v === "on"),
});

type Input = z.output<typeof attendanceSchema>;

const personSchema = z.object({
  worker_id: z.string(),
  name: z.string(),
  staff_id: z.string().nullable(),
});

const resultSchema = z.object({
  before: z.enum(["on", "off", "follow"]),
  cancels: z.array(z.object({ attendance: z.enum(["on", "off", "follow"]), from: z.iso.date() })),
  changed: z.object({ count: z.number().int(), names: z.array(z.string()) }),
  paid_by_time: z.array(personSchema.extend({ from: z.iso.date() })),
  booked: z.array(
    personSchema.extend({ first: z.iso.date(), shifts: z.number().int().positive() }),
  ),
  kept_own: z.boolean(),
  /** Slice 12.8d: somebody could approve the first pay it changes before, and nobody after. */
  no_approver: z.boolean(),
});

type Result = z.output<typeof resultSchema>;

async function callSet(ctx: Ctx, data: Input, dryRun: boolean): Promise<Result> {
  const { data: raw, error } = await ctx.supabase.rpc("set_attendance", {
    p_organisation_id: ctx.organisationId,
    p_scope: data.scope,
    p_target: data.target,
    p_attendance: data.attendance,
    p_effective_from: data.effectiveFrom,
    p_dry_run: dryRun,
    ...(data.noApproverKnown ? { p_no_approver_known: true } : {}),
  });
  if (error) {
    throwAttendanceRefusal(error);
    if (error.code === "42501") {
      throw new MutationError(
        "forbidden",
        "Your role can't change who clocks in. The owner or HR does.",
      );
    }
    if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
    throw new Error(`Database refused the change (${error.code})`);
  }
  return resultSchema.parse(raw);
}

async function targetName(ctx: Ctx, data: Input): Promise<string> {
  const read = async (table: "departments" | "sites") => {
    const { data: row } = await ctx.supabase
      .from(table)
      .select("name")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", data.target)
      .maybeSingle();
    return row?.name ?? "This group";
  };
  if (data.scope === "category") {
    return (WORKER_CATEGORY_LABELS as Record<string, string>)[data.target] ?? "This category";
  }
  if (data.scope === "department") return read("departments");
  if (data.scope === "site") return read("sites");
  const { data: row } = await ctx.supabase
    .from("workers")
    .select("first_name, last_name")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.target)
    .maybeSingle();
  return row ? `${row.first_name} ${row.last_name}`.trim() : "This person";
}

const LISTED = 20;

function listed(items: readonly string[]): string {
  return items.length <= LISTED
    ? items.join(", ")
    : `${items.slice(0, LISTED).join(", ")} and ${items.length - LISTED} more`;
}

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * The database's own checks with nothing saved: who it changes, and what is in the way. `blocked`
 * when saving would be refused, so the screen doesn't offer it.
 */
export async function checkAttendance(
  ctx: Ctx,
  data: Input,
): Promise<{ preview: CapabilityPreview; blocked: boolean }> {
  const [r, name] = await Promise.all([callSet(ctx, data, true), targetName(ctx, data)]);
  const from = formatDate(data.effectiveFrom);
  const pay = r.paid_by_time.map((p) => (p.staff_id ? `${p.name} (${p.staff_id})` : p.name));
  const booked = r.booked.map(
    (p) =>
      `${p.name}: ${p.shifts} ${p.shifts === 1 ? "shift" : "shifts"} from ${formatDate(p.first)}`,
  );
  const shifts = r.booked.reduce((n, p) => n + p.shifts, 0);
  const cancels = r.cancels
    .map((c) => `${ATTENDANCE_LABELS[c.attendance].toLowerCase()} from ${formatDate(c.from)}`)
    .join(" and ");
  const blocked = pay.length > 0 || booked.length > 0;
  const does =
    data.attendance === "off"
      ? `From ${from}, ${name}: no clocking in, shifts or hours. Pay is the monthly salary in full, with leave and deductions as usual.`
      : data.attendance === "on"
        ? `From ${from}, ${name}: clocks in, with shifts and timesheets as usual.`
        : `From ${from}, ${name} has no setting of its own: the next one that applies decides, or everyone clocks in.`;
  const summary = [
    does,
    data.scope === "worker"
      ? null
      : r.changed.count === 0
        ? "Nobody's clocking in changes now."
        : `${people(r.changed.count)} ${r.changed.count === 1 ? "changes" : "change"}.`,
    pay.length > 0
      ? `This can't be saved yet: ${people(pay.length)} paid by the day or hour would be paid nothing. Move them to monthly pay first, or set clocking in to on for them.`
      : null,
    booked.length > 0
      ? `This can't be saved yet: ${people(booked.length)} ${booked.length === 1 ? "holds" : "hold"} ${shifts} ${shifts === 1 ? "shift" : "shifts"} after the start. Take them off the rota first, or choose a later date.`
      : null,
    r.kept_own
      ? "You are in this group. You stay as you are now: someone else sets it for you."
      : null,
    cancels ? `This replaces the planned change: ${cancels}.` : null,
  ]
    .filter((x) => x !== null)
    .join(" ");
  const preview: CapabilityPreview = {
    summary,
    changes: [
      {
        label: name,
        before: ATTENDANCE_LABELS[r.before],
        after: ATTENDANCE_LABELS[data.attendance],
      },
      { label: "From", after: from },
      ...(data.scope !== "worker" && r.changed.count > 0
        ? [
            {
              label: "Changes for",
              after:
                r.changed.count > r.changed.names.length
                  ? `${r.changed.names.join(", ")} and ${r.changed.count - r.changed.names.length} more`
                  : r.changed.names.join(", "),
            },
          ]
        : []),
      ...(pay.length > 0 ? [{ label: "Paid by the day or hour", after: listed(pay) }] : []),
      ...(booked.length > 0 ? [{ label: "Shifts to remove first", after: listed(booked) }] : []),
    ],
    ...(r.no_approver && !blocked
      ? {
          mustTick: {
            name: "noApproverKnown",
            label:
              "I know that after this nobody can approve the pay it changes: whoever switches clocking in can't approve it. To clear it, set it back and ask someone who doesn't approve payroll to do it.",
          },
        }
      : {}),
  };
  return { preview, blocked };
}

export const previewAttendance = async (ctx: Ctx, data: Input): Promise<CapabilityPreview> =>
  (await checkAttendance(ctx, data)).preview;

export const attendanceSpec: MutationSpec<typeof attendanceSchema, null> = {
  area: "people",
  module: "people",
  schema: attendanceSchema,
  roles: ATTENDANCE_WRITERS,
  run: async (ctx) => {
    await callSet(ctx, ctx.data, false);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const VERSION_COLUMNS =
  "id, version, scope, worker_id, category, department_id, department_name, site_id, attendance, effective_from, keeps_own, created_at, created_by";

/** Every version for groups (`workerId` null), or for one person, newest first. */
export async function loadAttendanceVersions(
  supabase: Client,
  organisationId: string,
  filter: { workerId: string } | "groups" | "people",
): Promise<AttendanceVersion[]> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("attendance_settings")
        .select(VERSION_COLUMNS)
        .eq("organisation_id", organisationId);
      if (filter === "groups") q = q.neq("scope", "worker");
      else if (filter === "people") q = q.eq("scope", "worker");
      else q = q.eq("scope", "worker").eq("worker_id", filter.workerId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id", { ascending: true }).limit(limit);
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read who clocks in (${error.code})`);
  const ids = [...new Set(data.map((r) => r.created_by))];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", ids.slice(0, 200));
    for (const p of profiles ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  return data
    .map((r) => ({
      id: r.id,
      version: r.version,
      scope: r.scope as AttendanceScope,
      target: r.worker_id ?? r.category ?? r.department_id ?? r.site_id ?? "",
      departmentName: r.department_name,
      attendance: r.attendance as AttendanceVersion["attendance"],
      effectiveFrom: r.effective_from,
      keepsOwn: r.keeps_own,
      createdAt: r.created_at,
      byName: names.get(r.created_by) ?? null,
    }))
    .sort((a, b) => b.version - a.version);
}

export interface PersonAttendance {
  from: string;
  off: boolean;
  source: string | null;
  sourceName: string | null;
}

/** One person's answer from today, and each change after it. */
export async function loadPersonAttendance(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<PersonAttendance[]> {
  const { data, error } = await supabase.rpc("person_attendance", {
    p_organisation_id: organisationId,
    p_worker_id: workerId,
  });
  if (error) throw new Error(`Could not read whether they clock in (${error.code})`);
  const rows = data ?? [];
  const idsOf = (source: string) =>
    [...new Set(rows.filter((r) => r.source === source).map((r) => r.source_id))].filter(Boolean);
  const names = new Map<string, string>();
  for (const [source, table] of [
    ["department", "departments"],
    ["site", "sites"],
  ] as const) {
    const ids = idsOf(source);
    if (ids.length === 0) continue;
    const { data: named } = await supabase
      .from(table)
      .select("id, name")
      .eq("organisation_id", organisationId)
      .in("id", ids);
    for (const n of named ?? []) names.set(n.id, n.name);
  }
  return rows.map((r) => ({
    from: r.from_date,
    off: r.off,
    source: r.source,
    sourceName:
      r.source === "category"
        ? ((WORKER_CATEGORY_LABELS as Record<string, string>)[r.source_id] ?? null)
        : (names.get(r.source_id) ?? null),
  }));
}

/** One run of days someone doesn't clock in. */
export interface OffSpan {
  workerId: string;
  from: string;
  to: string;
}

/**
 * Who doesn't clock in between two dates (400 days at most), for rotas and checks. A line manager
 * gets their own team. Empty for a company where everyone clocks in.
 */
export async function loadAttendanceOff(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
): Promise<OffSpan[]> {
  const spans: OffSpan[] = [];
  // Only an empty page ends the read: a project's page limit may be below what is asked for.
  for (let start = 0; ;) {
    const { data, error } = await supabase
      .rpc("attendance_off_people", {
        p_organisation_id: organisationId,
        p_from: from,
        p_to: to,
      })
      .range(start, start + 999);
    if (error) throw new Error(`Could not read who clocks in (${error.code})`);
    for (const r of data ?? []) {
      spans.push({ workerId: r.worker_id, from: r.from_date, to: r.to_date });
    }
    if ((data ?? []).length === 0) return spans;
    start += (data ?? []).length;
  }
}

const myAttendanceSchema = z.object({ off: z.boolean(), clock: z.boolean(), hours: z.boolean() });

export type MyAttendance = z.output<typeof myAttendanceSchema>;

/** Everyone clocks in until a setting says otherwise. */
export const CLOCKS_IN: MyAttendance = { off: false, clock: true, hours: true };

/**
 * The signed-in person's own record: whether they clock in today, whether the clock still shows (a
 * shift they hold, or an open clock-in), and whether they have recent hours. A failed read shows
 * everything, as before: the database still decides each clock-in.
 */
export async function loadMyAttendance(
  supabase: Client,
  organisationId: string,
): Promise<MyAttendance> {
  const { data, error } = await supabase.rpc("my_attendance", {
    p_organisation_id: organisationId,
  });
  if (error) {
    console.error("my_attendance.failed:", error.code);
    return CLOCKS_IN;
  }
  const parsed = myAttendanceSchema.safeParse(data);
  return parsed.success ? parsed.data : CLOCKS_IN;
}
