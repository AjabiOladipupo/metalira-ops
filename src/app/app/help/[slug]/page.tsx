import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { HelpMarkdown } from "@/components/help/help-markdown";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import {
  HELP_INDUSTRY_LABELS,
  HELP_PAGES,
  HELP_ROLE_LABELS,
  helpPage,
  isHelpIndustry,
  isHelpRole,
} from "@/lib/help/pages";

import { RouteGate } from "../../_shell/slots";

export function generateStaticParams() {
  return HELP_PAGES.filter((p) => p.audience === "manager").map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: PageProps<"/app/help/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const page = helpPage("manager", slug);
  return { title: page ? `${page.title} · Help` : "Help" };
}

/** One help page (slice 11.4): its text from content/help/, drawn by the safe reader. */
export default async function Page({ params }: PageProps<"/app/help/[slug]">) {
  const { slug } = await params;
  const page = helpPage("manager", slug);
  if (!page) notFound();
  const roles = page.roles.filter(isHelpRole).map((r) => HELP_ROLE_LABELS[r]);
  const industries = page.industries.includes("all")
    ? []
    : page.industries.filter(isHelpIndustry).map((i) => HELP_INDUSTRY_LABELS[i]);
  const screens = page.screens.filter((s) => !s.includes("["));

  return (
    <RouteGate href="/app/help">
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
            {industries.length ? `. Written for ${industries.join(", ").toLowerCase()}` : ""}.
            Checked against the app on {page.updated}.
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
    </RouteGate>
  );
}
