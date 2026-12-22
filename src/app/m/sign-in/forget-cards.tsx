"use client";

import { useEffect } from "react";

import { forgetOtherIdCards } from "@/lib/offline/id-card";

/**
 * Somebody is asked to sign in, so nobody is signed in on this phone any more (a session that was
 * ended, or an old one): no ID card stays on it. Opening the card after signing in saves it again.
 */
export function ForgetCards() {
  useEffect(() => {
    // Storage blocked: then no card was saved either.
    forgetOtherIdCards(null).catch(() => {});
  }, []);
  return null;
}
