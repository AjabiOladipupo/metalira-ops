import { StatusDot } from "@/components/status";
import { formatNaira } from "@/lib/money";
import { cn } from "@/lib/utils";

/** Made-up figures for the landing page card. Money is kobo, formatted at the edge. */
const TILES: { label: string; value: string; emphasis?: boolean }[] = [
  { label: "People on payroll", value: "142" },
  { label: "At work now", value: "118" },
  { label: "Net pay", value: formatNaira(1_846_230_000n, { whole: true }) },
  { label: "Not yet billed", value: formatNaira(341_800_000n, { whole: true }), emphasis: true },
];

const SITES = [
  { name: "Apapa Warehouse 3", margin: "−1.8%" },
  { name: "Ikeja Retail Park", margin: "34.5%" },
  { name: "Lekki Estate Gate B", margin: "18.2%" },
];

/**
 * The prototype's sample dashboard card: a month across all sites, clearly labelled as sample
 * data so nobody reads it as a customer's figures. `floating` is the hero's glass panel (slice
 * LP.1), set in em so it scales with the hero stage (`cqw`, src/app/(marketing)/marketing.css).
 */
export function SampleDashboard({ floating = false }: { floating?: boolean }) {
  if (floating) return <FloatingDashboard />;
  return (
    <figure
      aria-label="Sample dashboard with made-up figures"
      className="m-0 flex flex-col gap-4 rounded-lg border border-line bg-background p-4 sm:p-5 lg:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <span className="type-label text-fg-muted">October · all sites</span>
          <span className="rounded-sm border border-line px-1.5 py-0.5 text-xs font-medium text-fg-muted">
            Sample data
          </span>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[13px]">
          <StatusDot tone="done" />
          Payroll ready
        </span>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-6">
        <dl className="m-0 grid grid-cols-2 gap-2.5">
          {TILES.map((tile) => (
            <div
              key={tile.label}
              className={cn(
                "flex min-w-0 flex-col gap-1 rounded-lg p-3 sm:p-3.5",
                tile.emphasis ? "border-[1.5px] border-foreground" : "bg-surface",
              )}
            >
              <dt className={cn("text-[13px]", !tile.emphasis && "text-fg-muted")}>{tile.label}</dt>
              <dd className="m-0 font-display text-[20px] leading-tight font-bold tabular-nums sm:text-[25px] xl:text-[28px]">
                {tile.value}
              </dd>
            </div>
          ))}
        </dl>
        <table className="w-full border-collapse self-start text-sm">
          <caption className="sr-only">Margin by site</caption>
          <thead>
            <tr className="border-b border-line text-left">
              <th scope="col" className="py-2 type-label font-medium text-fg-muted">
                Site
              </th>
              <th scope="col" className="py-2 text-right type-label font-medium text-fg-muted">
                Margin
              </th>
            </tr>
          </thead>
          <tbody>
            {SITES.map((site, i) => (
              <tr key={site.name} className={cn(i < SITES.length - 1 && "border-b border-line")}>
                <td className="py-2.5">{site.name}</td>
                <td className="py-2.5 text-right font-semibold tabular-nums">{site.margin}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

/**
 * The hero panel shows two sites and ends in empty padding: the figures in front overlap only
 * that padding, never text (coordinator review of LP.1, 16 Dec 2026).
 */
const FLOATING_SITES = SITES.slice(0, 2);

function FloatingDashboard() {
  return (
    <figure
      aria-label="Sample dashboard with made-up figures"
      className="glass m-0 flex flex-col gap-[0.9em] rounded-xl p-[1.1em] pb-[7em] text-[length:clamp(8.5px,2.45cqw,14px)] leading-snug"
    >
      <div className="flex items-center justify-between gap-[0.8em]">
        <div className="flex min-w-0 items-center gap-[0.6em]">
          <span className="truncate font-display text-[0.86em] font-medium tracking-[0.06em] text-fg-muted uppercase">
            October · all sites
          </span>
          <span className="shrink-0 rounded-[4px] border border-line px-[0.4em] py-[0.1em] text-[0.82em] font-medium text-fg-muted">
            Sample data
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-[0.4em] text-[0.9em]">
          <StatusDot tone="done" className="size-[0.6em]" />
          Payroll ready
        </span>
      </div>
      <dl className="m-0 grid grid-cols-2 gap-[0.6em]">
        {TILES.map((tile) => (
          <div
            key={tile.label}
            className={cn(
              "flex min-w-0 flex-col gap-[0.15em] rounded-lg p-[0.7em]",
              tile.emphasis ? "border-[1.5px] border-foreground" : "bg-surface/80",
            )}
          >
            <dt className={cn("text-[0.9em]", !tile.emphasis && "text-fg-muted")}>{tile.label}</dt>
            <dd className="m-0 font-display text-[1.55em] leading-tight font-bold tabular-nums">
              {tile.value}
            </dd>
          </div>
        ))}
      </dl>
      <table className="w-full border-collapse text-[0.95em]">
        <caption className="sr-only">Margin by site</caption>
        <thead>
          <tr className="border-b border-line text-left">
            <th scope="col" className="py-[0.4em] font-medium text-fg-muted">
              Site
            </th>
            <th scope="col" className="py-[0.4em] text-right font-medium text-fg-muted">
              Margin
            </th>
          </tr>
        </thead>
        <tbody>
          {FLOATING_SITES.map((site, i) => (
            <tr
              key={site.name}
              className={cn(i < FLOATING_SITES.length - 1 && "border-b border-line")}
            >
              <td className="py-[0.45em]">{site.name}</td>
              <td className="py-[0.45em] text-right font-semibold tabular-nums">{site.margin}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
