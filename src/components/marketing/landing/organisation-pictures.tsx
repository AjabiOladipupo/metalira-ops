import Image, { type StaticImageData } from "next/image";

import { Status, StatusDot } from "@/components/status";
import { cn } from "@/lib/utils";

import cleaning from "./photos/cleaning.jpg";
import construction from "./photos/construction.jpg";
import warehouse from "./photos/warehouse.jpg";

/**
 * One picture for each kind of organisation (slice LP.4), in the order of the list on the page: a
 * photograph where the owner gave one that fits (23 Dec 2026), else a small, real piece of the app
 * with made-up people. The pieces are `inert`, with a sentence each, as the big frame. A photograph
 * is never captioned as a customer.
 */
function Photo({ src, alt }: { src: StaticImageData; alt: string }) {
  return (
    <Image
      src={src}
      alt={alt}
      placeholder="blur"
      sizes="(min-width: 1024px) 560px, calc(100vw - 32px)"
      className="h-auto w-full rounded-xl"
    />
  );
}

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

export const ORGANISATION_PICTURES = [
  <Charity key="charity" />,
  <Shop key="shop" />,
  <Photo
    key="factory"
    src={warehouse}
    alt="A warehouse worker scans a shelf label while a forklift moves a pallet behind her."
  />,
  <Office key="office" />,
  <Photo
    key="security"
    src={cleaning}
    alt="Two cleaners at work in a bright office lobby, one with a floor machine, one wiping a rail."
  />,
  <Photo
    key="staffing"
    src={construction}
    alt="Three people in hard hats look over a drawing on a building site."
  />,
] as const;
