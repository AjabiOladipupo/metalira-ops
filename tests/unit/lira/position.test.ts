import { describe, expect, it } from "vitest";

import {
  LIRA_DEFAULT_POSITION,
  LIRA_EDGE_MARGIN,
  LIRA_POSITION_KEY,
  LIRA_SIDEBAR_WIDTH,
  LIRA_TOP_CLEAR,
  clampPoint,
  clearLiraPosition,
  liraBounds,
  liraMoveAnnouncement,
  loadLiraPosition,
  moveByKey,
  parseLiraPosition,
  positionToPoint,
  saveLiraPosition,
  snapToEdge,
} from "@/lib/lira-position";

/** Where Lira's button may go and how its place is kept (slice L1.4). */

const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1440, height: 900 };

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

const throwing = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

describe("liraBounds", () => {
  it("keeps a 16px margin on a phone and clears the top bar", () => {
    expect(liraBounds(PHONE, 48)).toEqual({
      minX: LIRA_EDGE_MARGIN,
      maxX: 390 - LIRA_EDGE_MARGIN - 48,
      minY: LIRA_TOP_CLEAR,
      maxY: 844 - LIRA_EDGE_MARGIN - 48,
    });
  });

  it("stays beside the 240px sidebar on wide screens", () => {
    const bounds = liraBounds(WIDE, 56);
    expect(bounds.minX).toBe(LIRA_SIDEBAR_WIDTH + LIRA_EDGE_MARGIN);
    expect(bounds.maxX).toBe(1440 - LIRA_EDGE_MARGIN - 56);
  });

  it("adds the safe-area insets to the margins", () => {
    const bounds = liraBounds(
      { ...PHONE, insets: { top: 47, right: 10, bottom: 34, left: 12 } },
      48,
    );
    expect(bounds).toEqual({
      minX: 16 + 12,
      maxX: 390 - 16 - 10 - 48,
      minY: LIRA_TOP_CLEAR + 47,
      maxY: 844 - 16 - 34 - 48,
    });
  });

  it("never gives an empty box on a tiny screen", () => {
    const bounds = liraBounds({ width: 60, height: 90 }, 48);
    expect(bounds.maxX).toBe(bounds.minX);
    expect(bounds.maxY).toBe(bounds.minY);
  });
});

describe("clampPoint", () => {
  const bounds = liraBounds(PHONE, 48);

  it("keeps the button inside the screen and below the top bar", () => {
    expect(clampPoint({ x: -100, y: -100 }, bounds)).toEqual({ x: bounds.minX, y: bounds.minY });
    expect(clampPoint({ x: 9999, y: 9999 }, bounds)).toEqual({ x: bounds.maxX, y: bounds.maxY });
    expect(clampPoint({ x: 100, y: 300 }, bounds)).toEqual({ x: 100, y: 300 });
  });
});

describe("positionToPoint and snapToEdge", () => {
  const bounds = liraBounds(PHONE, 48);

  it("puts the default bottom-left", () => {
    expect(positionToPoint(LIRA_DEFAULT_POSITION, bounds)).toEqual({
      x: bounds.minX,
      y: bounds.maxY,
    });
  });

  it("snaps to the nearer edge and keeps the height", () => {
    const y = 400;
    const fraction = (y - bounds.minY) / (bounds.maxY - bounds.minY);
    expect(snapToEdge({ x: 300, y }, bounds, 48)).toEqual({ edge: "right", y: fraction });
    expect(snapToEdge({ x: 60, y }, bounds, 48)).toEqual({ edge: "left", y: fraction });
    expect(positionToPoint({ edge: "right", y: fraction }, bounds)).toEqual({
      x: bounds.maxX,
      y,
    });
  });

  it("clamps a release above the top bar or off the screen", () => {
    expect(snapToEdge({ x: 500, y: -50 }, bounds, 48)).toEqual({ edge: "right", y: 0 });
    expect(snapToEdge({ x: -50, y: 5000 }, bounds, 48)).toEqual({ edge: "left", y: 1 });
  });

  it("measures the middle of the room beside the sidebar on wide screens", () => {
    const wide = liraBounds(WIDE, 56);
    // The content area runs 256..1424; its middle is 840.
    expect(snapToEdge({ x: 800, y: 300 }, wide, 56).edge).toBe("left");
    expect(snapToEdge({ x: 820, y: 300 }, wide, 56).edge).toBe("right");
  });
});

