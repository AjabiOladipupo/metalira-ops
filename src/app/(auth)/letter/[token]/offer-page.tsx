"use client";

import { useEffect, useRef, useState, useTransition } from "react";

import { Field, FormAlert } from "@/components/form";
import { LetterText } from "@/components/letters/letter-text";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/dates";
import { NEVER_PAY, type OpenedOffer } from "@/lib/offers";
import { answerOfferAction, openOfferAction } from "@/server/people/offer-public-actions";

const BIG = "h-[52px] rounded-xl text-base";
type Shown = Exclude<OpenedOffer, { state: "withdrawn" }>;

/**
 * The address, then the letter, then the answer. What was typed and what was read stay in this page's memory
 * and go when it closes: nothing is kept on the device.
 */
export function OfferPage({ token, reportEmail }: { token: string; reportEmail?: string }) {
  const [email, setEmail] = useState("");
  const [offer, setOffer] = useState<OpenedOffer | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();

  if (offer?.state === "withdrawn") {
    return (
      <>
        <h1 className="m-0 type-h1">This letter was taken back</h1>
        <p role="status" className="m-0 text-[15px]">
          The company took it back, so it can&apos;t be answered. Ask whoever sent it.
        </p>
      </>
    );
  }
  if (offer) {
    return (
      <Opened
        token={token}
        reportEmail={reportEmail}
        email={email}
        offer={offer}
        onChange={setOffer}
        onClose={() => {
          setOffer(null);
          setEmail("");
        }}
      />
    );
  }
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 type-h1">Open your letter</h1>
        <p className="m-0 type-body-lg text-fg-muted">
          Type the email address the link was sent to.
        </p>
      </div>
      <form
        noValidate
        aria-label="Open the letter"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setError(undefined);
          start(async () => {
            try {
              const result = await openOfferAction({ token, email });
              if (result.ok) setOffer(result.offer);
              else setError(result.message);
            } catch {
              setError("That didn't work. Check your connection and try again.");
            }
          });
        }}
      >
        <Field
          label="Your email address"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          inputSize="lg"
          maxLength={254}
          required
          value={email}
          data-kept
          onChange={(e) => setEmail(e.target.value)}
          hint="We never ask for a password, a PIN, a bank account or money here."
        />
        <FormAlert message={error} />
        <Button type="submit" className={BIG} disabled={pending || email.trim() === ""}>
          {pending ? "Opening…" : "Open the letter"}
        </Button>
      </form>
    </>
  );
}

