import Link from "next/link";

import { BackLink } from "@/components/back-link";
import { LiraAvatar } from "@/components/lira-avatar";
import { cn } from "@/lib/utils";

import { Glyph } from "./landing/glyph";
import { LIRA, LIRA_FOR_ROLE, type LiraRole } from "./lira";
import { Container, CtaLink } from "./primitives";
import type { Role } from "./roles";

/**
 * What the role pages (/for/*, slice LP.5) share: the headline in two tones, its buttons, a
 * problem beside its outcome, Lira's line and the closing. Everything between them differs: each
 * page is laid out in src/components/marketing/role-pages/ around the one thing that reader cares about.
 */

export function RoleHeadline({ role, className }: { role: Role; className?: string }) {
  const [before = "", after = ""] = role.headline.split(role.accent);
  return (
    <div className={className}>
      <BackLink href="/" label="home" className="mb-2 -ml-3" />
      <h1 id="role-title" className="type-role m-0">
        {before}
        <span className="text-signal">{role.accent}</span>
        {after}
      </h1>
    </div>
  );
}

export function RoleLead({ role, className }: { role: Role; className?: string }) {
  return (
    <p className={cn("m-0 text-[17px] leading-[1.6] text-pretty text-fg-muted sm:text-[19px]", className)}>
      {role.subline}
    </p>
  );
}

export function RoleButtons({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-wrap gap-3", className)}>
      <CtaLink href="/sign-up">Start setup</CtaLink>
      <CtaLink href="/#how-it-works" variant="outline">
        How it works
      </CtaLink>
    </div>
  );
}

/** One of a role's three: how it is today, then how it is with the app. */
export function Change({
  block,
  className,
}: {
  block: Role["blocks"][number];
  className?: string;
}) {
  return (
    <div data-testid="role-change" className={className}>
      <p className="m-0 max-w-[520px] text-[16px] leading-[1.55] text-fg-muted">
        <span className="sr-only">Today: </span>
        {block.problem}
      </p>
      <h3 className="m-0 mt-3 max-w-[560px] font-display text-[22px] leading-[1.25] font-medium tracking-[-0.015em] text-pretty lg:text-[26px]">
        <span className="sr-only">With Metalira Ops: </span>
        {block.outcome}
      </h3>
    </div>
  );
}

/** What Lira does for this role, in one line across the page. Workers have none. */
export function LiraLine({ role, dark = false }: { role: LiraRole; dark?: boolean }) {
  return (
    <aside
      aria-labelledby="lira-title"
      data-testid="lira-card"
      className={cn(dark ? "dark lira-band text-foreground" : "border-t border-line")}
    >
      <Container
        className={cn(
          "flex flex-col gap-5 lg:flex-row lg:items-center lg:gap-10",
          dark ? "py-14 lg:py-20" : "py-10 lg:py-14",
        )}
      >
        <span className="light size-14 shrink-0 overflow-hidden rounded-full border border-line bg-background text-foreground">
          <LiraAvatar size={56} className="size-full" />
        </span>
        <div className="flex flex-1 flex-col gap-1.5">
          <h2 id="lira-title" className="m-0 text-[15px] font-semibold">
            Lira, your operations assistant.{" "}
            <span className="font-medium text-signal">{LIRA.status}</span>
          </h2>
          <p
            className={cn(
              "m-0 max-w-[760px] font-display leading-[1.35] font-medium tracking-[-0.01em]",
              dark ? "text-[21px] lg:text-[26px]" : "text-[19px] lg:text-[21px]",
            )}
          >
            {LIRA_FOR_ROLE[role]}
          </p>
        </div>
        <Link
          href="/#lira"
          className="group inline-flex min-h-11 shrink-0 items-center gap-2 self-start text-[15px] font-medium text-foreground no-underline hover:text-signal lg:self-center"
        >
          Meet Lira
          <Glyph
            name="arrow"
            className="text-signal transition-transform group-hover:translate-x-1 motion-reduce:transition-none"
          />
        </Link>
      </Container>
    </aside>
  );
}

/** The end of a role page: what you do in the app, beside the last word. */
export function RoleClose({ role, children }: { role: Role; children?: React.ReactNode }) {
  return (
    <section aria-labelledby="role-cta" className="border-t border-line">
      <Container className="grid gap-12 py-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)] lg:gap-20 lg:py-28">
        <div className="flex flex-col items-start gap-8">
          {children ?? (
            <>
              <h2 id="role-cta" className="type-section m-0 max-w-[600px]">
                {role.cta ?? "Bring last month's staff list. Leave with your first payroll."}
              </h2>
              <CtaLink href="/sign-up">Start setup</CtaLink>
            </>
          )}
        </div>
        <div>
          <h2 className="m-0 text-[15px] font-semibold">What you do in Metalira Ops</h2>
          <ul className="m-0 mt-3 list-none p-0">
            {role.tasks.map((task) => (
              <li
                key={task}
                className="flex items-start gap-3 border-t border-line py-3 text-[16px] leading-normal first:border-t-0"
              >
                <Glyph name="check" className="mt-1 text-signal" />
                {task}
              </li>
            ))}
          </ul>
        </div>
      </Container>
    </section>
  );
}