describe("resize", () => {
  it("keeps the edge and the relative height when the screen changes", () => {
    const portrait = liraBounds(PHONE, 48);
    const placed = snapToEdge({ x: 330, y: 450 }, portrait, 48);
    const landscape = liraBounds({ width: 844, height: 390 }, 48);
    const point = positionToPoint(placed, landscape);
    expect(point.x).toBe(landscape.maxX);
    expect(point.y).toBeGreaterThanOrEqual(landscape.minY);
    expect(point.y).toBeLessThanOrEqual(landscape.maxY);
    expect((point.y - landscape.minY) / (landscape.maxY - landscape.minY)).toBeCloseTo(placed.y);
  });

  it("puts the default back bottom-left beside the sidebar once the screen is wide", () => {
    const wide = liraBounds(WIDE, 56);
    expect(positionToPoint(LIRA_DEFAULT_POSITION, wide)).toEqual({ x: 256, y: 900 - 16 - 56 });
  });
});

describe("moveByKey", () => {
  const bounds = liraBounds(PHONE, 48);
  const range = bounds.maxY - bounds.minY;

  it("switches edges with Left and Right", () => {
    expect(moveByKey(LIRA_DEFAULT_POSITION, "ArrowRight", bounds)).toEqual({ edge: "right", y: 1 });
    expect(moveByKey({ edge: "right", y: 0.5 }, "ArrowLeft", bounds)).toEqual({
      edge: "left",
      y: 0.5,
    });
  });

  it("steps up and down by 64px and stops at the ends", () => {
    const up = moveByKey(LIRA_DEFAULT_POSITION, "ArrowUp", bounds);
    expect(up.y).toBeCloseTo(1 - 64 / range);
    expect(moveByKey(LIRA_DEFAULT_POSITION, "ArrowDown", bounds).y).toBe(1);
    expect(moveByKey({ edge: "left", y: 0.01 }, "ArrowUp", bounds).y).toBe(0);
  });

  it("announces each move", () => {
    const right = moveByKey(LIRA_DEFAULT_POSITION, "ArrowRight", bounds);
    expect(liraMoveAnnouncement(LIRA_DEFAULT_POSITION, right)).toBe("Lira moved to the right edge");
    const up = moveByKey(right, "ArrowUp", bounds);
    expect(liraMoveAnnouncement(right, up)).toBe("Lira moved up");
    expect(liraMoveAnnouncement(up, right)).toBe("Lira moved down");
    expect(liraMoveAnnouncement(right, right)).toBe("Lira is at the bottom");
    expect(liraMoveAnnouncement({ edge: "left", y: 0 }, { edge: "left", y: 0 })).toBe(
      "Lira is at the top",
    );
  });
});

describe("saved position", () => {
  it("round-trips an edge and a fraction", () => {
    const storage = memoryStorage();
    saveLiraPosition({ edge: "right", y: 0.4 }, storage);
    expect(JSON.parse(storage.data.get(LIRA_POSITION_KEY)!)).toEqual({ edge: "right", y: 0.4 });
    expect(loadLiraPosition(storage)).toEqual({ edge: "right", y: 0.4 });
  });

  it("falls back to bottom-left when empty, unreadable or not ours", () => {
    expect(loadLiraPosition(memoryStorage())).toEqual(LIRA_DEFAULT_POSITION);
    expect(loadLiraPosition(null)).toEqual(LIRA_DEFAULT_POSITION);
    expect(loadLiraPosition(throwing)).toEqual(LIRA_DEFAULT_POSITION);
    for (const raw of [
      "not json",
      "{}",
      '{"edge":"top","y":0.5}',
      '{"edge":"left","y":2}',
      "null",
    ]) {
      expect(loadLiraPosition(memoryStorage({ [LIRA_POSITION_KEY]: raw }))).toEqual(
        LIRA_DEFAULT_POSITION,
      );
      expect(parseLiraPosition(raw)).toBeNull();
    }
  });

  it("never throws when storage is blocked", () => {
    expect(() => saveLiraPosition({ edge: "left", y: 0.2 }, throwing)).not.toThrow();
    expect(() => clearLiraPosition(throwing)).not.toThrow();
  });

  it("forgets the place on reset", () => {
    const storage = memoryStorage({ [LIRA_POSITION_KEY]: '{"edge":"right","y":0.3}' });
    clearLiraPosition(storage);
    expect(loadLiraPosition(storage)).toEqual(LIRA_DEFAULT_POSITION);
  });
});
