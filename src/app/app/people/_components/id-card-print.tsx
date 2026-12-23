"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import { FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSay } from "@/components/words";
import {
  CARDS_A_FILE,
  CARDS_A_SHEET,
  noPictureText,
  printFiles,
  type IdCardState,
  type PrintLayout,
} from "@/lib/id-cards";
import type { PrintPerson } from "@/server/people/id-card-print";

const LOST = "The file couldn't be made. Check your connection and try again.";
const cards = (n: number) => `${n.toLocaleString("en-NG")} ${n === 1 ? "card" : "cards"}`;

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Asks the server for one file and saves it. */
async function download(cardIds: readonly string[], layout: PrintLayout, name: string) {
  let response: Response;
  try {
    response = await fetch("/app/people/id-cards/print/file", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cardIds, layout }),
    });
    if (!response.ok) return { ok: false as const, message: (await response.text()) || LOST };
    save(await response.blob(), name);
  } catch {
    return { ok: false as const, message: LOST };
  }
  return {
    ok: true as const,
    left: Number(response.headers.get("x-cards-left") ?? "0"),
    noPicture: JSON.parse(
      decodeURIComponent(response.headers.get("x-cards-no-picture") ?? "[]"),
    ) as string[],
    noPictureMore: Number(response.headers.get("x-cards-no-picture-more") ?? "0"),
  };
}

/** A lost file is a stack of working cards. */
function KeepSafe() {
  return (
    <p className="m-0 text-sm text-fg-muted" data-testid="print-keep-safe">
      This file holds working cards. Send it only to your printer and delete it afterwards.
    </p>
  );
}

