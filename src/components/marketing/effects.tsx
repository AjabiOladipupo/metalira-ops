"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/** Cards lean at most this far toward the pointer. */
export const MAX_TILT_DEG = 6;

/** Where the pointer sits over a box, from 0 to 1 on each axis. */
export function pointerShare(
  x: number,
  y: number,
  rect: { left: number; top: number; width: number; height: number },
): { sx: number; sy: number } {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return {
    sx: rect.width > 0 ? clamp((x - rect.left) / rect.width) : 0.5,
    sy: rect.height > 0 ? clamp((y - rect.top) / rect.height) : 0.5,
  };
}

/** The tilt for a pointer share: toward the pointer, never more than MAX_TILT_DEG. */
export function tiltFor(sx: number, sy: number): { rx: number; ry: number } {
  return {
    rx: Math.round((0.5 - sy) * 2 * MAX_TILT_DEG * 100) / 100,
    ry: Math.round((sx - 0.5) * 2 * MAX_TILT_DEG * 100) / 100,
  };
}

/**
 * One small client layer for every marketing page (slice LP.1). It only sets CSS variables and
 * data attributes; marketing.css does the drawing with transform and opacity.
 * - `[data-play]` gets `data-inview` while on screen; `<html data-tab-hidden>` while the tab is
 *   hidden. Animations pause otherwise.
 * - With a mouse (pointer: fine) and no reduced-motion preference, `<html data-fx>` turns on:
 *   `[data-tilt]` cards lean toward the cursor and light their edge, `[data-glow]` areas show a
 *   grey glow under the cursor, and `[data-parallax]` stages move their layers with the pointer
 *   and the scroll. One animation frame per pointer move at most. Phones get none of it.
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
    if (reduce.matches || !fine.matches) {
      return () => cleanups.forEach((fn) => fn());
    }

    root.setAttribute("data-fx", "");
    const glows = [...document.querySelectorAll<HTMLElement>("[data-glow]")];
    const stages = [...document.querySelectorAll<HTMLElement>("[data-parallax]")];
    let frame = 0;
    let scrollFrame = 0;
    let x = -1;
    let y = -1;
    let target: Element | null = null;
    let active: HTMLElement | null = null;

    const release = (card: HTMLElement) => {
      card.removeAttribute("data-active");
      card.style.setProperty("--rx", "0deg");
      card.style.setProperty("--ry", "0deg");
    };

    const apply = () => {
      frame = 0;
      const card = target instanceof Element ? target.closest<HTMLElement>("[data-tilt]") : null;
      if (active && active !== card) release(active);
      active = card;
      if (card) {
        const rect = card.getBoundingClientRect();
        const { sx, sy } = pointerShare(x, y, rect);
        const { rx, ry } = tiltFor(sx, sy);
        card.style.setProperty("--rx", `${rx}deg`);
        card.style.setProperty("--ry", `${ry}deg`);
        card.style.setProperty("--mx", `${(sx * 100).toFixed(1)}%`);
        card.style.setProperty("--my", `${(sy * 100).toFixed(1)}%`);
        card.setAttribute("data-active", "");
      }
      for (const area of glows) {
        const rect = area.getBoundingClientRect();
        const inside = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        area.toggleAttribute("data-lit", inside);
        if (inside) {
          area.style.setProperty("--gx", `${Math.round(x - rect.left)}px`);
          area.style.setProperty("--gy", `${Math.round(y - rect.top)}px`);
        }
      }
      const halfW = window.innerWidth / 2;
      const halfH = window.innerHeight / 2;
      for (const stage of stages) {
        stage.style.setProperty("--px", ((x - halfW) / halfW).toFixed(3));
        stage.style.setProperty("--py", ((y - halfH) / halfH).toFixed(3));
      }
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      x = event.clientX;
      y = event.clientY;
      target = event.target as Element | null;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const onLeave = () => {
      if (active) release(active);
      active = null;
      for (const area of glows) area.removeAttribute("data-lit");
    };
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

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    cleanups.push(() => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(scrollFrame);
      if (active) release(active);
      root.removeAttribute("data-fx");
    });
    return () => cleanups.forEach((fn) => fn());
  }, [pathname]);

  return null;
}
