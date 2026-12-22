import type { z } from "zod";

import { accessFromRole, canSeeArea, type Access } from "@/lib/access";
import type { AppMode } from "@/lib/app-mode";
import { canReadPay } from "@/lib/pay-access";
import type { LiraPick } from "@/lib/lira";
import type { BusinessType, Modules } from "@/lib/modules";
import { isManagerRole, type ManagerRole, type Role } from "@/lib/roles";
import type { MutationContext, MutationSpec } from "@/server/identity/mutate";

/**
 * The capability registry's types (slice 2.1, Lira groundwork; docs/LIRA.md).
 *
 * A capability is one thing the product can do for a signed-in person, described so that a
 * screen, a test or, later, the ops agent can find it by a stable name. Registering one changes
 * nothing about how it runs: the Server Action still authorises, validates and writes through
 * `mutate()`, with the user's own client, under RLS.
 *
 * Rules every entry follows:
 * - `name` is stable once shipped (`clients.create`): the agent's tools and the audit trail of
 *   its suggestions refer to it. Rename only with a migration note in docs/LIRA.md.
 * - `input` is the action's existing Zod schema (the one `mutate()` parses), never a copy.
 * - `roles` are the roles `mutate()` checks, taken from the spec where there is one.
 * - **Preview, then confirm.** A write that changes more than one row (`changes: "many"`) or
 *   touches money (`kind: "money"`) must provide `preview`: a function that says what will change,
 *   without changing it, for the screen's confirm step and the agent's confirmation card. Phase 1
 *   entries that predate this rule have no preview yet; they are marked `agent: false` and say why
 *   in `agentNote`, and the registry test holds that line.
 * - `read` and `preview` do no role check of their own: `roles` is the contract a caller must
 *   enforce. Call them only with the signed-in user's own client (`createServerSupabase()`), after
 *   checking the session's role is in `roles` and parsing the input with `input`; never with the
 *   secret key. The ops agent's dispatcher (docs/LIRA.md stage 1) will be the one place that does
 *   this; the registry test fails if this folder imports the admin client.
 * - `agent: true` only when the ops agent may one day offer it: never sign-in or password flows,
 *   never revealing personal data, never the second approver of a two-person rule, never
 *   releasing payroll or moving money (docs/LIRA.md "Safety rules").
 */

export type CapabilityKind = "read" | "write" | "money";

/** Who calls it: a manager in the active company, a worker in the worker app, or anyone. */
export type CapabilityAudience = "manager" | "worker" | "public";

/** How many rows a write changes. `none` for reads and for actions with no database write. */
export type CapabilityChanges = "none" | "one" | "many";

/** What a write will do, in plain English, before it runs. */
export interface CapabilityPreview {
  /** One sentence, numbers first: "Adds Coastline Logistics with 1 contact and 1 site." */
  summary: string;
  /** The rows that will change. Masked values only; never personal data in clear. */
  changes: { label: string; before?: string; after: string }[];
  /**
   * The same rows for a Lira card, when some of `changes` are too long or too many for one (a card
   * never shortens a value, it refuses). The screens show `changes`.
   */
  cardChanges?: { label: string; before?: string; after: string }[];
  /**
   * Something the person must tick to confirm, sent as this field (slice 12.4: nobody left who can
   * approve payroll). The database refuses the change without it.
   */
  mustTick?: { name: string; label: string };
  /**
   * Rows the person may untick before confirming (Lira decision 28, the reusable pick card): each
   * keyed, so Confirm sends only the keys still ticked. Shown on a Lira card only for a card
   * config with `pick`; the screens don't use it.
   */
  pick?: LiraPick;
}

export type PreviewFn<S extends z.ZodType> = (
  ctx: MutationContext & { data: z.output<S> },
) => Promise<CapabilityPreview> | CapabilityPreview;

/** Points at the exported Server Action this capability backs (`src/server/x/actions.ts#name`). */
export interface ActionRef {
  module: string;
  export: string;
}

