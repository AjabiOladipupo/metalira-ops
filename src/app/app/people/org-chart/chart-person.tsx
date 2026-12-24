import { type ChartNode, type OrgChart } from "@/lib/own-fields";

/** "1 person", "2,000 people". */
export function countOf(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;
}

/** Whose page the viewer may open. A line manager's own people; those above them are names only. */
export function canOpen(node: ChartNode, chart: OrgChart): boolean {
  if (!node.id.startsWith("w:")) return false;
  return chart.scope === "all" || (node.parent === chart.me && node.id !== chart.me);
}

/** The first letters of a person's first and last names. */
function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((w) => (w ? [...w][0]!.toUpperCase() : ""))
    .join("");
}

export function Initials({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-xs font-semibold"
    >
      {initialsOf(name)}
    </span>
  );
}
