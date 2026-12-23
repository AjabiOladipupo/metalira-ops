import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { HelpMarkdown } from "@/components/help/help-markdown";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import {
  HELP_INDUSTRY_LABELS,
  HELP_ROLE_LABELS,
  helpPage,
  isHelpIndustry,
  isHelpRole,
} from "@/lib/help/pages";

import { RouteGate } from "../../_shell/slots";

// A static title: a title built from the slug would await `params` ahead of the page's Suspense
// boundary, which Cache Components refuses (the production build served a blocking-prerender error).
export const metadata: Metadata = { title: "Help" };

/** One help page (slice 11.4): its text from content/help/, drawn by the safe reader. */
async function HelpArticle({ params }: { params: PageProps<"/app/help/[slug]">["params"] }) {
  const { slug } = await params;
  const page = helpPage("manager", slug);
  if (!page) notFound();
  const roles = page.roles.filter(isHelpRole).map((r) => HELP_ROLE_LABELS[r]);
  const industries = page.industries.includes("all")
    ? []
    : page.industries
        .filter(isHelpIndustry)
        .map((i) => HELP_INDUSTRY_LABELS[i])
        // "charity or NGO": only the first letter goes small.
        .map((l) => l.charAt(0).toLowerCase() + l.slice(1));
  const screens = page.screens.filter((s) => !s.includes("["));

  return (
    <>
      <PageHeader
        back={{ href: "/app/help", label: "help" }}
        title={page.title}
        description={page.summary}
      />
      <article className="flex flex-col gap-6" data-testid="help-article">
        <HelpMarkdown page={page} />
        <div className="flex max-w-2xl flex-col gap-3 border-t border-line pt-4 text-sm text-fg-muted">
          <p className="m-0">
            For {roles.length ? roles.join(", ") : "every role"}
            {industries.length ? `. Written for ${industries.join(", ")}` : ""}. Checked against the
            app on {page.updated}.
          </p>
          {screens.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {screens.slice(0, 3).map((s) => (
                <Button key={s} asChild variant="outline" className="h-11 rounded-lg">
                  <Link href={s}>Open this screen</Link>
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      </article>
    </>
  );
}

export default function Page(props: PageProps<"/app/help/[slug]">) {
  return (
    <RouteGate href="/app/help">
      <HelpArticle params={props.params} />
    </RouteGate>
  );
}
