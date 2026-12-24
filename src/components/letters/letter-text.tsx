import { letterBlocks } from "@/lib/letters";
import { cn } from "@/lib/utils";

/** A letter's text as the person reads it: the same words, in the same order, as its PDF (slice 2.2a). */
export function LetterText({ body, className }: { body: string; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-3 text-[15px] leading-relaxed break-words", className)}>
      {letterBlocks(body).map((b, i) =>
        b.type === "heading" ? (
          <h3 key={i} className="m-0 pt-2 font-display text-lg font-bold">
            {b.text}
          </h3>
        ) : b.type === "paragraph" ? (
          <p key={i} className="m-0 whitespace-pre-line">
            {b.text}
          </p>
        ) : (
          <ul key={i} className="m-0 flex list-disc flex-col gap-1.5 pl-5">
            {b.items.map((item, j) => (
              <li key={j}>{item}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
