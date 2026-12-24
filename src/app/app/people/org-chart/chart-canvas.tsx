"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef } from "react";

import { useSay } from "@/components/words";
import {
  CHART_ROW,
  chartRows,
  type ChartNode,
  type ChartTree,
  type OrgChart,
} from "@/lib/own-fields";
import { cn } from "@/lib/utils";

import { Initials, canOpen, countOf } from "./chart-person";

/** A4 on its side, less the margins, in CSS pixels. */
const PAGE_WIDTH = 1040;
const LINE = "border-foreground/30";

/**
 * The org chart as boxes joined by lines, top down (slice 2.5). The same nested lists and buttons as
 * the indented list, so a keyboard and a screen reader find the same thing in both. A closed team isn't
 * drawn, so 2,000 people cost what is open. A team wider than a row sits in rows inside a frame under
 * its manager. The chart scrolls sideways inside its own area; printing makes it as wide as the page.
 */
export function ChartCanvas({
  chart,
  tree,
  open,
  found,
  onToggle,
}: {
  chart: OrgChart;
  tree: ChartTree;
  open: ReadonlySet<string>;
  found: string | null;
  onToggle: (id: string) => void;
}) {
  const say = useSay();
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  /** The box just opened or closed, and where it was: it stays under the pointer as the rest moves. */
  const held = useRef<{ id: string; left: number; top: number } | null>(null);

  useEffect(() => {
    // Starts with the people at the top in the middle.
    const el = area.current;
    if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, []);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el || !canvas.current) return;
    const fit = Math.min(1, PAGE_WIDTH / canvas.current.scrollWidth);
    canvas.current.style.setProperty("--chart-fit", String(fit));
    const was = held.current;
    held.current = null;
    const box = was && document.getElementById(`chart-${was.id}`);
    if (was && box) {
      const now = box.getBoundingClientRect();
      el.scrollLeft += now.left - was.left;
      window.scrollBy({ top: now.top - was.top, behavior: "instant" });
    }
  }, [open]);

  function toggle(id: string) {
    const box = document.getElementById(`chart-${id}`);
    const at = box?.getBoundingClientRect();
    held.current = at ? { id, left: at.left, top: at.top } : null;
    onToggle(id);
  }

  const box = (node: ChartNode) => {
    const me = node.id === chart.me;
    const team = tree.children.get(node.id) ?? [];
    const isOpen = open.has(node.id);
    // A line manager doesn't see everyone under the people above them, so no count there.
    const count =
      chart.scope === "all" || me
        ? countOf(tree.under.get(node.id) ?? 0, "person", "people")
        : "Team";
    return (
      <div
        id={`chart-${node.id}`}
        data-testid="chart-person"
        className={cn(
          "flex w-52 break-inside-avoid flex-col rounded-xl border border-line bg-background text-left",
          me && "border-foreground",
          found === node.id && "outline-2 outline-offset-2 outline-signal print:outline-none",
        )}
      >
        <div className="flex min-h-16 items-center gap-2.5 px-3 py-2.5">
          <Initials name={node.name} />
          <div className="flex min-w-0 flex-col">
            <span className="text-sm font-semibold break-words">
              {canOpen(node, chart) ? (
                <Link
                  href={`/app/people/${node.id.slice(2)}`}
                  className="text-foreground no-underline hover:underline"
                >
                  {node.name}
                </Link>
              ) : (
                node.name
              )}
              {me ? <span className="font-normal text-fg-muted"> (you)</span> : null}
            </span>
            {node.title ? (
              <span className="text-xs break-words text-fg-muted">{node.title}</span>
            ) : null}
            {node.department ? (
              <span className="text-xs break-words text-fg-muted">{node.department}</span>
            ) : null}
            {node.id.startsWith("m:") && !me ? (
              <span className="text-xs text-fg-muted">
                {say("Manager, not on the {employee} list")}
              </span>
            ) : null}
          </div>
        </div>
        {team.length > 0 ? (
          <button
            type="button"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? "Close" : "Open"} ${node.name}'s team${count === "Team" ? "" : `, ${count}`}`}
            onClick={() => toggle(node.id)}
            className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-b-xl border-0 border-t border-line bg-transparent text-xs font-medium text-foreground hover:bg-surface focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-signal"
          >
            {count}
            <ChevronDown
              strokeWidth={1.75}
              aria-hidden
              className={cn("size-3.5 transition-transform print:hidden", isOpen && "rotate-180")}
            />
          </button>
        ) : null}
      </div>
    );
  };

  /** A person and, when open, their team under them. */
  const branch = (node: ChartNode): React.ReactNode => (
    <>
      {box(node)}
      {open.has(node.id) ? team(node) : null}
    </>
  );

  const team = (node: ChartNode): React.ReactNode => {
    const people = tree.children.get(node.id) ?? [];
    if (people.length === 0) return null;
    const label = `${node.name}'s team`;
    const down = <span aria-hidden className={cn("h-5 w-0 border-l", LINE)} />;
    if (people.length > CHART_ROW) {
      return (
        <>
          {down}
          <div
            role="list"
            aria-label={label}
            className={cn("flex flex-col items-center gap-3 rounded-2xl border p-3", LINE)}
          >
            {chartRows(people, (id) => open.has(id)).map((row) => (
              <div key={row[0]!.id} role="presentation" className="flex items-start gap-3">
                {row.map((n) => (
                  <div key={n.id} role="listitem" className="flex flex-col items-center">
                    {branch(n)}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      );
    }
    return (
      <>
        {down}
        <ul aria-label={label} className="m-0 flex list-none items-start p-0">
          {people.map((n, i) => (
            <li key={n.id} className="flex flex-col items-center">
              {/* The line across, from the first person to the last, and down to each. */}
              <span aria-hidden className="flex h-5 w-full">
                <span className={cn("w-1/2", LINE, i > 0 && "border-t")} />
                <span className={cn("w-1/2 border-l", LINE, i < people.length - 1 && "border-t")} />
              </span>
              <div className="flex flex-col items-center px-1.5">{branch(n)}</div>
            </li>
          ))}
        </ul>
      </>
    );
  };

  return (
    <>
      <style>{"@media print { @page { size: A4 landscape; margin: 10mm; } }"}</style>
      <div
        ref={area}
        role="region"
        aria-label="Org chart, scrolls sideways"
        // A keyboard scrolls it once it has the focus.
        tabIndex={0}
        className="overflow-x-auto rounded-xl border border-line p-6 focus-visible:outline-2 focus-visible:outline-signal print:overflow-visible print:border-0 print:p-0"
      >
        <div ref={canvas} className="org-chart-canvas mx-auto w-max min-w-full">
          <ul aria-label="Org chart" className="m-0 flex list-none flex-col items-center gap-8 p-0">
            {tree.roots.map((n) => (
              <li key={n.id} className="flex flex-col items-center">
                {branch(n)}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}
