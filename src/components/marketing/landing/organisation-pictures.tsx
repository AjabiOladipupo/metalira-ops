import { Status, StatusDot, type StatusTone } from "@/components/status";
import { cn } from "@/lib/utils";

import { Glyph } from "./glyph";

/**
 * One small, real piece of the app for each kind of organisation (slice LP.4), in the order of the
 * list on the page. Made-up people. As the big frame: pictures, `inert`, with a sentence each.
 */
function Piece({
  describe,
  children,
  className,
}: {
  describe: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <>
      <p className="sr-only">{describe}</p>
      <div className="organisation-piece grid min-h-[440px] items-center rounded-xl p-4 sm:p-10">
        <div
          inert
          className={cn(
            "flex w-full flex-col gap-4 rounded-xl border border-line bg-background p-4 text-[13px] shadow-[0_24px_48px_-32px_rgb(0_0_0/0.35)] sm:p-5",
            className,
          )}
        >
          {children}
        </div>
      </div>
    </>
  );
}

const title = "font-display text-[19px] leading-tight font-medium";
const label = "font-display text-[11px] font-medium tracking-[0.06em] uppercase text-fg-muted";
const button =
  "inline-flex h-10 items-center rounded-lg border px-4 text-[13px] font-medium whitespace-nowrap";

function Charity() {
  return (
    <Piece describe="A leave request from a programme officer: her line manager has approved it and HR decides next.">
      <div className="flex flex-col gap-0.5">
        <span className={label}>Annual leave · 5 days</span>
        <span className={title}>Bola Adeyemi</span>
        <span className="text-fg-muted">Programme officer · 7 to 11 Dec 2026</span>
      </div>
      <div className="flex flex-col">
        <span className="flex justify-between gap-3 border-t border-line py-3">
          <span className="font-medium">Line manager</span>
          <Status tone="done" className="text-[13px]">
            Approved · Hauwa Bello
          </Status>
        </span>
        <span className="flex justify-between gap-3 border-t border-line pt-3">
          <span className="font-medium">HR</span>
          <Status tone="action" className="text-[13px]">
            Yours to decide
          </Status>
        </span>
      </div>
      <p className="m-0 rounded-lg bg-surface px-3 py-2.5 text-fg-muted">
        Annual leave left: 14 days → 9 days
      </p>
      <span className="flex gap-2">
        <span className={cn(button, "border-foreground bg-foreground text-background")}>
          Approve
        </span>
        <span className={cn(button, "border-line")}>Decline</span>
      </span>
    </Piece>
  );
}

const SHOP = [
  ["Till morning", "08:00–14:00", "Sade A."],
  ["Till afternoon", "14:00–20:00", "Chinedu O."],
  ["Stock room", "08:00–17:00", ""],
  ["Door", "08:00–20:00", "Musa I."],
] as const;

function Shop() {
  return (
    <Piece describe="Thursday's rota at a shop's branch: three posts have someone and the stock room is uncovered.">
      <div className="flex items-end justify-between gap-3">
        <span className="flex flex-col gap-0.5">
          <span className={label}>Surulere branch</span>
          <span className={title}>Thursday 26 Nov</span>
        </span>
        <span className="flex items-center gap-2 font-semibold tabular-nums">
          <StatusDot tone="pending" />
          Required 4 · Scheduled 3
        </span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {SHOP.map(([post, hours, name]) => (
          <li key={post} className="grid grid-cols-[1fr_1fr] items-center gap-3">
            <span>
              <span className="block font-semibold">{post}</span>
              <span className="text-[12px] text-fg-muted tabular-nums">{hours}</span>
            </span>
            <span
              className={cn(
                "flex h-10 items-center rounded-[4px] px-3 font-medium",
                name ? "bg-surface" : "border-[1.5px] border-dashed border-foreground font-semibold",
              )}
            >
              {name || "Uncovered"}
            </span>
          </li>
        ))}
      </ul>
    </Piece>
  );
}

const FACTORY: readonly [string, string, string, StatusTone, string][] = [
  ["Emeka Nwosu", "Line 2 · Night", "10 h + 2 h overtime", "action", "Needs decision"],
  ["Ngozi Eze", "Packing · Day", "8 h", "done", "Approved"],
  ["Yusuf Lawal", "Boiler · Night", "10 h", "done", "Approved"],
  ["Grace Udo", "Packing · Day", "8 h", "done", "Approved"],
];

