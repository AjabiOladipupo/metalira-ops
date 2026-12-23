import { cn } from "@/lib/utils";

import { CLOCK_INS, COLUMNS, columnOf, mapRuns, ROWS, rowOf, type Run } from "./nigeria";

/** Units between two dots in the drawing. */
const PITCH = 10;
const at = (n: number) => n * PITCH + PITCH / 2;

/** Each run is one line; round caps on zero-length dashes draw its dots. */
const line = (runs: readonly Run[]) =>
  runs.map(([row, from, to]) => `M${at(from)} ${at(row)}H${at(to) + 0.1}`).join("");

/**
 * The landing's motif (slice LP.4): Nigeria drawn in the dots of the brand mark, on the page's own
 * dot grid, with sample clock-ins that light up in turn (marketing.css `.map-pin`; all lit and
 * still with reduced motion). Decorative: the copy beside it says what the product does.
 */
export function NigeriaMap({ className }: { className?: string }) {
  const { land, river } = mapRuns();
  return (
    <svg
      viewBox={`0 0 ${COLUMNS * PITCH} ${ROWS * PITCH}`}
      aria-hidden="true"
      focusable="false"
      data-testid="nigeria-map"
      className={cn("nigeria-map", className)}
    >
      <defs>
        <pattern id="map-grid" width={PITCH} height={PITCH} patternUnits="userSpaceOnUse">
          <circle cx={PITCH / 2} cy={PITCH / 2} r="0.9" fill="currentColor" />
        </pattern>
        <radialGradient id="map-fade" gradientUnits="userSpaceOnUse" cx="240" cy="150" r="620">
          <stop offset="0.45" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <mask id="map-mask" maskUnits="userSpaceOnUse" x="-900" y="-200" width="1900" height="900">
          <rect x="-900" y="-200" width="1900" height="900" fill="url(#map-fade)" />
        </mask>
        <radialGradient id="pin-fade">
          <stop offset="0.35" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <mask id="pin-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="480" height="390">
          {CLOCK_INS.map(({ city, at: [lon, lat] }) => (
            <circle
              key={city}
              cx={at(columnOf(lon))}
              cy={at(rowOf(lat))}
              r="68"
              fill="url(#pin-fade)"
            />
          ))}
        </mask>
      </defs>
      {/* The page's grid carries on past the border: the country is where its dots are filled. */}
      <rect
        x={-90 * PITCH}
        y={-20 * PITCH}
        width={190 * PITCH}
        height={90 * PITCH}
        fill="url(#map-grid)"
        mask="url(#map-mask)"
        className="map-field"
      />
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeDasharray={`0 ${PITCH}`}>
        {/* Grey for most of the country and ink near the clock-ins, so the headline leads. */}
        <path d={line(land)} strokeWidth="6.4" className="map-land" />
        <path d={line(land)} strokeWidth="6.4" mask="url(#pin-mask)" />
        <path d={line(river)} strokeWidth="2.6" opacity="0.3" />
      </g>
      {CLOCK_INS.map(({ city, at: [lon, lat], time, side }, i) => {
        const text = `${city} ${time}`;
        const width = text.length * 6.1 + 18;
        const x = side === "right" ? 13 : -13 - width;
        return (
          <g
            key={city}
            className="map-pin"
            style={{ "--i": i } as React.CSSProperties}
            transform={`translate(${at(columnOf(lon))} ${at(rowOf(lat))})`}
          >
            <circle r="16" className="map-ring" />
            <circle r="6" className="map-dot" />
            <g className="map-label">
              <rect x={x} y="-11" width={width} height="22" rx="4" />
              <text x={x + width / 2} y="4" textAnchor="middle">
                {city} <tspan>{time}</tspan>
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}
