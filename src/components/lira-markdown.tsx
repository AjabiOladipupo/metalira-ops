import { useMemo, type ReactNode } from "react";

import { parseLiraMarkdown, type LiraInline } from "@/lib/lira-markdown";

/**
 * Lira's answer as readable text (slice L2.R, owner decision A): paragraphs, bullet and numbered
 * lists, headings, bold and simple tables, from the safe reader in src/lib/lira-markdown.ts.
 * Every node is a React element with text children: no HTML string is ever injected, no image
 * is ever loaded, and a link in the text is drawn only when it is exactly one of the screens the
 * server sent with the answer (`links`), with no query string (`renderLink` lets the panel use
 * Next's `Link`); any other link shows as its label. The parse is memoised per text. Tables scroll sideways inside the answer on a phone, so the
 * page never does.
 */

export type LinkRenderer = (link: { href: string; text: string; key: string }) => ReactNode;

const defaultLink: LinkRenderer = ({ href, text, key }) => (
  <a key={key} href={href} className="font-medium text-signal underline-offset-2 hover:underline">
    {text}
  </a>
);

function inline(
  nodes: readonly LiraInline[],
  renderLink: LinkRenderer,
  prefix: string,
): ReactNode[] {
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
        return renderLink({ href: node.href, text: node.text, key });
    }
  });
}

const NONE: readonly string[] = [];

export function LiraMarkdown({
  text,
  links = NONE,
  renderLink = defaultLink,
}: {
  text: string;
  /** The `/app/` paths the server sent with this answer: the only links drawn in the text. */
  links?: readonly string[];
  renderLink?: LinkRenderer;
}) {
  const linkKey = links.join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `linkKey` stands for `links`.
  const blocks = useMemo(() => parseLiraMarkdown(text, links), [text, linkKey]);
  return (
    <div className="flex min-w-0 flex-col gap-2 text-[15px] leading-relaxed break-words">
      {blocks.map((block, b) => {
        const key = `b${b}`;
        switch (block.type) {
          case "paragraph":
            return (
              <p key={key} className="m-0">
                {block.lines.map((line, l) => (
                  <span key={`${key}-${l}`}>
                    {l > 0 ? <br /> : null}
                    {inline(line, renderLink, `${key}-${l}`)}
                  </span>
                ))}
              </p>
            );
          case "heading":
            return (
              <p key={key} className="m-0 font-semibold">
                {inline(block.content, renderLink, key)}
              </p>
            );
          case "bullets":
            return (
              <ul key={key} className="m-0 flex list-disc flex-col gap-1 pl-5">
                {block.items.map((item, n) => (
                  <li key={`${key}-${n}`}>{inline(item, renderLink, `${key}-${n}`)}</li>
                ))}
              </ul>
            );
          case "numbered":
            return (
              <ol
                key={key}
                start={block.start}
                className="m-0 flex list-decimal flex-col gap-1 pl-6 tabular-nums"
              >
                {block.items.map((item, n) => (
                  <li key={`${key}-${n}`}>{inline(item, renderLink, `${key}-${n}`)}</li>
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
                          {inline(cell, renderLink, `${key}-h${c}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={`${key}-r${r}`} className="border-t border-line">
                        {row.map((cell, c) => (
                          <td
                            key={`${key}-r${r}-${c}`}
                            className="px-2.5 py-1.5 align-top tabular-nums"
                          >
                            {inline(cell, renderLink, `${key}-r${r}-${c}`)}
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
