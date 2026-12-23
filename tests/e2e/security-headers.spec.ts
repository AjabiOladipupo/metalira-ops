import { expect, test } from "@playwright/test";

/**
 * Slice 9.0 (security review M1): every route answers with the security headers, the signed-out
 * token pages included, and the CSP is report-only (nothing is blocked yet). The service worker
 * keeps its own enforced CSP.
 */

const PAGES = [
  "/",
  "/sign-in",
  "/bank-change/cancel/not-a-token",
  "/phase-review/accept/not-a-token",
  "/m/sign-in",
];

for (const path of PAGES) {
  test(`${path} sends the security headers`, async ({ request }) => {
    const response = await request.get(path);
    const headers = response.headers();
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains");
    expect(headers["permissions-policy"]).toBe(
      "camera=(self), geolocation=(self), microphone=(self)",
    );
    expect(headers["content-security-policy-report-only"]).toContain("frame-ancestors 'none'");
    expect(headers["content-security-policy"]).toBeUndefined();
    expect(headers["x-powered-by"]).toBeUndefined();
  });
}

test("the admin portal and the public ID card page have no microphone", async ({ request }) => {
  for (const path of ["/admin/sign-in", "/id/not-a-code"]) {
    const headers = (await request.get(path)).headers();
    expect(headers["permissions-policy"], path).toBe(
      "camera=(self), geolocation=(self), microphone=()",
    );
  }
});

test("the service worker keeps its own CSP", async ({ request }) => {
  const response = await request.get("/sw.js");
  const headers = response.headers();
  expect(headers["content-security-policy"]).toBe(
    "default-src 'self'; script-src 'self'; worker-src 'self'",
  );
  expect(headers["cache-control"]).toBe("no-cache, no-store, must-revalidate");
});
