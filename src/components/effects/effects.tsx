"use client";

import { useEffect } from "react";

/** Landing cards lean at most this far toward the pointer (LP.1). */
export const MAX_TILT_DEG = 6;

/** App cards and KPI tiles (LP.2). */
export const CARD_TILT_DEG = 4;

/** App cards that hold a form, or tall ones: a hint of a lean only. */
export const FORM_TILT_DEG = 1;

/** Taller than this, an app card leans no more than FORM_TILT_DEG. */
export const TALL_CARD_PX = 320;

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

/** The tilt for a pointer share: toward the pointer, never more than `max` degrees. */
export function tiltFor(
  sx: number,
  sy: number,
  max: number = MAX_TILT_DEG,
): { rx: number; ry: number } {
  const r = (v: number) => Math.round(v * 100) / 100 + 0;
  return {
    rx: r((0.5 - sy) * 2 * max),
    ry: r((sx - 0.5) * 2 * max),
  };
}

/** A card the page wrote as `rounded-lg|xl border` (matches the rule in src/app/effects.css). */
const APP_CARD =
  ":is(section,article,div,li,aside,details,a,dl,fieldset,form,figure).border:is(.rounded-lg,.rounded-xl):not(.border-dashed,[data-slot],[data-no-fx])";

/** Everything that reacts to the pointer: landing cards, app tiles, app cards and tables. */
export const SURFACE_SELECTOR = `[data-tilt],[data-fx-tilt],.fx-app [data-slot="data-table"],.fx-app ${APP_CARD}`;

const FIELD = "input,select,textarea,[contenteditable],[role=combobox]";

/** How far a surface may lean, read once when the pointer arrives on it. */
export function maxTiltFor(el: Element): number {
  const landing = el.getAttribute("data-tilt");
  if (landing !== null) return landing === "" ? MAX_TILT_DEG : Number(landing) || 0;
  const app = el.getAttribute("data-fx-tilt");
  if (app !== null) return Number(app) || 0;
  // Tables never lean: their text stays upright and sharp.
  if (el.matches('[data-slot="data-table"]') || el.querySelector("table")) return 0;
  if (el.matches("form") || el.querySelector(`form,${FIELD}`)) return FORM_TILT_DEG;
  const height = (el as HTMLElement).offsetHeight;
  return height > TALL_CARD_PX ? FORM_TILT_DEG : CARD_TILT_DEG;
}

/** Hero stages that move their layers with the pointer (registered by MarketingEffects). */
const stages = new Set<HTMLElement>();

export function registerParallax(el: HTMLElement): () => void {
  stages.add(el);
  return () => stages.delete(el);
}

let mounted = 0;

/**
 * The one pointer layer for a page (slices LP.1 and LP.2), mounted once by each frame's layout:
 * the landing, the entry pages, the manager app and the admin portal. It only sets CSS variables
 * and data attributes; src/app/effects.css does the drawing with transform and opacity.
 * - `<html data-look>` while mounted (glass pop-overs and sheets).
 * - With `data-effects="full"`, a mouse (pointer: fine) and no reduced motion, `<html data-fx>`
 *   turns on and ONE delegated, frame-throttled pointermove listener drives everything: the
 *   surface under the pointer leans toward it (landing 6°, app cards 4°, forms and tall cards
 *   1°, tables 0°) and lights its edge; `[data-glow]` areas show a grey glow under the cursor;
 *   registered hero stages move their layers. No tilt while a button is held or a field inside
 *   has focus. App surfaces drop their transform once they settle.
 */
