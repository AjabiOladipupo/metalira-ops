import { isOwner, type Access } from "@/lib/access";
import { canAccessHref } from "@/lib/nav";
import type { Modules } from "@/lib/modules";

/** Where Lira is turned on. The offer links here and does nothing else. */
export const LIRA_SETTINGS_HREF = "/app/settings/lira";

/**
 * Whether Home offers Lira (slice 13.6): to an owner, the only one who may turn it on, while it is
 * off, Metalira support hasn't locked it and a model is there to answer.
 */
export function liraOfferShows(input: {
  access: Access;
  modules: Modules;
  liraEnabled: boolean;
  locked: boolean;
  connected: boolean;
}): boolean {
  return (
    isOwner(input.access) &&
    !input.liraEnabled &&
    !input.locked &&
    input.connected &&
    canAccessHref(input.access, LIRA_SETTINGS_HREF, input.modules)
  );
}
