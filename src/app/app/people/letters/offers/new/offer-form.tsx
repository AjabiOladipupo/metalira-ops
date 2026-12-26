"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { LetterText } from "@/components/letters/letter-text";
import { Button } from "@/components/ui/button";
import { OFFERS_PATH, OFFER_LINK_DAYS, type OfferPreview } from "@/lib/offers";
import { previewOfferAction, sendOfferAction } from "@/server/people/offer-actions";

interface Template {
  id: string;
  name: string;
  body: string;
}

const EXTRA = [
  { blank: "job_title", name: "jobTitle", label: "Job title" },
  { blank: "department", name: "department", label: "Department" },
  { blank: "line_manager", name: "lineManager", label: "Line manager's name" },
  { blank: "start_date", name: "startDate", label: "Start date", type: "date" },
] as const;

export function NewOfferForm({
  templates,
  prefill,
}: {
  templates: readonly Template[];
  prefill?: Partial<Record<"firstName" | "lastName" | "email" | "jobTitle", string>> | null;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [templateId, setTemplateId] = useState(templates[0]!.id);
  const [seen, setSeen] = useState<{ input: Record<string, string>; preview: OfferPreview } | null>(
    null,
  );
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  const body = templates.find((t) => t.id === templateId)?.body ?? "";
  const uses = (blank: string) => body.includes(`{{${blank}}}`);

  function look() {
    if (!form.current) return;
    const input = Object.fromEntries(
      [...new FormData(form.current)].map(([k, v]) => [k, String(v)]),
    );
    setError(undefined);
    setErrors({});
    start(async () => {
      try {
        const r = await previewOfferAction({ ...input, templateId });
        if (!r.ok) {
          setSeen(null);
          setErrors(r.fields ?? {});
          return setError(r.message);
        }
        setSeen({ input: { ...input, templateId }, preview: r.preview });
        requestAnimationFrame(() =>
          document.getElementById("offer-preview")?.scrollIntoView({ block: "start" }),
        );
      } catch {
        setError("That didn't work. Check your connection and try again.");
      }
    });
  }

  function send() {
    if (!seen) return;
    setError(undefined);
    start(async () => {
      try {
        const r = await sendOfferAction({ ...seen.input, versionId: seen.preview.version_id });
        if (!r.ok) return setError(r.message);
        router.push(`${OFFERS_PATH}/${r.id}`);
      } catch {
        setError("Check the list before you send again: it may have gone.");
      }
    });
  }

  const p = seen?.preview;
  const stopped =
    !p ||
    p.missing.length > 0 ||
    p.address === "here" ||
    p.address === "waiting" ||
    p.left_today === 0 ||
    p.emails_left === 0;
  return (
    <div className="flex flex-col gap-6">
      <form
        ref={form}
        noValidate
        aria-label="Send a job offer"
        className="grid gap-4 sm:grid-cols-2"
        onChange={() => setSeen(null)}
        onSubmit={(event) => {
          event.preventDefault();
          look();
        }}
      >
        <div className="sm:col-span-2">
          <SelectField
            label="Letter"
            name="templateId"
            value={templateId}
            data-kept
            onChange={(e) => setTemplateId(e.target.value)}
            options={templates.map((t) => ({ value: t.id, label: t.name }))}
            hint="The app gives no legal wording. Check with your lawyer what an offer has to say."
          />
        </div>
        <Field
          label="First name"
          name="firstName"
          defaultValue={prefill?.firstName}
          autoComplete="off"
          maxLength={100}
          error={errors.firstName}
        />
        <Field
          label="Last name"
          name="lastName"
          defaultValue={prefill?.lastName}
          autoComplete="off"
          maxLength={100}
          error={errors.lastName}
        />
        <div className="sm:col-span-2">
          <Field
            label="Their email address"
            name="email"
            defaultValue={prefill?.email}
            type="email"
            autoComplete="off"
            autoCapitalize="none"
            maxLength={254}
            error={errors.email}
            hint="Type it with care. The link goes only there, and whoever reads that mailbox can answer."
          />
        </div>
        {EXTRA.filter((f) => uses(f.blank) || f.name === "jobTitle").map((f) => (
          <Field
            key={f.name}
            label={uses(f.blank) ? f.label : `${f.label} (optional)`}
            name={f.name}
            defaultValue={f.name === "jobTitle" ? prefill?.jobTitle : undefined}
            type={"type" in f ? f.type : "text"}
            autoComplete="off"
            maxLength={"type" in f ? undefined : 100}
            error={errors[f.name]}
          />
        ))}
        {uses("pay") ? (
          <>
            <Field
              label="Pay before tax (₦)"
              name="pay"
              inputMode="decimal"
              autoComplete="off"
              maxLength={20}
              placeholder="150,000"
              error={errors.pay}
              hint="For the letter only. It sets nobody's pay."
            />
            <SelectField
              label="For each"
              name="payPer"
              defaultValue="month"
              options={[
                { value: "month", label: "Month" },
                { value: "day", label: "Day" },
                { value: "hour", label: "Hour" },
              ]}
            />
          </>
        ) : null}
        <div className="flex flex-col gap-3 sm:col-span-2">
          {seen ? null : <FormAlert message={error} />}
          {seen ? null : (
            <Button type="submit" className="h-11 self-start rounded-lg px-5" disabled={pending}>
              {pending ? "Looking…" : "See it filled in"}
            </Button>
          )}
        </div>
      </form>

      {p ? (
        <section
          id="offer-preview"
          aria-labelledby="offer-preview-title"
          data-testid="offer-preview"
          className="flex scroll-mt-24 flex-col gap-4 border-t border-line pt-6"
        >
          <h2 id="offer-preview-title" className="m-0 type-h3">
            What {p.person} reads
          </h2>
          {p.missing.length > 0 ? (
            <p role="alert" className="m-0 rounded-xl border border-foreground px-4 py-3 text-sm">
              The letter gives a {p.missing.join(" and a ")}. Fill it in above.
            </p>
          ) : null}
          {p.address === "here" ? (
            <p role="alert" className="m-0 rounded-xl border border-foreground px-4 py-3 text-sm">
              {p.email} belongs to somebody in your company.{" "}
              <Link href="/app/people/letters/send">Send them a letter to sign</Link> instead.
            </p>
          ) : p.address === "waiting" ? (
            <p role="alert" className="m-0 rounded-xl border border-foreground px-4 py-3 text-sm">
              An offer to {p.email} is still waiting. Withdraw it first, or send it a new link.{" "}
              <Link href={`${OFFERS_PATH}?list=waiting`}>See it</Link>
            </p>
          ) : p.address === "left" ? (
            <p className="m-0 rounded-xl border border-line px-4 py-3 text-sm">
              Somebody with this address used to work here.
            </p>
          ) : null}
          {p.same_name && p.address !== "here" ? (
            <p className="m-0 rounded-xl border border-line px-4 py-3 text-sm">
              Somebody else in People, or with an offer, has the same name. Check it is the right
              person.
            </p>
          ) : null}
          <article className="max-w-2xl rounded-xl border border-line p-4">
            <p className="m-0 font-semibold">{p.company_name}</p>
            {p.company_address ? (
              <p className="m-0 text-[13px] text-fg-muted">{p.company_address}</p>
            ) : null}
            <h3 className="mt-5 mb-3 font-display text-lg font-bold">{p.name}</h3>
            <LetterText body={p.body} />
            <p className="m-0 mt-5 text-sm text-fg-muted">
              Signed for the company by {p.signer_name}, {p.signer_role}
            </p>
          </article>
          <p className="m-0 max-w-2xl text-sm text-fg-muted">
            {p.email} gets a link that works for {OFFER_LINK_DAYS} days. The email doesn&apos;t say
            what the letter is about. Nobody here sees the link. Accepting from it is weaker than
            signing in the app, so they sign this letter in the app once they join.
          </p>
          {p.left_today === 0 || p.emails_left === 0 ? (
            <p role="alert" className="m-0 rounded-xl border border-foreground px-4 py-3 text-sm">
              {p.left_today === 0
                ? "Your company has sent its offers for today. Send this one tomorrow."
                : "Today's emails about offers are used up. Send this one tomorrow."}
            </p>
          ) : null}
          <FormAlert message={error} />
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              className="h-11 rounded-lg px-5"
              disabled={pending || stopped}
              onClick={send}
            >
              {pending ? "Sending…" : "Send the offer"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-11 rounded-lg"
              disabled={pending}
              onClick={() => setSeen(null)}
            >
              Change something
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
