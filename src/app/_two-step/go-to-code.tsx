"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

import { twoStepHref } from "@/lib/auth/two-step";

/**
 * From the layout, which doesn't know the page's address: to the code page, and back to this address after
 * it. The page's own gate says the same on the server; whichever is first.
 */
export function GoToCode() {
  const path = usePathname();
  const router = useRouter();
  useEffect(() => {
    router.replace(twoStepHref(path));
  }, [path, router]);
  return null;
}
