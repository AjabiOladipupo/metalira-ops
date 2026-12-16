"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Phones only (below 640px): a Start setup button fixed to the bottom, inside the safe area
 * (slice LP.1). Hidden while the hero's call to action or the footer is on screen, so it never
 * covers them. The elements it watches carry `data-sticky-start-hide`.
 */
export function StickyStart() {
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    const targets = document.querySelectorAll("[data-sticky-start-hide]");
    if (!targets.length || !("IntersectionObserver" in window)) return;
    const showing = new Set<Element>();
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) showing.add(entry.target);
        else showing.delete(entry.target);
      }
      setHidden(showing.size > 0);
    });
    targets.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div
      data-hidden={hidden ? "" : undefined}
      data-testid="sticky-start"
      className="sticky-start fixed inset-x-0 bottom-0 z-30 px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:hidden"
    >
      <Link
        href="/sign-up"
        tabIndex={hidden ? -1 : undefined}
        aria-hidden={hidden ? true : undefined}
        className={cn(
          buttonVariants({ variant: "default" }),
          "shadow-float h-12 w-full text-[15px] font-semibold no-underline",
        )}
      >
        Start setup
      </Link>
    </div>
  );
}
