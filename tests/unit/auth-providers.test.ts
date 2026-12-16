/**
 * Slice GS.1 (independent re-review L-R3): private.session_trusted's last branch trusts the
 * account's password state, not how the session signed in. That holds only while the project's
 * sign-in methods are email (password and links), Google (its own branch) and TOTP. This pins
 * them: turning on SAML, phone, web3, anonymous or another provider fails here, and the trust
 * rule must be revisited first (supabase/migrations/20261216100000_google_sign_in.sql).
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const config = readFileSync(new URL("../../supabase/config.toml", import.meta.url), "utf8");

/** Every [section] whose own `enabled = true` line is set. */
function enabledSections(text: string): string[] {
  const out: string[] = [];
  let section = "";
  for (const line of text.split("\n")) {
    const header = /^\[([^\]]+)\]/.exec(line.trim());
    if (header?.[1]) section = header[1];
    else if (/^enabled\s*=\s*true\b/.test(line.trim())) out.push(section);
  }
  return out;
}

describe("the auth sign-in methods the trust rule assumes", () => {
  it("has email and Google only among sign-in providers", () => {
    const auth = enabledSections(config).filter(
      (s) => s.startsWith("auth.") && !s.startsWith("auth.hook."),
    );
    expect(auth).toEqual(["auth.email", "auth.external.google"]);
  });

  it("keeps anonymous sign-ins and manual linking off", () => {
    expect(config).toMatch(/^enable_anonymous_sign_ins = false$/m);
    expect(config).toMatch(/^enable_manual_linking = false$/m);
  });

  it("keeps SAML and phone sign-in off", () => {
    expect(enabledSections(config)).not.toContain("auth.sso");
    expect(enabledSections(config)).not.toContain("auth.sms");
    expect(config).not.toMatch(/^\[auth\.saml\]/m);
  });
});
