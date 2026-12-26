import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

import { PERMISSIONS_NO_MICROPHONE, securityHeaders } from "./src/lib/security-headers";

// The offline queue's test sender and hooks (slice 3.4) are for the Playwright build only. A
// Vercel build with the flag set would ship them, so it fails instead (security review M1).
if (process.env.VERCEL && process.env.NEXT_PUBLIC_OFFLINE_TEST_SENDER) {
  throw new Error("NEXT_PUBLIC_OFFLINE_TEST_SENDER must never be set on Vercel.");
}

const SERVICE_WORKER_HEADERS = [
  { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
  {
    key: "Content-Security-Policy",
    value: "default-src 'self'; script-src 'self'; worker-src 'self'",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
];

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // The build checks the types of the app only. The test files are checked by `pnpm typecheck` in CI:
  // checking them here too took the build past Node's 4 GB (23 Dec 2026).
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // Slice 9.0 (security review M1): no X-Powered-By header.
  poweredByHeader: false,
  // Never print Server Function arguments in dev logs: Lira questions, PINs and bank details.
  logging: { serverFunctions: false },
  partialPrefetching: true,
  // Payslip PDFs (slice 5.5) embed Inter from src/server/payroll/fonts, read from disk wherever
  // publishPayslips runs. Its only callers are server actions on the payroll pages ("Finish
  // publishing" and 5.4's release), which run inside those routes, so only they trace the fonts
  // (about 1 MB). Tracing them for every route bloated every deployment's function storage.
  // Invoice PDFs (slice 6.3) use the same fonts (src/server/pdf/fonts.ts); they are made by
  // server actions on /app/invoices/[id] (posting, "Post and send", "Send", "Make the PDF"), so
  // those routes trace them too. Receipt PDFs (slice 6.6) are made after a statement import or a
  // payment decision on /app/collections and its sub-pages, from "Send again" and "Download PDF"
  // there and on /app/invoices/[id], and by the daily job (/api/cron/billing) that retries them;
  // that job's reminders (slice 6.8) also make an invoice's PDF when it isn't made, to attach
  // it. A new caller outside these routes must add its route here.
  outputFileTracingIncludes: {
    "/app/payroll": ["src/server/payroll/fonts/*.ttf"],
    "/app/payroll/**": ["src/server/payroll/fonts/*.ttf"],
    "/app/invoices": ["src/server/payroll/fonts/*.ttf"],
    "/app/invoices/**": ["src/server/payroll/fonts/*.ttf"],
    "/app/collections": ["src/server/payroll/fonts/*.ttf"],
    "/app/collections/**": ["src/server/payroll/fonts/*.ttf"],
    "/api/cron/billing": ["src/server/payroll/fonts/*.ttf"],
    // Slice L2.12: the client service report PDF.
    "/app/reports/**": ["src/server/payroll/fonts/*.ttf"],
    // Slice ID.2: printed ID cards.
    "/app/people/id-cards/**": ["src/server/payroll/fonts/*.ttf"],
    // Slice 2.2a: letters, made when first opened, and the signed copies.
    "/app/people/letters/**": ["src/server/payroll/fonts/*.ttf"],
    "/app/my-letters/**": ["src/server/payroll/fonts/*.ttf"],
    "/m/letters/**": ["src/server/payroll/fonts/*.ttf"],
    // Slice 2.2b: a job offer's PDF, made when its emailed link is first opened.
    "/letter/**": ["src/server/payroll/fonts/*.ttf"],
    "/api/cron/query-reminders": ["src/server/payroll/fonts/*.ttf"],
    // Slice 9.4: Metalira's own subscription invoices.
    "/app/settings/subscription/**": ["src/server/payroll/fonts/*.ttf"],
    // Slice PDF.1: sample PDFs on Settings > Documents and PDFs.
    "/app/settings/documents/**": ["src/server/payroll/fonts/*.ttf"],
  },
  async headers() {
    return [
      {
        // Slice 9.0 (security review M1): every route, the signed-out token pages included
        // (src/lib/security-headers.ts). The CSP is report-only until a preview run is checked.
        source: "/:path*",
        headers: securityHeaders({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          isDev: process.env.NODE_ENV === "development",
        }),
      },
      {
        // Slice ID.1: the public check of an ID card. The code is in the path, so it never goes
        // to another site or a search engine, and no browser or cache keeps an old answer.
        source: "/id/:path*",
        headers: [
          { key: "Permissions-Policy", value: PERMISSIONS_NO_MICROPHONE },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
      {
        // Slice 2.2b: a job offer's emailed link. The secret is in the path, as above.
        source: "/letter/:path*",
        headers: [
          { key: "Permissions-Policy", value: PERMISSIONS_NO_MICROPHONE },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
      {
        // Slice 5.4b: the public application page. Not for search engines, and nothing kept.
        source: "/apply/:path*",
        headers: [
          { key: "Permissions-Policy", value: PERMISSIONS_NO_MICROPHONE },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
      {
        // Slice 14.4a: no voice notes in the admin portal, so no microphone.
        source: "/admin/:path*",
        headers: [{ key: "Permissions-Policy", value: PERMISSIONS_NO_MICROPHONE }],
      },
      {
        // The worker app's service worker (slice 3.4, built by scripts/build-sw.mjs). Never
        // cached by the browser or the CDN, so a new version is found on the next visit; its own
        // CSP limits it to this origin. Registered with scope /m (src/app/m/_components/offline).
        source: "/sw.js",
        headers: SERVICE_WORKER_HEADERS,
      },
      {
        // The manager app's, for phone alerts only (slice 14.5), with scope /app/.
        source: "/alerts-sw.js",
        headers: SERVICE_WORKER_HEADERS,
      },
    ];
  },
  experimental: {
    serverActions: {
      // Company logos may be up to 1 MB (slice 1.1); multipart adds a little on top. The logo
      // action checks the size itself before reading the file.
      bodySizeLimit: "2mb",
    },
  },
  turbopack: {
    // Sentry injects debug IDs itself after compile and rewrites the source maps to match.
    // Turbopack's native debug IDs would be a second, earlier snippet that Sentry's step
    // shifts by one line without fixing the maps, so production stack traces stay minified.
    debugIds: false,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// Source maps are uploaded only when SENTRY_AUTH_TOKEN is set (Vercel builds).
// Without it the build skips Sentry's upload and release steps and still passes.
const uploadSourceMaps = Boolean(process.env.SENTRY_AUTH_TOKEN);

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  widenClientFileUpload: true,
  sourcemaps: { disable: !uploadSourceMaps, deleteSourcemapsAfterUpload: true },
  release: { create: uploadSourceMaps, finalize: uploadSourceMaps },
  bundleSizeOptimizations: {
    excludeDebugStatements: true,
    excludeReplayIframe: true,
    excludeReplayShadowDom: true,
    excludeReplayWorker: true,
  },
});
