"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { CodeAgainField } from "@/app/_two-step/code-again-field";
import { Field, FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { MAX_DECLINE_REASON, type MyLetter } from "@/lib/letters";
import {
  confirmOwnLetterAction,
  declineOwnLetterAction,
  signOwnLetterAction,
  type OwnLetterResult,
} from "@/server/people/own-letter-actions";

import { LetterText } from "@/components/letters/letter-text";

const BIG = "h-[52px] rounded-xl text-base";

/**
 * Reading a letter to its end, then answering it (slice 2.2a). The buttons wait for the end of the text to
 * have been on the screen. Signing asks for the full name, the tick, and the PIN (worker app) or password
 * (a linked manager) again, because a phone is often shared. "I have read this" is not a signature and asks
 * for none of it. Online only: nothing is kept for later.
 */
export function AnswerLetter({
  letter,
  secret,
  fileHref,
}: {
  letter: MyLetter & { body: string };
  secret: "pin" | "password";
  /** The PDF, for whoever wants to keep it. */
  fileHref: string;
}) {
  const router = useRouter();
  const end = useRef<HTMLSpanElement>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [step, setStep] = useState<"read" | "sign" | "decline">("read");
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [codeError, setCodeError] = useState<string | undefined>();
  const [pending, start] = useTransition();

  useEffect(() => {
    const mark = end.current;
    if (!mark) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setAtEnd(true);
    });
    seen.observe(mark);
    return () => seen.disconnect();
  }, []);

  function answer(run: () => Promise<OwnLetterResult>) {
    if (!navigator.onLine) {
      return setError("You're offline. Letters are answered online: connect, then try again.");
    }
    setError(undefined);
    setCodeError(undefined);
    start(async () => {
      try {
        const result = await run();
        if (!result.ok) return (result.needsCode ? setCodeError : setError)(result.message);
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }

  function back() {
    setError(undefined);
    setStep("read");
  }

  const wait = atEnd ? null : <p className="m-0 text-sm text-fg-muted">Read to the end first.</p>;
  return (
    <div className="flex flex-col gap-5" data-testid="answer-letter">
      <article className="rounded-xl border border-line px-4 py-4">
        <LetterText body={letter.body} />
        <p className="m-0 mt-5 text-sm text-fg-muted">
          {letter.kind === "sign" ? "Signed for the company by" : "Sent for the company by"}{" "}
          {letter.signer_name}, {letter.signer_role}
        </p>
        <span ref={end} aria-hidden data-testid="letter-end" className="block h-px" />
      </article>
      <p className="m-0 text-sm text-fg-muted">
        <a href={fileHref} className="inline-flex min-h-11 items-center">
          Download it as a PDF
        </a>
        . On a phone others use, delete it from the downloads after.
      </p>

      {letter.kind === "confirm" ? (
        <div className="flex flex-col gap-2">
          <FormAlert message={error} />
          <Button
            type="button"
            className={BIG}
            disabled={!atEnd || pending}
            onClick={() =>
              answer(() =>
                confirmOwnLetterAction({ letterId: letter.id, bodySha256: letter.body_sha256 }),
              )
            }
          >
            {pending ? "Saving…" : "I have read this"}
          </Button>
          {wait}
        </div>
      ) : step === "read" ? (
        <div className="flex flex-col gap-2">
          <Button type="button" className={BIG} disabled={!atEnd} onClick={() => setStep("sign")}>
            Sign it
          </Button>
          <Button
            type="button"
            variant="outline"
            className={BIG}
            disabled={!atEnd}
            onClick={() => setStep("decline")}
          >
            I don&apos;t agree
          </Button>
          {wait}
        </div>
      ) : step === "sign" ? (
        <form
          noValidate
          aria-label="Sign the letter"
          className="flex flex-col gap-4 rounded-xl bg-surface p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const f = new FormData(event.currentTarget);
            answer(() =>
              signOwnLetterAction({
                letterId: letter.id,
                pdfSha256: letter.pdf_sha256 ?? "",
                typedName: f.get("typedName"),
                agreed,
                secret: f.get("secret"),
                code: f.get("code"),
              }),
            );
          }}
        >
          <Field
            label="Your full name"
            name="typedName"
            inputSize="lg"
            autoComplete="off"
            autoCapitalize="words"
            maxLength={160}
            hint={`As the company has it: ${letter.person_name}`}
          />
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]">
            <input
              type="checkbox"
              data-kept
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              className="size-[22px] shrink-0 accent-foreground"
            />
            I agree to this letter
          </label>
          <Field
            label={secret === "pin" ? "Your PIN again" : "Your password again"}
            name="secret"
            type="password"
            inputSize="lg"
            {...(secret === "pin"
              ? {
                  inputMode: "numeric" as const,
                  maxLength: 6,
                  autoComplete: "off",
                  hint: "Shows it is you holding the phone. 5 wrong PINs lock signing in for 15 minutes.",
                }
              : { autoComplete: "current-password", hint: "Shows it is you at this screen." })}
          />
          {/* Slice 2.6a: for a manager with two-step sign-in on. Never beside a PIN. */}
          {secret === "password" ? <CodeAgainField error={codeError} /> : null}
          <FormAlert message={error} />
          <Button type="submit" className={BIG} disabled={pending}>
            {pending ? "Signing…" : "Sign the letter"}
          </Button>
          <BackToLetter disabled={pending} onClick={back} />
        </form>
      ) : (
        <form
          noValidate
          aria-label="Say you don't agree"
          className="flex flex-col gap-4 rounded-xl bg-surface p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const f = new FormData(event.currentTarget);
            answer(() => declineOwnLetterAction({ letterId: letter.id, reason: f.get("reason") }));
          }}
        >
          <Field
            label="Why don't you agree?"
            name="reason"
            inputSize="lg"
            autoComplete="off"
            maxLength={MAX_DECLINE_REASON}
            hint="HR and the owner read this. You can't sign this letter after: they can send you a new one."
          />
          <FormAlert message={error} />
          <Button type="submit" className={BIG} disabled={pending}>
            {pending ? "Sending…" : "Send my answer"}
          </Button>
          <BackToLetter disabled={pending} onClick={back} />
        </form>
      )}
    </div>
  );
}

function BackToLetter({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      className="min-h-11"
      disabled={disabled}
      onClick={onClick}
    >
      Back to the letter
    </Button>
  );
}
