import type { Metadata } from "next";

/**
 * Slice AP.1: the Metalira admin portal (Metalira staff only; docs/ADMIN_PORTAL.md). Never
 * indexed, never in the sitemap, disallowed in robots.txt.
 */
export const metadata: Metadata = {
  title: { default: "Admin", template: "%s · Metalira admin" },
  robots: { index: false, follow: false, nocache: true },
};

export default function AdminRootLayout({ children }: LayoutProps<"/admin">) {
  return children;
}
