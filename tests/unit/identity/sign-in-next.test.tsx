// The manager sign-in form never offers its button before the address to return to (?next=) is in
// the form. The address streams in after the rest of the page; before this, a quick click sent the
// form without it and the person landed on Home.
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const params = vi.hoisted(() => ({ value: null as URLSearchParams | null }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    // Not here yet: suspends, as it does while the page is still arriving.
    if (!params.value) throw new Promise(() => {});
    return params.value;
  },
}));
vi.mock("@/server/identity/actions", () => ({
  signInWithPassword: vi.fn(),
  sendMagicLink: vi.fn(),
}));

import { SignInForm } from "@/app/(auth)/sign-in/sign-in-form";

const submits = (html: string) =>
  [...html.matchAll(/<button[^>]*type="submit"[^>]*>/g)].map((m) => m[0]);

describe("sign-in keeps the address to return to", () => {
  beforeEach(() => {
    params.value = null;
  });

  it("the fields are there but the button is off until the address has arrived", () => {
    const html = renderToString(<SignInForm />);
    expect(html).toContain('name="email"');
    expect(submits(html).length).toBeGreaterThan(0);
    for (const b of submits(html)) expect(b).toMatch(/ disabled=""/);
    expect(html).not.toContain('name="next"');
  });

  it("then the button is on, with the address in the form", () => {
    params.value = new URLSearchParams("next=/app/collections");
    const html = renderToString(<SignInForm />);
    expect(html).toContain('<input type="hidden" name="next" value="/app/collections"/>');
    for (const b of submits(html)) expect(b).not.toMatch(/ disabled=""/);
  });

  it("and with no address the button is on and nothing is added", () => {
    params.value = new URLSearchParams();
    const html = renderToString(<SignInForm />);
    expect(html).not.toContain('name="next"');
    expect(submits(html).length).toBeGreaterThan(0);
    for (const b of submits(html)) expect(b).not.toMatch(/ disabled=""/);
  });
});
