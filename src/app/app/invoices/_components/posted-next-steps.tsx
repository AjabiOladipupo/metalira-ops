import Link from "next/link";

import { Button } from "@/components/ui/button";
import type { PostedInvoiceNext } from "@/lib/billing/chain";

/**
 * What follows a posted invoice (slice 11.10): whether the email went, a button to the Send
 * section when it hasn't, and the plain line about the bank statement. It states only what is
 * recorded: never that the client has the invoice or has paid. Shown while something is owing.
 */
export function PostedNextSteps({ next }: { next: PostedInvoiceNext }) {
  if (!next.sendText && !next.send && !next.statement) return null;
  return (
    <section
      aria-labelledby="next-steps-heading"
      data-testid="posted-next-steps"
      className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4"
    >
      <h2 id="next-steps-heading" className="m-0 type-h3">
        What comes next
      </h2>
      {next.sendText ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="m-0 text-sm" data-testid="next-send-text">
            {next.sendText}
          </p>
          {next.send ? (
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href={next.send.href} data-testid="next-send">
                {next.send.label}
              </Link>
            </Button>
          ) : null}
        </div>
      ) : null}
      {next.statement ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="m-0 text-sm" data-testid="next-statement-text">
            {next.statement.text}
          </p>
          <Button asChild variant="outline" className="h-11 rounded-lg px-5">
            <Link href={next.statement.href} data-testid="next-statement">
              {next.statement.label}
            </Link>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
