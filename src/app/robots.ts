import type { MetadataRoute } from "next";

import { siteUrl } from "@/lib/site";

/** Crawlers may read the marketing pages; the apps and the internal design gallery stay out. */
export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // "$" ends the match, so /app does not also block /apple-icon.png (or /m every /m… path).
      disallow: [
        "/app$",
        "/app/",
        "/m$",
        "/m/",
        "/admin$",
        "/admin/",
        "/api/",
        "/auth/",
        "/letter/",
        "/apply/",
        "/design-system",
      ],
    },
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
