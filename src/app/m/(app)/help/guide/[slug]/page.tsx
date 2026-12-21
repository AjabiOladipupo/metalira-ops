import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { HelpMarkdown } from "@/components/help/help-markdown";
import { helpPage, HELP_PAGES } from "@/lib/help/pages";

import { WorkerTopBar } from "../../../../_components/worker-top-bar";

export function generateStaticParams() {
  return HELP_PAGES.filter((p) => p.audience === "worker").map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: PageProps<"/m/help/guide/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const page = helpPage("worker", slug);
  return { title: page ? page.title : "Help" };
}

/**
 * A worker guide (slice 11.4): short steps from content/help/ for the worker app. It holds no
 * company data and doesn't need Lira, so it reads the same whether worker Lira is on or off.
 */
export default async function Page({ params }: PageProps<"/m/help/guide/[slug]">) {
  const { slug } = await params;
  const page = helpPage("worker", slug);
  if (!page) notFound();
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/help", label: "help" }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">{page.title}</h1>
        </WorkerTopBar>
      </div>
      <div className="px-4 pt-2 pb-6" data-testid="help-article">
        <p className="m-0 mb-4 text-sm text-fg-muted">{page.summary}</p>
        <HelpMarkdown page={page} />
      </div>
    </main>
  );
}
