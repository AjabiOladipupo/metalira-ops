import type { Metadata } from "next";

import { EffectsScript } from "@/components/effects/effects-script";
import { ThemeScript } from "@/components/theme/theme-script";
import { siteUrl } from "@/lib/site";
import { cn } from "@/lib/utils";
import { fontVariables } from "./fonts";
import "./globals.css";
import "./effects.css";

export const metadata: Metadata = {
  // Absolute URLs for the social card (app/opengraph-image.tsx) and canonical links.
  metadataBase: new URL(siteUrl()),
  title: { default: "Metalira Ops", template: "%s · Metalira Ops" },
  description:
    "Workforce and business operations for Nigerian organisations: people, attendance, leave, payroll, clients and invoices.",
  openGraph: { siteName: "Metalira Ops", type: "website", locale: "en_NG" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning className={cn("h-full antialiased", fontVariables)}>
      <head>
        <ThemeScript />
        <EffectsScript />
      </head>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
