"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { movedCompanyPart } from "@/lib/company-settings";

/**
 * Slice 13.6: an old link to a part of the Company page that has its own page now, such as
 * /app/settings/company#modules, goes on to it. Draws nothing.
 */
export function MovedParts() {
  const router = useRouter();
  useEffect(() => {
    const follow = () => {
      const to = movedCompanyPart(window.location.hash);
      if (to) router.replace(to);
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [router]);
  return null;
}
