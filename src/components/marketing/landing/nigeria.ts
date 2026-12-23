/**
 * Nigeria as a grid of dots (slice LP.4), the landing's own drawing: the brand mark is a grid of
 * dots, so the country is one too. The border and the two rivers are plain points in degrees
 * (longitude, latitude); `mapRows` works out which dots of the grid fall inside. The Niger and the
 * Benue are left as paler dots: the Y they make is how people here know the map.
 */

type Point = readonly [lon: number, lat: number];

/** The border, from Badagry up the west side and round. */
export const BORDER: readonly Point[] = [
  [2.71, 6.37], [2.75, 7.87], [2.72, 8.51], [2.91, 9.14], [3.22, 9.44], [3.7, 10.06], [3.6, 10.33],
  [3.8, 10.73], [3.57, 11.33], [3.61, 11.66], [3.68, 12.55], [3.97, 12.96], [4.11, 13.53],
  [4.37, 13.75], [5.44, 13.87], [6.45, 13.49], [6.82, 13.12], [7.33, 13.1], [7.8, 13.34],
  [9.01, 12.83], [9.52, 12.85], [10.11, 13.28], [10.7, 13.25], [10.99, 13.39], [11.53, 13.33],
  [12.3, 13.04], [13.08, 13.6], [13.32, 13.56], [14.0, 12.46], [14.18, 12.48], [14.58, 12.09],
  [14.47, 11.9], [14.42, 11.57], [13.57, 10.8], [13.31, 10.16], [13.17, 9.64], [12.96, 9.42],
  [12.75, 8.72], [12.22, 8.31], [12.06, 7.8], [11.86, 7.4], [11.86, 7.08], [11.6, 6.75], [11.4, 6.46],
  [11.1, 6.51], [11.06, 6.7], [10.88, 6.83], [10.6, 7.06], [10.5, 6.88], [10.21, 6.89], [10.13, 7.04],
  [9.8, 6.8], [9.52, 6.43], [9.23, 6.44], [8.99, 5.9], [8.84, 5.83], [8.89, 5.6], [8.8, 5.18],
  [8.6, 4.89], [8.5, 4.73], [8.29, 4.55], [7.64, 4.49], [7.15, 4.43], [6.75, 4.35], [6.09, 4.27],
  [5.71, 4.47], [5.4, 4.95], [5.33, 5.35], [5.0, 5.85], [4.5, 6.3], [4.0, 6.41], [3.4, 6.39],
];

/** The Niger down to the delta, and the Benue into it at Lokoja. */
export const RIVERS: readonly (readonly Point[])[] = [
  [
    [3.7, 11.6], [4.2, 11.1], [4.5, 10.5], [4.55, 9.9], [4.8, 9.2], [5.5, 8.8], [6.2, 8.5],
    [6.75, 7.8], [6.7, 7.0], [6.75, 6.2], [6.5, 5.5], [6.1, 4.9], [6.0, 4.3],
  ],
  [
    [6.75, 7.8], [7.6, 7.9], [8.5, 7.75], [9.3, 8.0], [10.2, 8.4], [11.0, 8.9], [11.9, 9.2],
    [12.5, 9.3], [13.2, 9.55],
  ],
];

/** Where the sample clock-ins light up, with the side the label sits on. */
export const CLOCK_INS = [
  { city: "Kano", at: [8.52, 12.0], time: "07:52", side: "right" },
  { city: "Abuja", at: [7.49, 9.06], time: "07:58", side: "right" },
  { city: "Lagos", at: [3.45, 6.62], time: "06:52", side: "right" },
  { city: "Port Harcourt", at: [7.01, 4.85], time: "07:41", side: "right" },
  { city: "Maiduguri", at: [12.9, 11.8], time: "07:55", side: "left" },
  { city: "Enugu", at: [7.75, 6.45], time: "08:01", side: "right" },
] as const satisfies readonly {
  city: string;
  at: Point;
  time: string;
  side: "left" | "right";
}[];

/** Degrees between two dots, and the top left dot. */
const STEP = 0.25;
const WEST = 2.75;
const NORTH = 13.75;
export const COLUMNS = 48;
export const ROWS = 39;

export const columnOf = (lon: number) => Math.round((lon - WEST) / STEP);
export const rowOf = (lat: number) => Math.round((NORTH - lat) / STEP);

function inside([x, y]: Point): boolean {
  let within = false;
  for (let i = 0, j = BORDER.length - 1; i < BORDER.length; j = i++) {
    const [xi, yi] = BORDER[i] as Point;
    const [xj, yj] = BORDER[j] as Point;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

function riverDots(): Set<string> {
  const dots = new Set<string>();
  for (const river of RIVERS) {
    for (let i = 1; i < river.length; i++) {
      const [ax, ay] = river[i - 1] as Point;
      const [bx, by] = river[i] as Point;
      for (let t = 0; t <= 1; t += 0.05) {
        dots.add(`${columnOf(ax + (bx - ax) * t)},${rowOf(ay + (by - ay) * t)}`);
      }
    }
  }
  return dots;
}

/** Runs of neighbouring dots, a row at a time: [row, first column, last column]. */
export type Run = readonly [row: number, from: number, to: number];

/** The country's dots as runs, land and river apart, so a whole row is one short line in SVG. */
export function mapRuns(): { land: Run[]; river: Run[] } {
  const rivers = riverDots();
  const land: Run[] = [];
  const river: Run[] = [];
  for (let row = 0; row < ROWS; row++) {
    let start = -1;
    let kind: "land" | "river" | null = null;
    for (let col = 0; col <= COLUMNS; col++) {
      const is = inside([WEST + col * STEP, NORTH - row * STEP])
        ? rivers.has(`${col},${row}`)
          ? "river"
          : "land"
        : null;
      if (is === kind) continue;
      if (kind) (kind === "land" ? land : river).push([row, start, col - 1]);
      kind = is;
      start = col;
    }
  }
  return { land, river };
}