function LayoutChoice({
  value,
  onChange,
}: {
  value: PrintLayout;
  onChange: (layout: PrintLayout) => void;
}) {
  return (
    <fieldset className="m-0 flex flex-col gap-1 border-0 p-0 text-sm">
      <legend className="mb-1 p-0 text-[13px] font-medium">How will you print?</legend>
      {(
        [
          [
            "card",
            "Card size, for a card printer or a print shop",
            "54 x 85.6 mm. The front and the back are separate pages.",
          ],
          [
            "a4",
            "A4 sheets, to print and cut yourself",
            `${CARDS_A_SHEET} cards a sheet, with cut marks. Print on both sides, turning on the long edge, at 100% size.`,
          ],
        ] as const
      ).map(([layout, title, detail]) => (
        <label key={layout} className="flex min-h-11 items-start gap-3 py-1">
          <input
            data-kept
            type="radio"
            name="layout"
            value={layout}
            checked={value === layout}
            onChange={() => onChange(layout)}
            className="mt-0.5 size-5 shrink-0 accent-foreground"
          />
          <span className="flex flex-col">
            <span className="font-medium">{title}</span>
            <span className="text-fg-muted">{detail}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** One person's card, from their page. */
export function PrintOneCard({ cardId }: { cardId: string }) {
  const [layout, setLayout] = useState<PrintLayout>("card");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  return (
    <details data-testid="print-id-card">
      <summary className="flex min-h-11 w-fit cursor-pointer items-center text-sm font-medium underline underline-offset-4">
        Print this card
      </summary>
      <div className="flex max-w-xl flex-col gap-3 pt-1">
        <LayoutChoice value={layout} onChange={setLayout} />
        <KeepSafe />
        <FormAlert message={problem} />
        <Button
          type="button"
          className="h-11 self-start rounded-lg px-5"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const answer = await download([cardId], layout, "id-card.pdf");
            setProblem(answer.ok ? "" : answer.message);
            setBusy(false);
          }}
        >
          {busy ? "Making the file…" : "Download PDF"}
        </Button>
      </div>
    </details>
  );
}

/** Why there is no card, after "1" and after more. */
const WHY: Record<Exclude<IdCardState, "card">, [string, string]> = {
  ready: [
    "is ready: check the picture and make the card",
    "are ready: check each picture and make the cards",
  ],
  notice: ["hasn't read the notice", "haven't read the notice"],
  no_picture: ["has no picture", "have no picture"],
  no_job_title: ["has no job title", "have no job title"],
};

type Who = "everyone" | "department" | "site" | "people";
const SHOWN = 100;

interface Choice {
  value: string;
  label: string;
}

/** Chooses who to print, says who has no card and why, and downloads every file. */
export function PrintManyCards({
  people,
  departments,
  sites,
}: {
  people: PrintPerson[];
  departments: Choice[];
  sites: Choice[];
}) {
  const say = useSay();
  const [who, setWho] = useState<Who>("everyone");
  const [department, setDepartment] = useState("");
  const [site, setSite] = useState("");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const [layout, setLayout] = useState<PrintLayout>("card");
  const [busy, setBusy] = useState<number | null>(null);
  const [done, setDone] = useState<ReadonlySet<number>>(new Set());
  const [problem, setProblem] = useState("");
  const [left, setLeft] = useState(0);
  const [noPicture, setNoPicture] = useState<readonly string[]>([]);
  const [noPictureMore, setNoPictureMore] = useState(0);

  const chosen = useMemo(() => {
    if (who === "everyone") return people;
    if (who === "department") return people.filter((p) => p.departments.includes(department));
    if (who === "site") return people.filter((p) => p.sites.includes(site));
    return people.filter((p) => ticked.has(p.workerId));
  }, [who, department, site, ticked, people]);
  const files = useMemo(() => printFiles(chosen.flatMap((p) => p.cardId ?? [])), [chosen]);
  const total = files.reduce((n, f) => n + f.length, 0);
  const missing = (Object.keys(WHY) as (keyof typeof WHY)[])
    .map((state) => ({ state, n: chosen.filter((p) => !p.cardId && p.state === state).length }))
    .filter((m) => m.n > 0);
  const missingCount = missing.reduce((n, m) => n + m.n, 0);

  const words = search.trim().toLowerCase();
  const found = people.filter(
    (p) => p.name.toLowerCase().includes(words) || p.staffId.toLowerCase().includes(words),
  );

  /** A change to the choice starts the files again. */
  function change(run: () => void) {
    run();
    setDone(new Set());
    setProblem("");
    setLeft(0);
    setNoPicture([]);
    setNoPictureMore(0);
  }

  async function get(which: readonly number[]) {
    setProblem("");
    for (const i of which) {
      setBusy(i);
      const answer = await download(
        files[i]!,
        layout,
        files.length === 1 ? "id-cards.pdf" : `id-cards-${i + 1}-of-${files.length}.pdf`,
      );
      if (!answer.ok) {
        setProblem(files.length === 1 ? answer.message : `File ${i + 1}: ${answer.message}`);
        break;
      }
      setDone((before) => new Set(before).add(i));
      setLeft((n) => n + answer.left);
      setNoPicture((before) => [...new Set([...before, ...answer.noPicture])]);
      setNoPictureMore((n) => n + answer.noPictureMore);
    }
    setBusy(null);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6" data-testid="print-id-cards">
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0 text-sm" disabled={busy !== null}>
        <legend className="mb-1 p-0 text-[13px] font-medium">Whose cards?</legend>
        {(
          [
            ["everyone", "Everyone"],
            ["department", "A department"],
            ["site", say("{A site or office}")],
            ["people", "People I tick"],
          ] as const
        ).map(([value, text]) => (
          <label key={value} className="flex min-h-11 items-center gap-3">
            <input
              data-kept
              type="radio"
              name="who"
              value={value}
              checked={who === value}
              onChange={() => change(() => setWho(value))}
              className="size-5 accent-foreground"
            />
            {text}
          </label>
        ))}
        {who === "department" ? (
          <SelectField
            label="Department"
            placeholder="Choose a department"
            options={departments}
            value={department}
            onChange={(e) => change(() => setDepartment(e.target.value))}
            className="max-w-md"
          />
        ) : null}
        {who === "site" ? (
          <SelectField
            label={say("{Site or office}")}
            placeholder={say("Choose {a site or office}")}
            options={sites}
            value={site}
            onChange={(e) => change(() => setSite(e.target.value))}
            className="max-w-md"
          />
        ) : null}
        {who === "people" ? (
          <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
            <Input
              aria-label="Find by name or staff ID"
              placeholder="Name or staff ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-11 rounded-lg"
            />
            <ul className="m-0 flex max-h-80 list-none flex-col overflow-y-auto p-0">
              {found.slice(0, SHOWN).map((p) => (
                <li key={p.workerId}>
                  <label className="flex min-h-11 items-center gap-3 has-disabled:text-fg-muted">
                    <input
                      data-kept
                      type="checkbox"
                      checked={ticked.has(p.workerId)}
                      disabled={!p.cardId}
                      onChange={(e) =>
                        change(() => {
                          const next = new Set(ticked);
                          if (e.target.checked) next.add(p.workerId);
                          else next.delete(p.workerId);
                          setTicked(next);
                        })
                      }
                      className="size-5 shrink-0 accent-foreground"
                    />
                    <span className="min-w-0 break-words">
                      {p.name} · {p.staffId}
                      {p.cardId ? "" : " · no card"}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="m-0 text-fg-muted">
              {ticked.size} ticked.
              {found.length > SHOWN ? ` The first ${SHOWN} are shown. Search to find others.` : ""}
            </p>
          </div>
        ) : null}
      </fieldset>

      <LayoutChoice value={layout} onChange={(next) => change(() => setLayout(next))} />

      <section className="flex flex-col gap-3" aria-label="What you get">
        <p className="m-0 text-[15px] font-semibold" data-testid="print-count">
          {total === 0
            ? "No cards to print yet"
            : `${cards(total)} in ${files.length} ${files.length === 1 ? "file" : "files"}`}
        </p>
        {missing.length > 0 ? (
          <div className="flex flex-col gap-1 text-sm" data-testid="print-missing">
            <p className="m-0">
              {missingCount === 1
                ? "1 of these people has no card, so they aren't"
                : `${missingCount.toLocaleString("en-NG")} of these people have no card, so they aren't`}{" "}
              in the {files.length > 1 ? "files" : "file"}:
            </p>
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
              {missing.map((m) => (
                <li key={m.state}>
                  {m.n.toLocaleString("en-NG")} {WHY[m.state][m.n === 1 ? 0 : 1]}
                </li>
              ))}
            </ul>
            <Link href="/app/people/id-cards" className="w-fit py-2">
              Make the missing cards
            </Link>
          </div>
        ) : null}
        {total > 0 ? <KeepSafe /> : null}
        <FormAlert message={problem} />
        {files.length > 1 ? (
          <ol className="m-0 flex list-none flex-col p-0 text-sm" data-testid="print-files">
            {files.map((file, i) => (
              <li
                key={i}
                className="flex min-h-14 items-center justify-between gap-3 border-t border-line first:border-t-0"
              >
                <span>
                  File {i + 1}: {cards(file.length)}
                  {done.has(i) ? <span className="text-fg-muted"> · downloaded</span> : null}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 rounded-lg px-4"
                  disabled={busy !== null}
                  aria-label={`Download file ${i + 1}`}
                  onClick={() => get([i])}
                >
                  {busy === i ? "Making…" : "Download"}
                </Button>
              </li>
            ))}
          </ol>
        ) : null}
        <Button
          type="button"
          className="h-11 self-start rounded-lg px-5"
          disabled={busy !== null || total === 0}
          onClick={() => get(files.map((_, i) => i))}
        >
          {busy !== null
            ? files.length > 1
              ? `Making file ${busy + 1} of ${files.length}…`
              : "Making the file…"
            : files.length > 1
              ? `Download all ${files.length} files`
              : "Download PDF"}
        </Button>
        <p role="status" className="m-0 text-sm empty:hidden">
          {busy === null && files.length > 0 && done.size === files.length
            ? left > 0
              ? `Downloaded. ${cards(left)} couldn't be printed: they stopped since you opened this page, or need replacing. Reload the page to see them.`
              : "Downloaded. Check one printed card with your phone's camera before you print the rest."
            : ""}
        </p>
        {noPicture.length > 0 ? (
          <p className="m-0 text-sm" role="status" data-testid="print-no-picture">
            {noPictureText(noPicture, noPictureMore)}
          </p>
        ) : null}
        {files.length > 1 ? (
          <p className="m-0 text-sm text-fg-muted">
            Each file holds up to {CARDS_A_FILE} cards. Your browser may ask to allow more than one
            download.
          </p>
        ) : null}
      </section>
    </div>
  );
}