export function Effects() {
  useEffect(() => {
    const root = document.documentElement;
    mounted += 1;
    root.setAttribute("data-look", "");
    const cleanups: (() => void)[] = [
      () => {
        mounted -= 1;
        if (mounted === 0) root.removeAttribute("data-look");
      },
    ];
    const done = () =>
      cleanups
        .slice()
        .reverse()
        .forEach((fn) => fn());

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fine = window.matchMedia("(pointer: fine)");
    const level = root.getAttribute("data-effects");
    if (reduce.matches || !fine.matches || (level !== null && level !== "full")) return done;

    root.setAttribute("data-fx", "");
    let frame = 0;
    let x = -1;
    let y = -1;
    let target: Element | null = null;
    let down = false;
    let active: HTMLElement | null = null;
    let activeMax = 0;
    const lit = new Set<HTMLElement>();
    const settle = new WeakMap<HTMLElement, number>();

    const release = (el: HTMLElement) => {
      el.removeAttribute("data-active");
      el.style.setProperty("--rx", "0deg");
      el.style.setProperty("--ry", "0deg");
      if (el.hasAttribute("data-fx-on")) {
        window.clearTimeout(settle.get(el));
        settle.set(
          el,
          window.setTimeout(() => {
            if (!el.hasAttribute("data-active")) el.removeAttribute("data-fx-on");
          }, 480),
        );
      }
    };

    const apply = () => {
      frame = 0;
      const el = target instanceof Element ? target.closest<HTMLElement>(SURFACE_SELECTOR) : null;
      if (active && active !== el) release(active);
      if (el && el !== active) {
        activeMax = maxTiltFor(el);
        window.clearTimeout(settle.get(el));
        if (!el.hasAttribute("data-tilt")) el.setAttribute("data-fx-on", "");
      }
      active = el;
      if (el) {
        const rect = el.getBoundingClientRect();
        const { sx, sy } = pointerShare(x, y, rect);
        const focus = document.activeElement;
        const still = down || (focus !== null && el.contains(focus) && focus.matches(FIELD));
        const { rx, ry } = still ? { rx: 0, ry: 0 } : tiltFor(sx, sy, activeMax);
        el.style.setProperty("--rx", `${rx}deg`);
        el.style.setProperty("--ry", `${ry}deg`);
        el.style.setProperty("--mx", `${(sx * 100).toFixed(1)}%`);
        el.style.setProperty("--my", `${(sy * 100).toFixed(1)}%`);
        el.setAttribute("data-active", "");
      }
      const areas = new Set<HTMLElement>();
      let area = target instanceof Element ? target.closest<HTMLElement>("[data-glow]") : null;
      while (area) {
        areas.add(area);
        area = area.parentElement?.closest<HTMLElement>("[data-glow]") ?? null;
      }
      for (const old of lit) if (!areas.has(old)) old.removeAttribute("data-lit");
      lit.clear();
      for (const glow of areas) {
        const rect = glow.getBoundingClientRect();
        glow.setAttribute("data-lit", "");
        glow.style.setProperty("--gx", `${Math.round(x - rect.left)}px`);
        glow.style.setProperty("--gy", `${Math.round(y - rect.top)}px`);
        lit.add(glow);
      }
      if (stages.size) {
        const halfW = window.innerWidth / 2;
        const halfH = window.innerHeight / 2;
        for (const stage of stages) {
          stage.style.setProperty("--px", ((x - halfW) / halfW).toFixed(3));
          stage.style.setProperty("--py", ((y - halfH) / halfH).toFixed(3));
        }
      }
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      x = event.clientX;
      y = event.clientY;
      target = event.target as Element | null;
      schedule();
    };
    const onDown = () => {
      down = true;
      schedule();
    };
    const onUp = () => {
      down = false;
      schedule();
    };
    const onLeave = () => {
      if (active) release(active);
      active = null;
      for (const glow of lit) glow.removeAttribute("data-lit");
      lit.clear();
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    window.addEventListener("pointercancel", onUp, { passive: true });
    window.addEventListener("focusin", schedule);
    root.addEventListener("pointerleave", onLeave);
    cleanups.push(() => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("focusin", schedule);
      root.removeEventListener("pointerleave", onLeave);
      cancelAnimationFrame(frame);
      onLeave();
      if (mounted === 1) root.removeAttribute("data-fx");
    });
    return done;
  }, []);

  return null;
}
