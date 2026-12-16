/**
 * Slice GS.2 (docs/GOOGLE_SIGN_IN.md "GS.2 own Google step"): the Google OAuth client ID and
 * secret are server-only, read in exactly one module under src/server/, never behind
 * NEXT_PUBLIC_; and the app no longer sends people through Supabase's hosted Google page.
 */
import { describe, expect, it } from "vitest";

import { isServerFile, sourceFiles } from "./helpers/source-files";

const OAUTH_MODULE = "src/server/identity/google-oauth.ts";
const files = sourceFiles();

describe("Google OAuth client boundary", () => {
  it("names GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET only in the OAuth module", () => {
    const readers = files
      .filter(({ text }) => /GOOGLE_OAUTH_CLIENT_(?:ID|SECRET)/.test(text))
      .map(({ file }) => file);
    expect(readers).toEqual([OAUTH_MODULE]);
    expect(isServerFile(OAUTH_MODULE)).toBe(true);
    const source = files.find(({ file }) => file === OAUTH_MODULE);
    expect(source?.text).toMatch(/^import "server-only";/m);
  });

  it("never exposes a Google OAuth value through a NEXT_PUBLIC_ variable", () => {
    const offenders = files
      .filter(({ text }) => /NEXT_PUBLIC_[A-Z_]*GOOGLE/.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("never starts Supabase's hosted OAuth flow from the app", () => {
    const offenders = files
      .filter(({ file }) => file.startsWith("src/"))
      .filter(({ text }) => /signInWithOAuth\s*\(/.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
