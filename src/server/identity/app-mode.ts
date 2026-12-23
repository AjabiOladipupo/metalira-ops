import "server-only";

import { z } from "zod";

import { APP_MODES, APP_MODE_SETTERS, type AppMode } from "@/lib/app-mode";
import { refusalText } from "@/lib/refusals";

import { MutationError, type MutationSpec } from "./mutate";

/**
 * Slice 11.8: Simple or Full (docs/PHASE_11.md "11.8"; migration 20261222110000_simple_mode.sql).
 * An owner or a super admin changes it in Settings, App and features, next to Project tools (audited as
 * company.app_mode_changed). It hides screens from the menu, Home, Settings and Lira's links and
 * never changes a rule, a check or a permission; nothing is deleted. Never through Lira (MLSM0).
 */

export const setAppModeSchema = z.object({
  mode: z.enum(APP_MODES, "Choose Keep it simple or Show everything."),
});

export const setAppModeSpec: MutationSpec<
  typeof setAppModeSchema,
  { mode: AppMode; changed: boolean }
> = {
  area: "settings",
  schema: setAppModeSchema,
  roles: APP_MODE_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_app_mode", {
      p_organisation_id: organisationId,
      p_mode: data.mode,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError("forbidden", "Only an owner or a super admin changes this.");
      }
      if (error.code === "MLAR1" || error.code === "MLSM0") {
        throw new MutationError("forbidden", refusalText(error.code) ?? error.message);
      }
      if (error.code === "22023") throw new MutationError("invalid", error.message);
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("invalid", plain);
      throw new Error(`Could not save Simple or Full (${error.code})`);
    }
    const row = (saved ?? {}) as { changed?: boolean };
    return { mode: data.mode, changed: row.changed === true };
  },
};
