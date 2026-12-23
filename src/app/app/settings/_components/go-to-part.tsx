"use client";

import { useEffect } from "react";

/**
 * Slice 13.6: an address with a part in it (#team-chat) shows that part. The page streams in after
 * the browser has looked for it, so once the parts are here this looks again. Draws nothing.
 */
export function GoToPart() {
  useEffect(() => {
    const part = window.location.hash.slice(1);
    if (part) document.getElementById(part)?.scrollIntoView();
  }, []);
  return null;
}
