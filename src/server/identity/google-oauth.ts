import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

import { isGoogleIntent, type GoogleIntent } from "@/lib/auth/google";
import { safeNextPath } from "@/lib/auth/routes";
import { constantTimeEqual } from "@/lib/crypto/constant-time";
import { derivePiiSubkey } from "@/server/crypto/pii";

import { configuredAppOrigin } from "./origin";

/**
 * Slice GS.2: our own Google step (docs/GOOGLE_SIGN_IN.md "GS.2 own Google step"). The browser goes
 * from /auth/google straight to Google's own sign-in page and back to /auth/google/callback on our
 * domain, so Google's screen names ops.metaliratech.com, not the Supabase project. The callback
 * swaps Google's code for an ID token here, on the server, and hands that token to Supabase Auth
 * (`signInWithIdToken`), which checks it (Google's signature, our client ID as the audience, the
 * nonce) and opens the session. The database's private.google_session_trusted stays the boundary.
 *
 * The client ID and secret are server-only (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET,
 * never NEXT_PUBLIC_), read only in this file. They are the same values the Supabase Google
 * provider holds. Nothing here logs a code, a token, a nonce, a state or an address.
 */

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** The callback on our own domain (the redirect URI registered with Google). */
export const GOOGLE_CALLBACK_PATH = "/auth/google/callback";

/** The cookie holding one flow's state, nonce and PKCE verifier, sealed. */
export const GOOGLE_FLOW_COOKIE = "ml_google_flow";
/** Sent only to the start route and the callback. */
export const GOOGLE_FLOW_COOKIE_PATH = "/auth/google";
/** A flow must come back within 10 minutes. */
export const GOOGLE_FLOW_SECONDS = 10 * 60;
/** How long the token exchange with Google may take. */
export const GOOGLE_TOKEN_TIMEOUT_MS = 10_000;

const SEAL_PURPOSE = "google-oauth-flow";
const SEAL_AAD = Buffer.from("metalira-ops/google-oauth-flow/v1");
const RANDOM = /^[A-Za-z0-9_-]{43}$/;

export interface GoogleOAuthClient {
  clientId: string;
  clientSecret: string;
}

/**
 * The OAuth client, or null while either value is missing (Google sign-in then stays hidden: a
 * deployment before the owner has added them pauses Google instead of breaking).
 */
export function googleOAuthClient(env: NodeJS.ProcessEnv = process.env): GoogleOAuthClient | null {
  const clientId = (env.GOOGLE_OAUTH_CLIENT_ID ?? "").trim();
  const clientSecret = (env.GOOGLE_OAUTH_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret || /\s/.test(clientId) || clientId.length > 256) return null;
  if (/\s/.test(clientSecret) || clientSecret.length > 256) return null;
  return { clientId, clientSecret };
}

/**
 * The redirect URI given to Google, the same at the start and in the token exchange. It is the
 * configured app origin (NEXT_PUBLIC_APP_URL). Only off Vercel (local runs and CI) may it fall
 * back to the request's own origin; on Vercel without a configured origin there is none, and
 * Google sign-in refuses, so a forged Host header can never choose where Google sends the code.
 */
export function googleRedirectUri(
  requestOrigin: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const origin = configuredAppOrigin() ?? (env.VERCEL ? null : requestOrigin);
  return origin ? `${origin}${GOOGLE_CALLBACK_PATH}` : null;
}

/** One sign-in attempt, kept in the sealed cookie between the start and the callback. */
export interface GoogleFlow {
  /** Echoed back by Google; compared in constant time. */
  state: string;
  /** The raw nonce. Google gets its SHA-256 (hex); Supabase gets this and compares the two. */
  nonce: string;
  /** The PKCE code verifier; Google gets its S256 challenge. */
  verifier: string;
  /** Where to land afterwards, through safeNextPath. */
  next: string;
  intent: GoogleIntent;
  /** Unix seconds after which the flow is refused. */
  exp: number;
}

function random(): string {
  return randomBytes(32).toString("base64url");
}

export function newGoogleFlow(
  next: string,
  intent: GoogleIntent,
  now: Date = new Date(),
): GoogleFlow {
  return {
    state: random(),
    nonce: random(),
    verifier: random(),
    next: safeNextPath(next),
    intent,
    exp: Math.floor(now.getTime() / 1000) + GOOGLE_FLOW_SECONDS,
  };
}

/** RFC 7636 S256: base64url(SHA-256(verifier)). */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/**
 * What Google puts in the ID token's `nonce`: the SHA-256 of the raw nonce in lower-case hex.
 * Supabase Auth (GoTrue's id_token grant) hashes the raw nonce it is given the same way and
 * refuses the token unless the two are equal ("Nonces mismatch").
 */
