import Link from "next/link";

import type { ChainStep } from "@/lib/billing/chain";
import { cn } from "@/lib/utils";

/**
 * The business chain (slice 11.10): Clients, Ready to bill, Invoices, Money in, each with how
 * many things wait in it. Server-safe (no hooks, no URL reads): the page decides the steps
 * (`buildChain`) and passes them in. A step with no number shows only its name. At 390px the row
 * scrolls sideways inside itself, like the section tabs, so the page never does.
 */
export function ChainSteps({ steps }: { steps: ChainStep[] }) {
  if (steps.length < 2) return null;
  return (
    <nav
      aria-label="From client to payment"
      data-testid="chain-steps"
      className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:px-0"
    >
      <ol className="m-0 flex w-max min-w-full list-none gap-2 p-0">
        {steps.map((step, i) => (
          <li key={step.key} className="flex min-w-[9.5rem] flex-1 items-stretch gap-2">
            <Link
              href={step.href}
              aria-current={step.state === "current" ? "step" : undefined}
              data-testid={`chain-${step.key}`}
              data-state={step.state}
              className={cn(
                "flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-lg border px-3 py-2 no-underline",
                step.state === "current"
                  ? "border-foreground bg-surface text-foreground"
                  : "border-line text-fg-muted hover:text-foreground",
              )}
            >
              <span className="text-[13px] font-semibold whitespace-nowrap text-foreground">
                {i + 1}. {step.label}
              </span>
              {step.count !== null ? (
                <span className="text-xs" data-testid={`chain-${step.key}-count`}>
                  <span className="font-semibold text-foreground tabular-nums">
                    {step.count.toLocaleString("en-NG")}
                  </span>{" "}
                  {step.hint}
                </span>
              ) : null}
            </Link>
          </li>
        ))}
      </ol>
    </nav>
  );
}
