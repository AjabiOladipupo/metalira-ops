import Link from "next/link";
import type { ReactNode } from "react";

import { allowedHelpLinks, isSafeHelpHref } from "@/lib/help/pages";
import type { HelpPage } from "@/lib/help/types";
import { parseLiraMarkdown, type LiraInline } from "@/lib/lira-markdown";

/**
 * A help page's text (slice 11.4), from Lira's safe reader (src/lib/lira-markdown.ts): paragraphs,
 * lists, `##` headings, bold, code and simple tables, as React elements with text children. No
 * HTML is ever injected and no image is ever loaded. A link is drawn only when its target is one
 * of the app's own paths (`isSafeHelpHref`: `/app/` or `/m/` for a manager page, `/m/` for a
 * worker page, no query, no host); anything else shows as its label.
 */

function inline(nodes: readonly LiraInline[], prefix: string): ReactNode[] {
  return nodes.map((node, i) => {
    const key = `${prefix}-${i}`;
    switch (node.type) {
      case "text":
        return <span key={key}>{node.text}</span>;
      case "strong":
        return (
          <strong key={key} className="font-semibold">
            {node.text}
          </strong>
        );
      case "code":
        return (
          <code key={key} className="rounded bg-surface px-1 font-mono text-[13px]">
            {node.text}
          </code>
        );
      case "link":
        return (
          <Link
            key={key}
            href={node.href}
            className="font-medium text-signal underline-offset-2 hover:underline"
          >
            {node.text}
          </Link>
        );
    }
  });
}

export function HelpMarkdown({ page }: { page: HelpPage }) {
  const audience = page.audience === "worker" ? "worker" : "manager";
  const blocks = parseLiraMarkdown(page.body, allowedHelpLinks(page), (href) =>
    isSafeHelpHref(audience, href),
  );
  return (
    <div className="flex max-w-2xl min-w-0 flex-col gap-3 text-[15px] leading-relaxed break-words">
      {blocks.map((block, b) => {
        const key = `b${b}`;
        switch (block.type) {
          case "paragraph":
            return (
              <p key={key} className="m-0">
                {block.lines.map((line, l) => (
                  <span key={`${key}-${l}`}>
                    {l > 0 ? <br /> : null}
                    {inline(line, `${key}-${l}`)}
                  </span>
                ))}
              </p>
            );
          case "heading":
            return (
              <h2 key={key} className="m-0 mt-3 type-h3">
                {inline(block.content, key)}
              </h2>
            );
          case "bullets":
            return (
              <ul key={key} className="m-0 flex list-disc flex-col gap-1.5 pl-5">
                {block.items.map((item, n) => (
                  <li key={`${key}-${n}`}>{inline(item, `${key}-${n}`)}</li>
                ))}
              </ul>
            );
          case "numbered":
            return (
              <ol
                key={key}
                start={block.start}
                className="m-0 flex list-decimal flex-col gap-1.5 pl-6 tabular-nums"
              >
                {block.items.map((item, n) => (
                  <li key={`${key}-${n}`}>{inline(item, `${key}-${n}`)}</li>
                ))}
              </ol>
            );
          case "table":
            return (
              <div key={key} className="max-w-full overflow-x-auto rounded-lg border border-line">
                <table className="w-full border-collapse text-sm">
                  <thead className="bg-surface">
                    <tr>
                      {block.head.map((cell, c) => (
                        <th
                          key={`${key}-h${c}`}
                          scope="col"
                          className="px-2.5 py-1.5 text-left font-semibold whitespace-nowrap"
                        >
                          {inline(cell, `${key}-h${c}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={`${key}-r${r}`} className="border-t border-line">
                        {row.map((cell, c) => (
                          <td key={`${key}-r${r}-${c}`} className="px-2.5 py-1.5 align-top">
                            {inline(cell, `${key}-r${r}-${c}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}
