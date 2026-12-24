/** Slice 2.6a: what the two-step emails say, and what none of them ever holds. */
import { render } from "@react-email/render";
import { describe, expect, it } from "vitest";

import {
  TwoStepEmail,
  twoStepSubject,
  type TwoStepEmailKind,
} from "@/server/email/templates/two-step";

const KINDS: TwoStepEmailKind[] = [
  "on",
  "off",
  "device_added",
  "device_removed",
  "reset",
  "support_reset",
  "locked",
  "support_confirm",
  "support_waiting",
  "email_code",
  "rule_relaxed",
  "portal_removed",
];
const LINK = "https://ops.example.test/two-step/reset/abc.def";
const props = (kind: TwoStepEmailKind, toPerson = true) => ({
  kind,
  toPerson,
  personName: "Musa Bello",
  at: "24 Dec 2026, 10:15",
  link: LINK,
  appUrl: "https://ops.example.test",
});

describe("the two-step emails", () => {
  it("never hold a code, a key, or a link that signs in or skips the step", async () => {
    for (const kind of KINDS) {
      for (const toPerson of [true, false]) {
        const html = await render(<TwoStepEmail {...props(kind, toPerson)} />);
        const text = await render(<TwoStepEmail {...props(kind, toPerson)} />, { plainText: true });
        expect(text, kind).not.toMatch(/\b\d{6}\b/);
        expect(html, kind).not.toMatch(/otpauth|secret|\/auth\/|token_hash|magiclink/i);
        const links = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
        const reset = links.filter((l) => l.includes("/two-step/"));
        // Only the two emails about support's reset carry its link; it starts or stops a 3-day wait.
        expect(reset.length > 0, kind).toBe(
          kind === "support_confirm" || kind === "support_waiting",
        );
        expect(new Set(reset)).toEqual(new Set(reset.length ? [LINK] : []));
      }
    }
  });

  it("speaks to the person as you, and names them to an owner", async () => {
    expect(twoStepSubject(props("reset"))).toBe("Your two-step sign-in was reset");
    expect(twoStepSubject(props("reset", false))).toBe("Musa Bello's two-step sign-in was reset");
    expect(twoStepSubject({ ...props("locked", false), personName: null })).toBe(
      "A manager's sign-in was locked after 5 wrong codes",
    );
  });
});
