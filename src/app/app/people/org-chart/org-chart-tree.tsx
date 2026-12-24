"use client";

import { ChevronRight, Printer } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import { chartPath, chartTree, type ChartNode, type OrgChart } from "@/lib/own-fields";
import { cn } from "@/lib/utils";

const MATCHES = 12;
/** A small company opens in full; a large one with its top level open. */
const OPEN_ALL_UNTIL = 60;

function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((w) => (w ? [...w][0]!.toUpperCase() : ""))
    .join("");
}

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

function Person({
  node,
  chart,
  under,
  found,
}: {
  node: ChartNode;
  chart: OrgChart;
  under: number;
  found: boolean;
}) {
  const say = useSay();
  const me = node.id === chart.me;
  // A line manager opens their own people; the people above them are names only.
  const opens =
    node.id.startsWith("w:") && (chart.scope === "all" || (node.parent === chart.me && !me));
  const details = [node.title, node.department].filter(Boolean).join(" · ");
  return (
    <span
      id={`chart-${node.id}`}
      data-testid="chart-person"
      className={cn(
        "flex min-w-0 flex-1 scroll-mt-28 items-center gap-3 rounded-lg px-2 py-1.5",
        found && "bg-surface outline-2 outline-signal print:bg-transparent print:outline-none",
      )}
    >
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-xs font-semibold"
      >
        {initialsOf(node.name)}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-[15px] font-semibold break-words">
          {opens ? (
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
        <span className="text-[13px] break-words text-fg-muted">
          {[
            details ||
              (node.id.startsWith("m:") && !me ? say("Manager, not on the {employee} list") : ""),
            // A line manager doesn't see everyone under the people above them, so no count there.
            under > 0 && (chart.scope === "all" || me) ? count(under, "person", "people") : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </span>
  );
}

/** The chart as an indented list, on a phone and a desktop alike, so thousands stay readable. */
export function OrgChartTree({ chart, canPlace }: { chart: OrgChart; canPlace: boolean }) {
  const tree = useMemo(() => chartTree(chart.nodes), [chart.nodes]);
  const branches = useMemo(() => [...tree.children.keys()], [tree]);
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(chart.nodes.length <= OPEN_ALL_UNTIL ? branches : tree.roots.map((n) => n.id)),
  );
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<string | null>(null);
  const wanted = query.trim().toLowerCase();
  const matches = useMemo(
    () => (wanted ? chart.nodes.filter((n) => n.name.toLowerCase().includes(wanted)) : []),
    [chart.nodes, wanted],
  );
  const total = chart.nodes.filter((n) => n.id.startsWith("w:")).length;

  function show(id: string) {
    setOpen(new Set([...open, ...chartPath(tree, id)]));
    setFound(id);
    setQuery("");
    // Once its branch is drawn.
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document.getElementById(`chart-${id}`)?.scrollIntoView({ block: "center" }),
      ),
    );
  }

  function toggle(id: string) {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  }

  const branch = (node: ChartNode): React.ReactNode => {
    const reports = tree.children.get(node.id) ?? [];
    const isOpen = open.has(node.id);
    return (
      <li key={node.id} className="break-inside-avoid-page">
        <span className="flex items-start gap-1">
          {reports.length > 0 ? (
            <button
              type="button"
              aria-expanded={isOpen}
              aria-label={`${isOpen ? "Close" : "Open"} ${node.name}'s team`}
              onClick={() => toggle(node.id)}
              className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-foreground hover:bg-surface focus-visible:outline-2 focus-visible:outline-signal print:hidden"
            >
              <ChevronRight
                strokeWidth={1.75}
                aria-hidden
                className={cn("size-4 transition-transform", isOpen && "rotate-90")}
              />
            </button>
          ) : (
            <span aria-hidden className="size-11 shrink-0 print:hidden" />
          )}
          <Person
            node={node}
            chart={chart}
            under={tree.under.get(node.id) ?? 0}
            found={found === node.id}
          />
        </span>
        {isOpen && reports.length > 0 ? (
          <ul className="m-0 ml-3 list-none border-l border-line p-0 pl-1 sm:ml-5 sm:pl-4">
            {reports.map(branch)}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <div className="org-chart-sheet flex flex-col gap-5">
      <p className="m-0 hidden type-h2 print:block">Org chart</p>
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <div className="relative min-w-0 flex-[1_1_260px]">
          <label htmlFor="chart-search" className="mb-1.5 block text-[13px] font-medium">
            Find a person
          </label>
          <input
            id="chart-search"
            type="search"
            data-kept
            value={query}
            autoComplete="off"
            maxLength={100}
            onChange={(e) => setQuery(e.currentTarget.value)}
            className="h-11 w-full rounded-lg border border-line bg-background px-3 text-[15px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg px-4"
          onClick={() => setOpen(new Set(branches))}
        >
          Open all
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg px-4"
          onClick={() => setOpen(new Set())}
        >
          Close all
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg px-4"
          onClick={() => window.print()}
        >
          <Printer strokeWidth={1.75} aria-hidden />
          Print or save as PDF
        </Button>
      </div>
      {wanted ? (
        <div className="flex flex-col gap-1 print:hidden">
          <p role="status" className="m-0 text-sm text-fg-muted">
            {matches.length === 0
              ? "Nobody by that name."
              : `${count(matches.length, "person", "people")} found${matches.length > MATCHES ? `, the first ${MATCHES} below` : ""}.`}
          </p>
          <ul className="m-0 flex list-none flex-col p-0" aria-label="Matches">
            {matches.slice(0, MATCHES).map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => show(n.id)}
                  className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-left text-sm text-foreground hover:bg-surface focus-visible:outline-2 focus-visible:outline-signal"
                >
                  <span className="font-medium">{n.name}</span>
                  <span className="text-fg-muted">
                    {[n.title, n.department].filter(Boolean).join(" · ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="m-0 text-sm text-fg-muted">
        {count(total, "person", "people")}.
        <span className="print:hidden"> Printing shows the teams that are open.</span>
      </p>
      {tree.roots.length > 0 ? (
        <ul aria-label="Org chart" className="m-0 flex list-none flex-col gap-1 p-0">
          {tree.roots.map(branch)}
        </ul>
      ) : null}
      {tree.unplaced.length > 0 ? (
        <section
          aria-labelledby="no-line-manager"
          className="flex flex-col gap-2 border-t border-line pt-6"
        >
          <h2 id="no-line-manager" className="m-0 type-h3">
            No line manager · {tree.unplaced.length.toLocaleString("en-NG")}
          </h2>
          <p className="m-0 text-sm text-fg-muted">
            Nobody is set above them, or that person has left.
            {canPlace ? (
              <>
                {" "}
                <Link href="/app/people?manager=none" className="print:hidden">
                  Set their line managers
                </Link>
              </>
            ) : null}
          </p>
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-1 p-0">
            {tree.unplaced.map((n) => (
              <li key={n.id}>
                <Person node={n} chart={chart} under={0} found={found === n.id} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
