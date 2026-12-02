import { z } from "zod";

/**
 * Where Lira's floating button sits (slice L1.4, docs/LIRA_STAGE_1.md). A person can drag it
 * anywhere; on release it snaps to the nearer left or right edge and keeps its height. The place
 * is saved per viewer in localStorage as an edge plus a vertical fraction (0 at the top of the
 * room it has, 1 at the bottom), so it survives resizes and turning a phone round. Pure maths
 * here; the button in src/app/app/_shell/lira-panel.tsx measures the screen and draws it.
 */

export type LiraEdge = "left" | "right";

export interface LiraPosition {
  edge: LiraEdge;
  /** 0 = as high as it may go, 1 = as low as it may go. */
  y: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The default: bottom-left, clear of the bottom-right primary actions. */
export const LIRA_DEFAULT_POSITION: LiraPosition = { edge: "left", y: 1 };

export const LIRA_POSITION_KEY = "metalira-lira-position";

/** Gap to the screen's edge, on top of the safe-area insets. */
export const LIRA_EDGE_MARGIN = 16;
/** Room kept for the top bar (company switcher, user menu): the button never sits under it. */
export const LIRA_TOP_CLEAR = 80;
/** The manager sidebar's width on wide screens (lg, 1024px): the button stays beside it. */
export const LIRA_SIDEBAR_WIDTH = 240;
export const LIRA_WIDE_FROM = 1024;
/** Pointer travel (px) before a press becomes a drag rather than a tap. */
export const LIRA_DRAG_THRESHOLD = 6;
/** One Alt+Up or Alt+Down step, in px. */
export const LIRA_KEY_STEP = 64;

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Viewport {
  width: number;
  height: number;
  insets?: Insets;
}

export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/** The box the button's top-left corner may move in, for a button `size` px square. */
export function liraBounds(viewport: Viewport, size: number): Bounds {
  const insets = viewport.insets ?? NO_INSETS;
  const sidebar = viewport.width >= LIRA_WIDE_FROM ? LIRA_SIDEBAR_WIDTH : 0;
  const minX = sidebar + LIRA_EDGE_MARGIN + insets.left;
  const minY = LIRA_TOP_CLEAR + insets.top;
  return {
    minX,
    maxX: Math.max(minX, viewport.width - LIRA_EDGE_MARGIN - insets.right - size),
    minY,
    maxY: Math.max(minY, viewport.height - LIRA_EDGE_MARGIN - insets.bottom - size),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampFraction(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 1;
}

/** Keeps a point (the button's top-left) inside the bounds. */
export function clampPoint(point: Point, bounds: Bounds): Point {
  return {
    x: clamp(point.x, bounds.minX, bounds.maxX),
    y: clamp(point.y, bounds.minY, bounds.maxY),
  };
}

/** Where a saved position puts the button's top-left on this screen. */
export function positionToPoint(position: LiraPosition, bounds: Bounds): Point {
  return {
    x: position.edge === "left" ? bounds.minX : bounds.maxX,
    y: bounds.minY + clampFraction(position.y) * (bounds.maxY - bounds.minY),
  };
}

/** On release: the nearer edge (by the button's centre), keeping its height inside the bounds. */
export function snapToEdge(point: Point, bounds: Bounds, size: number): LiraPosition {
  const clamped = clampPoint(point, bounds);
  const middle = (bounds.minX + bounds.maxX + size) / 2;
  const range = bounds.maxY - bounds.minY;
  return {
    edge: clamped.x + size / 2 < middle ? "left" : "right",
    y: range > 0 ? (clamped.y - bounds.minY) / range : 1,
  };
}

export type LiraMoveKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

export function isLiraMoveKey(key: string): key is LiraMoveKey {
  return key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown";
}

/** Alt+Arrow: Left and Right switch edges, Up and Down step by `step` px within the bounds. */
export function moveByKey(
  position: LiraPosition,
  key: LiraMoveKey,
  bounds: Bounds,
  step = LIRA_KEY_STEP,
): LiraPosition {
  if (key === "ArrowLeft") return { ...position, edge: "left" };
  if (key === "ArrowRight") return { ...position, edge: "right" };
  const range = bounds.maxY - bounds.minY;
  if (range <= 0) return { ...position, y: clampFraction(position.y) };
  const delta = (key === "ArrowUp" ? -step : step) / range;
  return { ...position, y: clampFraction(clampFraction(position.y) + delta) };
}

/** What the live region says after a move, for screen readers. */
export function liraMoveAnnouncement(before: LiraPosition, after: LiraPosition): string {
  if (after.edge !== before.edge) return `Lira moved to the ${after.edge} edge`;
  if (after.y < before.y) return "Lira moved up";
  if (after.y > before.y) return "Lira moved down";
  if (after.y <= 0) return "Lira is at the top";
  if (after.y >= 1) return "Lira is at the bottom";
  return `Lira is on the ${after.edge} edge`;
}

const storedSchema = z.object({
  edge: z.enum(["left", "right"]),
  y: z.number().finite().min(0).max(1),
});

/** A saved value, or null when it is missing or not one of ours. */
export function parseLiraPosition(raw: string | null | undefined): LiraPosition | null {
  if (!raw) return null;
  try {
    const parsed = storedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The saved position, or the default when storage is empty, blocked or holds something else. */
export function loadLiraPosition(storage: StorageLike | null = defaultStorage()): LiraPosition {
  try {
    return parseLiraPosition(storage?.getItem(LIRA_POSITION_KEY)) ?? LIRA_DEFAULT_POSITION;
  } catch {
    return LIRA_DEFAULT_POSITION;
  }
}

/** Saves the position; a blocked store (private mode) keeps it for this page view only. */
export function saveLiraPosition(
  position: LiraPosition,
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(
      LIRA_POSITION_KEY,
      JSON.stringify({ edge: position.edge, y: clampFraction(position.y) }),
    );
  } catch {
    // Storage blocked or full: nothing to do.
  }
}

/** Forgets the saved position, so the button goes back to the default corner. */
export function clearLiraPosition(storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.removeItem(LIRA_POSITION_KEY);
  } catch {
    // Storage blocked: nothing saved to forget.
  }
}