/**
 * Who is asking, for a read that answers across areas (Lira's composite reads, L2.3): each of
 * its sections checks the role of the read it reuses and whether that part of the app is on, so
 * the person sees only what they could already see. Set by Lira's dispatcher from the signed-in
 * session (never from input); a plain read ignores it, and a composite read refuses without it.
 */
export interface ReadViewer {
  userId: string;
  role: ManagerRole;
  /** Their packs (slice CR.1); without it, the access `role` gives. */
  access?: Access;
  modules: Modules;
  businessType: BusinessType;
  /**
   * Simple or Full (slice 11.8), for the reads that offer screens (slice 11.9's `setup.progress`
   * and `help.search`); a read that finds it missing reads it from the company, and a company it
   * can't read counts as Full (nothing hidden).
   */
  appMode?: AppMode;
}

/** The viewer's packs and areas: the session's access, or what the built-in `role` gives. */
export function viewerAccess(viewer: ReadViewer): Access {
  return viewer.access ?? accessFromRole(viewer.role);
}

/**
 * Whether a read puts pay next to names for this viewer (L2.R decision C, CR.5): a role that sees
 * pay on screen (`canReadPay`) and, for a custom role, shows the Payroll area.
 */
export function viewerSeesPay(viewer: ReadViewer | undefined): boolean {
  if (!viewer) return false;
  const access = viewerAccess(viewer);
  return canReadPay(access) && canSeeArea(access, "payroll");
}

/** What a read gets: the person's own client and company, and who they are when known. */
export type ReadContext = Omit<MutationContext, "role" | "userId"> & {
  viewer?: ReadViewer;
  /**
   * Worker Lira (slice 9.7): the asking worker's own record, set by worker Lira's dispatcher from
   * the worker's signed-in session, never from input. The `me.*` reads that need it refuse without
   * it; the database narrows every one of them to the session's own record anyway.
   */
  workerId?: string;
};

export interface Capability<S extends z.ZodType = z.ZodType> {
  name: string;
  /** One line of plain English: what it does, for whom. */
  description: string;
  kind: CapabilityKind;
  audience: CapabilityAudience;
  /** Manager roles that may use it. Empty for worker and public capabilities. */
  roles: readonly ManagerRole[];
  /**
   * Packs that are never a kind, beside `roles`, whose holders may also use it (slice 8.6: the
   * Projects pack a custom role may hold, owner decision 1 of Phase 8). Lira's dispatcher and
   * card path check `roles` and these together (`capabilityPacks`).
   */
  packs?: readonly Role[];
  /** The Zod schema the action parses, or null when it takes no input or keeps it private. */
  input: S | null;
  changes: CapabilityChanges;
  /** The Server Action behind it, or null for a read with no action (see `read`). */
  action: ActionRef | null;
  /** Required for `changes: "many"` and `kind: "money"` unless `agent` is false. */
  preview?: PreviewFn<S>;
  /** For reads: the function that answers it, with the user's own client. */
  read?: (ctx: ReadContext, input: z.output<S>) => Promise<unknown>;
  /** Whether the ops agent may ever offer this (see the rules above). */
  agent: boolean;
  /** Why `agent` is false, when it is. */
  agentNote?: string;
}

/** Every pack that may use a capability: its manager roles and its extra packs. */
export function capabilityPacks(c: Pick<Capability, "roles" | "packs">): readonly Role[] {
  return c.packs ? [...c.roles, ...c.packs] : c.roles;
}

type SpecLike<S extends z.ZodType> = Pick<MutationSpec<S, unknown>, "schema" | "roles">;

/** The input schema and roles of a `mutate()` spec, so the registry never drifts from it. */
export function fromSpec<S extends z.ZodType>(
  spec: SpecLike<S>,
): { input: S; roles: readonly ManagerRole[] } {
  // Manager specs list manager roles only; anything else is never a manager capability's role.
  return { input: spec.schema, roles: spec.roles.filter(isManagerRole) };
}
