/** Who a help page is for (slice 11.4): the manager app at /app, or the worker app at /m. */
export type HelpAudience = "manager" | "worker";

/** One help page, as written in content/help/<slug>.md (front matter, then Markdown). */
export type HelpPage = {
  slug: string;
  title: string;
  /** One sentence under the title in the list. */
  summary: string;
  audience: HelpAudience | string;
  /** The heading it is listed under on the help index. */
  group: string;
  /** Its place within the group. */
  order: number;
  /** The roles it is mainly for (filters only: every signed-in member can read every page). */
  roles: readonly string[];
  /** `all`, or some of `security`, `cleaning`, `facility_management`. */
  industries: readonly string[];
  /** The screens it explains, as route patterns (`/app/payroll/[id]`). */
  screens: readonly string[];
  /** When the text was last checked against the app, YYYY-MM-DD. */
  updated: string;
  /** The page's Markdown, drawn by the safe reader (no HTML, links only to the app's own paths). */
  body: string;
};

/** A screen and the manager help page that explains it, for the "Help" link in page headers. */
export type HelpScreen = { screen: string; slug: string; title: string };
