import type { ReactNode } from "react";

import { parseLegalMarkdown, type LegalBlock } from "@/lib/legal/markdown";
import type { LiraInline } from "@/lib/lira-markdown";

/**
 * A legal document's text (slice 9.3) as plain React elements: headings, paragraphs, lists and
 * tables from src/lib/legal/markdown.ts. No HTML is injected. Tables scroll sideways on a phone,
 * so the page never does.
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
          <a key={key} href={node.href} className="text-signal underline-offset-2 hover:underline">
            {node.text}
          </a>
        );
    }
  });
}

function Block({ block, id }: { block: LegalBlock; id: string }) {
  switch (block.type) {
    case "heading":
      if (block.level === 1) {
        return <h1 className="m-0 type-h1">{inline(block.content, id)}</h1>;
      }
      if (block.level === 2) {
        return <h2 className="m-0 mt-4 type-h2">{inline(block.content, id)}</h2>;
      }
      return <h3 className="m-0 mt-2 text-base font-semibold">{inline(block.content, id)}</h3>;
    case "paragraph":
      return <p className="m-0">{inline(block.content, id)}</p>;
    case "bullets":
      return (
        <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5">
          {block.items.map((item, n) => (
            <li key={`${id}-${n}`}>{inline(item, `${id}-${n}`)}</li>
          ))}
        </ul>
      );
    case "numbered":
      return (
        <ol start={block.start} className="m-0 flex list-decimal flex-col gap-1.5 pl-6">
          {block.items.map((item, n) => (
            <li key={`${id}-${n}`}>{inline(item, `${id}-${n}`)}</li>
          ))}
        </ol>
      );
    case "table":
      return (
        <div className="max-w-full overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[560px] border-collapse text-sm">
            <thead className="bg-surface">
              <tr>
                {block.head.map((cell, c) => (
                  <th key={`${id}-h${c}`} scope="col" className="px-3 py-2 text-left font-semibold">
                    {inline(cell, `${id}-h${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={`${id}-r${r}`} className="border-t border-line align-top">
                  {row.map((cell, c) => (
                    <td key={`${id}-r${r}c${c}`} className="px-3 py-2">
                      {inline(cell, `${id}-r${r}c${c}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

export function LegalDocumentText({
  text,
  skipTitle = false,
}: {
  text: string;
  skipTitle?: boolean;
}) {
  const blocks = parseLegalMarkdown(text);
  const shown =
    skipTitle && blocks[0]?.type === "heading" && blocks[0].level === 1 ? blocks.slice(1) : blocks;
  return (
    <div className="flex min-w-0 flex-col gap-3 text-[15px] leading-relaxed break-words">
      {shown.map((block, b) => (
        <Block key={`b${b}`} block={block} id={`b${b}`} />
      ))}
    </div>
  );
}
