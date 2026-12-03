/**
 * Whether a GET that has an effect (an audit row, a rendered copy) came from another site
 * (slice 6.10 follow-up, security review L3 on the cancelled-receipt download).
 *
 * Refused: `Sec-Fetch-Site: cross-site` or `same-site` (another host under the same site), and
 * an `Origin` or `Referer` whose host isn't the app's own (the request's host). Allowed: a
 * same-origin request, and a navigation with none of these headers (typed or bookmarked, an older
 * browser, or a page with no referrer).
 *
 * This header check is the only defence: the Supabase session cookies are SameSite=Lax, which
 * browsers still send on a cross-site top-level GET (a link or a redirect), so such a request
 * arrives signed in. The gap left: a browser that sends no Fetch Metadata, following a
 * `rel="noreferrer"` link from another site, arrives with no headers to tell it apart and is
 * served. The worst it can do is add a forged "opened" audit row (the PDF goes to the signed-in
 * person's own browser). Closing it fully needs a POST download (docs/PHASE_6.md, "Still open
 * for later phases").
 */
export function isCrossSiteRequest(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (site === "cross-site" || site === "same-site") return true;

  let appHost: string;
  try {
    appHost = new URL(request.url).host;
  } catch {
    return true;
  }
  for (const name of ["origin", "referer"] as const) {
    const value = request.headers.get(name);
    if (value === null) continue;
    try {
      if (new URL(value).host !== appHost) return true;
    } catch {
      // "null" (a sandboxed frame or a privacy redirect) or anything unreadable.
      return true;
    }
  }
  return false;
}
