"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { registerParallax } from "@/components/effects/effects";

export { MAX_TILT_DEG, pointerShare, tiltFor } from "@/components/effects/effects";

/**
 * The landing's own motion (slice LP.1), mounted last by each marketing page. The pointer layer
 * (tilt, edge light, cursor glow) is the shared `Effects` in the marketing layout (slice LP.2);
 * this adds what only the landing has:
 * - `[data-play]` gets `data-inview` while on screen; `<html data-tab-hidden>` while the tab is
 *   hidden. Looping animations pause otherwise.
 * - `[data-parallax]` stages move their layers with the pointer (through the shared layer) and
 *   with the scroll.
 */
export function MarketingEffects() {
  const pathname = usePathname();

  useEffect(() => {
    const root = document.documentElement;
    const cleanups: (() => void)[] = [];

    const players = document.querySelectorAll<HTMLElement>("[data-play]");
    if (players.length && "IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => {
        for (const entry of entries) entry.target.toggleAttribute("data-inview", entry.isIntersecting);
      });
      players.forEach((el) => io.observe(el));
      cleanups.push(() => io.disconnect());
    }
    const onVisibility = () => root.toggleAttribute("data-tab-hidden", document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fine = window.matchMedia("(pointer: fine)");
    if (reduce.matches || !fine.matches) return () => cleanups.forEach((fn) => fn());

    const stages = [...document.querySelectorAll<HTMLElement>("[data-parallax]")];
    for (const stage of stages) cleanups.push(registerParallax(stage));
    let scrollFrame = 0;
    const onScroll = () => {
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        for (const stage of stages) {
          const top = stage.getBoundingClientRect().top;
          stage.style.setProperty("--sy", Math.round(Math.max(-1200, Math.min(1200, top))).toString());
        }
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    cleanups.push(() => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(scrollFrame);
    });
    return () => cleanups.forEach((fn) => fn());
  }, [pathname]);

  return null;
}
