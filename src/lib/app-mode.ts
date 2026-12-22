import type { Role } from "@/lib/roles";

/**
 * Simple or Full (slice 11.8, docs/PHASE_11.md "11.8"): a company setting
 * (organisations.app_mode) that decides how much of the app the menu, Home, Settings and Lira's
 * links offer. Simple is the default for new companies; companies that existed when it shipped
 * stay Full. It only hides: every screen still opens by its link for anyone allowed, every rule,
 * check, refusal and permission stays, and nothing is deleted or locked when it changes.
 */
export const APP_MODES = ["simple", "full"] as const;
export type AppMode = (typeof APP_MODES)[number];

export const APP_MODE_LABELS: Record<AppMode, string> = {
  simple: "Keep it simple",
  full: "Show everything",
};

export const APP_MODE_HINTS: Record<AppMode, string> = {
  simple: "A shorter menu: Costs and Stores are left out and Ready to bill sits inside Invoices.",
  full: "The whole menu: Costs and Stores beside Money overview, and Ready to bill as its own page.",
};

export function isAppMode(value: unknown): value is AppMode {
  return typeof value === "string" && (APP_MODES as readonly string[]).includes(value);
}

/**
 * The company's mode from a stored value. Anything that isn't "simple" reads as Full: when the
 * row can't be read the app hides nothing.
 */
export function appModeOf(value: unknown): AppMode {
  return value === "simple" ? "simple" : "full";
}

/** Who switches it: an owner or a super admin (Settings shown), like Project tools. */
export const APP_MODE_SETTERS = ["owner", "super_admin"] as const satisfies readonly Role[];

/**
 * The screens Simple mode leaves out of the menu and out of what Lira points to: Costs, Stores and
 * Overhead. Money overview itself shows in Simple since slice 13.4 (owner, 21 Dec 2026: "Simple
 * mode shows the short profit sum"), so its page and its rows' P&Ls aren't on this list. Pages
 * under each prefix still open for the people who are allowed (nothing here is a permission).
 */
export const SIMPLE_HIDDEN_PAGES = [
  "/app/revenue/overhead",
  "/app/costs",
  "/app/stores",
  "/app/settings/overhead",
] as const;

/** Whether Simple mode leaves this screen out of its menu, Settings and Lira's links. */
export function hiddenInSimple(href: string): boolean {
  const path = href.split(/[?#]/, 1)[0] ?? href;
  return SIMPLE_HIDDEN_PAGES.some((page) => path === page || path.startsWith(`${page}/`));
}

/** Whether `href` shows in a company on `mode` (Full shows everything). */
export function shownIn(mode: AppMode, href: string): boolean {
  return mode === "full" || !hiddenInSimple(href);
}