export function hashedNonce(rawNonce: string): string {
  return createHash("sha256").update(rawNonce, "utf8").digest("hex");
}

function sealKey(): Buffer {
  return derivePiiSubkey(SEAL_PURPOSE);
}

/** The flow, encrypted and authenticated (AES-256-GCM) with a server-only key, for the cookie. */
export function sealGoogleFlow(flow: GoogleFlow): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(), iv);
  cipher.setAAD(SEAL_AAD);
  const body = Buffer.concat([
    cipher.update(
      JSON.stringify({
        v: 1,
        s: flow.state,
        n: flow.nonce,
        c: flow.verifier,
        x: flow.next,
        i: flow.intent,
        e: flow.exp,
      }),
      "utf8",
    ),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/**
 * The flow in `value`, or null when it is missing, altered, sealed with another key, malformed or
 * older than GOOGLE_FLOW_SECONDS.
 */
export function openGoogleFlow(
  value: string | null | undefined,
  now: Date = new Date(),
): GoogleFlow | null {
  if (!value || value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const raw = Buffer.from(value, "base64url");
    if (raw.length < 12 + 16 + 2) return null;
    const decipher = createDecipheriv("aes-256-gcm", sealKey(), raw.subarray(0, 12));
    decipher.setAAD(SEAL_AAD);
    decipher.setAuthTag(raw.subarray(12, 28));
    const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString(
      "utf8",
    );
    const data = JSON.parse(text) as Record<string, unknown>;
    if (
      data.v !== 1 ||
      typeof data.s !== "string" ||
      typeof data.n !== "string" ||
      typeof data.c !== "string" ||
      typeof data.x !== "string" ||
      typeof data.e !== "number" ||
      !RANDOM.test(data.s) ||
      !RANDOM.test(data.n) ||
      !RANDOM.test(data.c) ||
      !isGoogleIntent(data.i)
    ) {
      return null;
    }
    const nowSeconds = Math.floor(now.getTime() / 1000);
    // Expired, or from further ahead than a flow ever lives (never made here).
    if (data.e < nowSeconds || data.e > nowSeconds + GOOGLE_FLOW_SECONDS + 60) return null;
    return {
      state: data.s,
      nonce: data.n,
      verifier: data.c,
      next: safeNextPath(data.x),
      intent: data.i,
      exp: data.e,
    };
  } catch {
    return null;
  }
}

/** Whether Google's `state` is the flow's own, compared in constant time. */
export function googleStateMatches(flow: GoogleFlow, state: string | null): boolean {
  return typeof state === "string" && state.length > 0 && constantTimeEqual(flow.state, state);
}

/** The cookie's attributes: httpOnly, SameSite=Lax (Google's return is a top-level GET), path-scoped. */
export function googleFlowCookieOptions(redirectUri: string, maxAge: number = GOOGLE_FLOW_SECONDS) {
  return {
    httpOnly: true,
    // Always Secure on https; http only on a local run (localhost), where browsers accept it too.
    secure: redirectUri.startsWith("https:"),
    sameSite: "lax" as const,
    path: GOOGLE_FLOW_COOKIE_PATH,
    maxAge,
  };
}

/** Google's authorisation URL for `flow`: code flow, PKCE S256, the hashed nonce, the account chooser. */
export function googleAuthorizeUrl(
  flow: GoogleFlow,
  clientId: string,
  redirectUri: string,
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: flow.state,
    nonce: hashedNonce(flow.nonce),
    code_challenge: pkceChallenge(flow.verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
}

export interface GoogleTokens {
  idToken: string;
  accessToken: string | null;
}

/**
 * Swaps Google's code for its tokens, server to server, with the client secret and the PKCE
 * verifier. Null on any failure (logged by HTTP status or error kind only, never the body).
 */
export async function exchangeGoogleCode(input: {
  code: string;
  verifier: string;
  redirectUri: string;
  client: GoogleOAuthClient;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<GoogleTokens | null> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    client_id: input.client.clientId,
    client_secret: input.client.clientSecret,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier,
  });
  try {
    const response = await (input.fetchImpl ?? fetch)(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(input.timeoutMs ?? GOOGLE_TOKEN_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error("identity.google_token_exchange_failed:", `status ${response.status}`);
      return null;
    }
    const data = (await response.json()) as Record<string, unknown>;
    const idToken = data.id_token;
    if (typeof idToken !== "string" || idToken.length === 0 || idToken.length > 8192) {
      console.error("identity.google_token_exchange_failed:", "no id_token");
      return null;
    }
    const accessToken =
      typeof data.access_token === "string" && data.access_token.length <= 4096
        ? data.access_token
        : null;
    return { idToken, accessToken };
  } catch (error) {
    // The error's name only: a JSON parse message could quote part of the body.
    console.error(
      "identity.google_token_exchange_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return null;
  }
}