function Factory() {
  return (
    <Piece describe="A factory's timesheet days across the day and night shifts: one has overtime waiting for the line manager and three are approved.">
      <span className={title}>1 timesheet to decide</span>
      <ul className="m-0 list-none p-0">
        {FACTORY.map(([name, where, hours, tone, status]) => (
          <li
            key={name}
            className="flex justify-between gap-3 border-t border-line py-3 last:pb-0"
          >
            <span className="flex flex-col">
              <span className="font-semibold">{name}</span>
              <span className="text-fg-muted">{where}</span>
            </span>
            <span className="flex flex-col items-end">
              <span className="font-semibold tabular-nums">{hours}</span>
              <Status tone={tone} className="text-[13px]">
                {status}
              </Status>
            </span>
          </li>
        ))}
      </ul>
    </Piece>
  );
}

const PERSON = [
  ["Department", "Finance"],
  ["Line manager", "Funke Balogun"],
  ["Site", "Head office"],
  ["Employment type", "Permanent"],
  ["Start date", "1 Mar 2024"],
  ["Annual leave left", "11 days"],
] as const;

function Office() {
  return (
    <Piece describe="A staff record at an office: department, line manager, site, employment type, start date and the leave that is left.">
      <div className="flex items-center gap-3 border-b border-line pb-4">
        <span className="grid size-11 place-items-center rounded-full bg-foreground text-[14px] font-semibold text-background">
          TA
        </span>
        <span className="flex flex-col">
          <span className={title}>Tolu Akande</span>
          <span className="text-fg-muted">Accounts officer · EMP-0027</span>
        </span>
        <Status tone="done" className="ml-auto text-[13px]">
          Active
        </Status>
      </div>
      <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-4">
        {PERSON.map(([name, value]) => (
          <div key={name}>
            <dt className={label}>{name}</dt>
            <dd className="m-0 mt-1 text-[14px]">{value}</dd>
          </div>
        ))}
      </dl>
    </Piece>
  );
}

const COVER = [
  ["Apapa Warehouse", 16, 15, "2 min ago"],
  ["Lekki Estate", 14, 13, "Just now"],
  ["Ikeja Retail Park", 11, 10, "4 min ago"],
  ["Tin Can Yard", 8, 8, "6 min ago"],
] as const;

function Security() {
  return (
    <Piece describe="Client sites this morning: how many people each contract's rota needs now, how many are on site, and when each site last sent a clock-in.">
      <span className={title}>By site</span>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left [&>*]:pb-2.5 [&>*]:font-semibold">
            <th>Site</th>
            <th className="text-right">On the rota</th>
            <th className="text-right">On site</th>
            <th className="hidden pl-6 sm:table-cell">Last sync</th>
          </tr>
        </thead>
        <tbody>
          {COVER.map(([site, rota, present, sync]) => (
            <tr key={site} className="[&>*]:border-t [&>*]:border-line [&>*]:py-3">
              <td className="font-semibold">{site}</td>
              <td className="text-right tabular-nums">{rota}</td>
              <td className={cn("text-right tabular-nums", present < rota && "font-semibold")}>
                {present}
              </td>
              <td className="hidden pl-6 text-fg-muted sm:table-cell">{sync}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Piece>
  );
}

const MAPPING = [
  ["Department", "Field sales"],
  ["Line manager", "Kelechi Obi"],
  ["Site", "Ikeja Retail Park · Marina Retail"],
] as const;

function Staffing() {
  return (
    <Piece describe="Mapping one person: her department, her line manager and the client's site she works at.">
      <div className="flex flex-col gap-0.5">
        <span className={label}>Mapping</span>
        <span className={title}>Amina Yusuf</span>
        <span className="text-fg-muted">Merchandiser · PGS-0058</span>
      </div>
      {MAPPING.map(([name, value]) => (
        <span key={name} className="flex flex-col gap-1.5 font-medium">
          {name}
          <span className="flex h-10 items-center justify-between rounded-lg border border-line px-3 text-[14px] font-normal">
            {value}
            <Glyph name="down" className="size-3.5" />
          </span>
        </span>
      ))}
    </Piece>
  );
}

export const ORGANISATION_PICTURES = [
  <Charity key="charity" />,
  <Shop key="shop" />,
  <Factory key="factory" />,
  <Office key="office" />,
  <Security key="security" />,
  <Staffing key="staffing" />,
] as const;
