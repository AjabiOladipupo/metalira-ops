import { Logo, LogoMark } from "@/components/logo";
import { cn } from "@/lib/utils";

import { Glyph, type GlyphName } from "./glyph";
import { COMPANY } from "./sample";

/**
 * The manager app's own frame for the landing's product picture (slice LP.4), after
 * src/components/shell/{app-sidebar,nav-links,top-bar}.tsx: same words, icons and order. It is a
 * picture: `inert`, so nothing in it takes focus or a click, and the panel says in words what the
 * screen shows. `data-nav` is lit by the frame's `data-section` (marketing.css).
 */
const MENU: readonly { section: string; label: string; icon: GlyphName }[] = [
  { section: "home", label: "Home", icon: "home" },
  { section: "chat", label: "Chat", icon: "chat" },
  { section: "rota", label: "Rota and attendance", icon: "calendar" },
  { section: "people", label: "People", icon: "people" },
  { section: "pay", label: "Pay staff", icon: "wallet" },
  { section: "billing", label: "Clients and billing", icon: "building" },
  { section: "money", label: "Money overview", icon: "trend" },
  { section: "settings", label: "Settings", icon: "settings" },
];

export function FrameSidebar() {
  return (
    <div
      inert
      className="hidden w-[212px] shrink-0 flex-col gap-4 border-r border-line px-2.5 py-4 lg:flex"
    >
      <span className="px-2.5 py-0.5">
        <Logo size={22} />
      </span>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {MENU.map((item) => (
          <li
            key={item.section}
            data-nav={item.section}
            className="flex items-center gap-2.5 rounded-md px-2.5 py-[7px] text-[13px] font-medium"
          >
            <Glyph name={item.icon} className="size-[17px]" />
            {item.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

const box = "flex h-9 items-center rounded-lg border border-line px-3 text-[13px] font-medium";

/** `who`: the initials of the person signed in; the owner by default. */
export function FrameTopBar({ who = "AO" }: { who?: string }) {
  return (
    <div
      inert
      className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 py-3 lg:px-7"
    >
      <span className={cn(box, "size-9 justify-center px-0 lg:hidden")}>
        <Glyph name="menu" />
      </span>
      <span className={cn(box, "min-w-0")}>
        <span className="truncate">{COMPANY}</span>
      </span>
      <span className={cn(box, "hidden gap-6 lg:flex")}>
        All sites <Glyph name="down" className="size-3.5" />
      </span>
      <span className="hidden h-9 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-lg bg-surface px-3 text-[13px] whitespace-nowrap text-fg-muted md:flex">
        <Glyph name="search" className="size-3.5" />
        Search workers, sites, invoices
      </span>
      <span className="ml-auto flex items-center gap-2.5 md:ml-0">
        <Glyph name="monitor" className="mx-1 hidden text-fg-muted min-[400px]:block" />
        <span className={cn(box, "relative size-9 justify-center px-0")}>
          <Glyph name="bell" />
          <span className="absolute -top-1.5 -right-1.5 grid size-[18px] place-items-center rounded-full bg-signal text-[10px] font-semibold text-background tabular-nums">
            6
          </span>
        </span>
        <span className="grid size-9 place-items-center rounded-full bg-foreground text-[12px] font-semibold text-background">
          {who}
        </span>
      </span>
    </div>
  );
}

/** One screen of the manager app in its own window, with the menu item it belongs to lit. */
export function AppWindow({
  section,
  menu = true,
  who,
  className,
  children,
}: {
  section: string;
  /** False leaves the menu out, for a window that runs off the page. */
  menu?: boolean;
  who?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div data-section={section} className={cn("product-frame", className)}>
      {menu ? <FrameSidebar /> : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <FrameTopBar who={who} />
        <div className="product-screen @container min-h-0 flex-1 overflow-hidden">{children}</div>
      </div>
    </div>
  );
}

/** The company's mark on its payslips and invoices, where no logo is uploaded. */
export function DocumentMark() {
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-foreground text-background">
      <LogoMark size={20} />
    </span>
  );
}