function Opened({
  token,
  reportEmail,
  email,
  offer,
  onChange,
  onClose,
}: {
  token: string;
  reportEmail?: string;
  email: string;
  offer: Shown;
  onChange: (offer: OpenedOffer) => void;
  onClose: () => void;
}) {
  const end = useRef<HTMLSpanElement>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [step, setStep] = useState<"read" | "accept" | "decline">("read");
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | undefined>();
  const [pending, start] = useTransition();
  const waits = offer.state === "sent";

  useEffect(() => {
    const mark = end.current;
    if (!mark) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setAtEnd(true);
    });
    seen.observe(mark);
    return () => seen.disconnect();
  }, []);

  function answer(what: { answer: "accepted" | "declined"; typedName?: string; reason?: string }) {
    setError(undefined);
    start(async () => {
      try {
        const result = await answerOfferAction({
          token,
          email,
          typedName: "",
          reason: "",
          ...what,
          agreed,
          bodySha256: offer.bodySha256,
          pdfSha256: offer.pdfSha256,
        });
        if (!result.ok) return setError(result);
        if (result.state === "withdrawn") return onChange({ state: "withdrawn" });
        onChange({
          ...offer,
          state: result.state,
          typedName: what.typedName ?? null,
          declineReason: what.reason ?? null,
          answeredAt: new Date().toISOString(),
        });
        window.scrollTo({ top: 0 });
      } catch {
        setError({ message: "That was not saved. Check your connection and try again." });
      }
    });
  }
  const back = (
    <Button
      type="button"
      variant="ghost"
      className="min-h-11"
      disabled={pending}
      onClick={() => {
        setError(undefined);
        setStep("read");
      }}
    >
      Back to the letter
    </Button>
  );

  return (
    <div className="flex flex-col gap-5" data-testid="opened-offer">
      <div className="flex flex-col gap-1.5">
        <span className="type-label text-fg-muted">{offer.companyName}</span>
        <h1 className="m-0 type-h1 break-words">{offer.name}</h1>
      </div>
      {waits ? null : (
        <div
          role="status"
          className="flex flex-col gap-1 rounded-xl border border-line p-4 text-[15px]"
          data-testid="offer-answer"
        >
          <strong>
            {offer.state === "accepted"
              ? "You accepted this letter"
              : "You didn't accept this letter"}
          </strong>
          {offer.answeredAt ? (
            <span className="text-sm text-fg-muted">
              {offer.typedName ? `As ${offer.typedName}, ` : ""}
              {formatDateTime(offer.answeredAt)}
            </span>
          ) : null}
          {offer.state === "accepted" ? (
            <span className="text-sm">
              {offer.companyName} has been told. When you join, you sign this letter in the app.
              Keep a copy: this link stops working 14 days after it was sent.
            </span>
          ) : (
            <span className="text-sm">{offer.companyName} has been told.</span>
          )}
        </div>
      )}
      <p
        className="m-0 rounded-xl border border-foreground px-4 py-3 text-[15px] font-medium"
        data-testid="never-pay"
      >
        {NEVER_PAY}
        {reportEmail ? (
          <span className="mt-1 block font-normal">
            Think this is fake? Tell Metalira:{" "}
            <a className="underline" href={`mailto:${reportEmail}`}>
              {reportEmail}
            </a>
          </span>
        ) : null}
      </p>
      <article className="rounded-xl border border-line px-4 py-4">
        <LetterText body={offer.body} />
        <p className="m-0 mt-5 text-sm text-fg-muted">
          Signed for the company by {offer.signerName}, {offer.signerRole}
        </p>
        <span ref={end} aria-hidden data-testid="letter-end" className="block h-px" />
      </article>
      {/* A form, so that neither the address nor anything else is ever in a link. */}
      <form method="post" action={`/letter/${token}/file`} className="flex flex-col gap-1">
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="copy" value={offer.state === "accepted" ? "signed" : "sent"} />
        <Button type="submit" variant="outline" className="h-11 rounded-lg">
          {offer.state === "accepted" ? "Download the accepted copy" : "Download it as a PDF"}
        </Button>
        <span className="text-[13px] text-fg-muted">
          On a phone or computer others use, delete it from the downloads after.
        </span>
      </form>

      {!waits ? null : step === "read" ? (
        <div className="flex flex-col gap-2">
          <Button type="button" className={BIG} disabled={!atEnd} onClick={() => setStep("accept")}>
            I accept
          </Button>
          <Button
            type="button"
            variant="outline"
            className={BIG}
            disabled={!atEnd}
            onClick={() => setStep("decline")}
          >
            I don&apos;t accept
          </Button>
          {atEnd ? null : <p className="m-0 text-sm text-fg-muted">Read to the end first.</p>}
        </div>
      ) : step === "accept" ? (
        <form
          noValidate
          aria-label="Accept the letter"
          className="flex flex-col gap-4 rounded-xl bg-surface p-4"
          onSubmit={(event) => {
            event.preventDefault();
            answer({
              answer: "accepted",
              typedName: String(new FormData(event.currentTarget).get("typedName") ?? ""),
            });
          }}
        >
          <Field
            label="Your full name"
            name="typedName"
            inputSize="lg"
            autoComplete="name"
            autoCapitalize="words"
            maxLength={160}
            hint={`As the letter has it: ${offer.personName}`}
            error={error?.field === "typedName" ? error.message : undefined}
          />
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]">
            <input
              type="checkbox"
              data-kept
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              className="size-[22px] shrink-0 accent-foreground"
            />
            I accept this offer
          </label>
          <FormAlert message={error?.field ? undefined : error?.message} />
          <Button type="submit" className={BIG} disabled={pending}>
            {pending ? "Sending…" : "Accept the offer"}
          </Button>
          {back}
        </form>
      ) : (
        <form
          noValidate
          aria-label="Say you don't accept"
          className="flex flex-col gap-4 rounded-xl bg-surface p-4"
          onSubmit={(event) => {
            event.preventDefault();
            answer({
              answer: "declined",
              reason: String(new FormData(event.currentTarget).get("reason") ?? ""),
            });
          }}
        >
          <Field
            label="Why don't you accept?"
            name="reason"
            inputSize="lg"
            autoComplete="off"
            maxLength={500}
            hint="The company reads this. You can't accept this letter after: they can send you a new one."
            error={error?.field === "reason" ? error.message : undefined}
          />
          <FormAlert message={error?.field ? undefined : error?.message} />
          <Button type="submit" className={BIG} disabled={pending}>
            {pending ? "Sending…" : "Send my answer"}
          </Button>
          {back}
        </form>
      )}
      <p className="m-0 text-[13px] text-fg-muted">
        {offer.companyName} keeps this letter and your answer. To ask what it holds about you, ask{" "}
        {offer.companyName}.
      </p>
      <Button type="button" variant="ghost" className="min-h-11 self-start" onClick={onClose}>
        Close the letter
      </Button>
    </div>
  );
}
