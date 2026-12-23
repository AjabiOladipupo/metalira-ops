import "server-only";

import { z } from "zod";

import type { AlertsReply, AlertsState } from "@/lib/alerts/types";
import type { AlertApp } from "@/lib/alerts/alert";
import { pushAddressOk } from "@/lib/alerts/push-hosts";
import { isCrossSiteRequest } from "@/lib/cross-site";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { chatContext, type ChatContext } from "@/server/chat/context";

import { alertKey, type AlertKey } from "./keys";
import { pushKeysOk } from "./web-push";

/**
 * Slice 14.5: a person's own phone alerts, `POST /app/alerts/api/<op>` and `/m/alerts/api/<op>`. A
 * route and not Server Actions, as team chat (src/server/chat/http.ts): the page says who it was
 * drawn for, and on a shared phone nothing is done for whoever signed in since. A device's address
 * comes in here, goes to the database, and is never logged or sent back.
 */

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose the hours.");
const address = z.string().refine(pushAddressOk);

const INPUTS = {
  state: z.strictObject({ endpoint: address.nullish() }),
  save: z.strictObject({
    endpoint: address,
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    /** The server's public key it was made with. */
    key: z.string().max(100),
  }),
  /** One device by its address; every device of the person's in this company without one. */
  forget: z.strictObject({ endpoint: address.nullish() }),
  choose: z.strictObject({
    showNames: z.boolean(),
    /** Left out: as it was. */
    brief: z.boolean().optional(),
    hours: z
      .strictObject({
        from: time,
        to: time,
        days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
      })
      .optional(),
  }),
};
type Op = keyof typeof INPUTS;

const stateSchema = z
  .object({
    manager: z.boolean(),
    here: z.boolean(),
    devices: z.number(),
    show_names: z.boolean(),
    from: z.string(),
    to: z.string(),
    days: z.array(z.number()),
    brief: z.boolean(),
    has_brief: z.boolean(),
  })
  .transform(({ show_names, has_brief, ...rest }): AlertsState => ({
    ...rest,
    showNames: show_names,
    hasBrief: has_brief,
  }));

class Refused extends Error {}

/** A database error as words for the person, or an error that holds its code only. */
function refused(error: { code?: string }): Error {
  const code = error.code ?? "";
  if (code === "42501") return new Refused("Sign in again to set your phone alerts.");
  const plain = refusalText(code);
  return plain ? new Refused(plain) : new Error(`phone alerts (${code})`);
}

/** What the person chose, for a page as it is drawn. Null when it couldn't be read. */
export async function loadAlertsState(
  ctx: ChatContext,
  key: AlertKey,
): Promise<AlertsState | null> {
  try {
    return await readState(ctx, key, null);
  } catch (error) {
    console.error("phone_alerts.state_failed:", errorSummary(error));
    return null;
  }
}

async function readState(ctx: ChatContext, key: AlertKey, endpoint: string | null) {
  const { data, error } = await ctx.supabase.rpc("phone_alert_state", {
    p_organisation_id: ctx.organisationId,
    p_key_id: key.id,
    p_endpoint: endpoint ?? undefined,
  });
  if (error) throw refused(error);
  return stateSchema.parse(data);
}

async function run(op: Op, input: unknown, ctx: ChatContext, key: AlertKey, app: AlertApp) {
  const { supabase, organisationId } = ctx;
  if (op === "state") {
    const { endpoint } = INPUTS.state.parse(input);
    return readState(ctx, key, endpoint ?? null);
  }
  if (op === "save") {
    const device = INPUTS.save.parse(input);
    // The right shape and no key: nothing could ever be encrypted for it (ML.2).
    if (!pushKeysOk(device)) throw new Refused(refusalText("MLAL1")!);
    // Made with another key, before it was changed: nothing could be sent to it.
    if (device.key !== key.publicKey)
      throw new Refused("Open this page again, then turn alerts on.");
    const { data, error } = await supabase.rpc("phone_alert_save", {
      p_organisation_id: organisationId,
      p_app: app,
      p_endpoint: device.endpoint,
      p_p256dh: device.p256dh,
      p_auth: device.auth,
      p_key_id: key.id,
    });
    if (error) throw refused(error);
    return { mark: data };
  }
  if (op === "forget") {
    const { endpoint } = INPUTS.forget.parse(input);
    const { data, error } = await supabase.rpc("phone_alert_forget", {
      p_organisation_id: organisationId,
      p_endpoint: endpoint ?? undefined,
    });
    if (error) throw refused(error);
    return { devices: data };
  }
  const { showNames, brief, hours } = INPUTS.choose.parse(input);
  const { error } = await supabase.rpc("phone_alert_choose", {
    p_organisation_id: organisationId,
    p_show_names: showNames,
    p_from: hours?.from,
    p_to: hours?.to,
    p_days: hours?.days,
    p_brief: brief,
  });
  if (error) throw refused(error);
  return {};
}

const answer = (body: AlertsReply<unknown>, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
const refuse = (message: string, status: number) => answer({ ok: false, message }, status);

/** An address, two keys and a few words. */
const MAX_BODY_BYTES = 4_000;

export async function handleAlertsRequest(
  request: Request,
  op: string,
  app: AlertApp,
): Promise<Response> {
  const key = alertKey();
  if (!key || !Object.hasOwn(INPUTS, op)) return refuse("That isn't here.", 404);
  const json = request.headers.get("content-type")?.toLowerCase().startsWith("application/json");
  if (isCrossSiteRequest(request) || !json) return refuse("Open Metalira Ops and try again.", 403);
  let body: { as?: unknown; input?: unknown } | null;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return refuse("This browser can't show alerts.", 413);
    body = JSON.parse(text) as typeof body;
  } catch {
    return refuse("That didn't arrive whole. Try again.", 400);
  }
  const ctx = await chatContext();
  if (!ctx || body?.as !== `${ctx.organisationId}:${ctx.userId}`) {
    return refuse("Sign in again to set your phone alerts.", 401);
  }
  try {
    return answer({ ok: true, data: await run(op as Op, body.input, ctx, key, app) });
  } catch (error) {
    if (error instanceof Refused) return refuse(error.message, 400);
    // What was sent in isn't repeated: it can be an address.
    if (error instanceof z.ZodError) {
      return refuse(op === "choose" ? refusalText("MLAL2")! : refusalText("MLAL1")!, 400);
    }
    console.error(`phone_alerts.${op}_failed:`, errorSummary(error));
    return refuse("That didn't work. Try again in a minute.", 500);
  }
}
