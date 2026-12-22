"use client";

import { useEffect } from "react";

/**
 * A run opened without a step shows the one whose turn it is (slice 13.2). The step is then put in
 * the address, so saving something here doesn't move the person to another step under their hands.
 */
export function PinStep({ href }: { href: string }) {
  useEffect(() => {
    window.history.replaceState(null, "", `${href}${window.location.hash}`);
  }, [href]);
  return null;
}
