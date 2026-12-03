/**
 * Slice 6.10 follow-up (security review L3): the cancelled receipt's marked copy is a GET that
 * writes an audit row, so a request from another site is refused before any work; a same-origin
 * click and a typed or bookmarked link are served.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const mutate = vi.hoisted(() =>
  vi.fn(async () => ({
    ok: true as const,
    bytes: new Uint8Array([37, 80, 68, 70]),
    fileName: "RCT-0003-cancelled.pdf",
  })),
);

vi.mock("@/server/identity/mutate", () => ({
  mutate,
  MutationError: class MutationError extends Error {
    code = "failed";
  },
}));
vi.mock("@/server/business/collections/receipts", () => ({ cancelledReceiptPdfSpec: {} }));

import { GET } from "@/app/app/collections/receipts/[receiptId]/pdf/route";
import { isCrossSiteRequest } from "@/lib/cross-site";

const URL_ = "https://app.metalira.example/app/collections/receipts/r-1/pdf";
const params = { params: Promise.resolve({ receiptId: "r-1" }) };
const get = (headers: Record<string, string> = {}) => GET(new Request(URL_, { headers }), params);

afterEach(() => {
  mutate.mockClear();
});

describe("isCrossSiteRequest", () => {
  const check = (headers: Record<string, string>) =>
    isCrossSiteRequest(new Request(URL_, { headers }));

  it("allows same-origin requests and navigations with no headers", () => {
    expect(check({})).toBe(false);
    expect(check({ "sec-fetch-site": "none" })).toBe(false);
    expect(check({ "sec-fetch-site": "same-origin" })).toBe(false);
    expect(
      check({
        "sec-fetch-site": "same-origin",
        referer: "https://app.metalira.example/app/collections/payments/p-1",
      }),
    ).toBe(false);
    expect(check({ origin: "https://app.metalira.example" })).toBe(false);
  });

  it("refuses cross-site and same-site fetches", () => {
    expect(check({ "sec-fetch-site": "cross-site" })).toBe(true);
    expect(check({ "sec-fetch-site": "Cross-Site" })).toBe(true);
    expect(check({ "sec-fetch-site": "same-site" })).toBe(true);
  });

  it("refuses an Origin or Referer that isn't the app's host", () => {
    expect(check({ origin: "https://evil.example" })).toBe(true);
    expect(check({ origin: "null" })).toBe(true);
    expect(check({ referer: "https://evil.example/page" })).toBe(true);
    // A look-alike host, or the app's host on another port, is another origin's host.
    expect(check({ referer: "https://app.metalira.example.evil.example/" })).toBe(true);
    expect(check({ origin: "https://app.metalira.example:8443" })).toBe(true);
    // A matching Referer doesn't rescue a foreign Origin.
    expect(
      check({ origin: "https://evil.example", referer: "https://app.metalira.example/app" }),
    ).toBe(true);
    expect(check({ referer: "not a url" })).toBe(true);
  });
});

describe("GET /app/collections/receipts/[receiptId]/pdf", () => {
  it("refuses a cross-site request before any work", async () => {
    const response = await get({
      "sec-fetch-site": "cross-site",
      referer: "https://evil.example/",
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).toBe(
      "Open the receipt from its payment in Metalira to download it.",
    );
    expect(mutate).not.toHaveBeenCalled();
  });

  it("refuses a foreign Origin with no Sec-Fetch-Site", async () => {
    const response = await get({ origin: "https://evil.example" });
    expect(response.status).toBe(403);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("serves a same-origin click and a link opened with no headers", async () => {
    const cases: Record<string, string>[] = [
      {
        "sec-fetch-site": "same-origin",
        referer: "https://app.metalira.example/app/collections/payments/p-1",
      },
      {},
    ];
    for (const headers of cases) {
      const response = await get(headers);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/pdf");
    }
    expect(mutate).toHaveBeenCalledTimes(2);
  });
});
