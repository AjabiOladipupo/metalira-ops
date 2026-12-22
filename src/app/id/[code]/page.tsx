import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense } from "react";

import { CompanyMark } from "@/components/id-card";
import { clientIp } from "@/server/identity/worker-sign-in";
import { checkIdCard, type CardCheck } from "@/server/people/id-card-check";

import { CheckedAt } from "./checked-at";

export const metadata: Metadata = {
  title: "ID card check",
  description: "Check an employee's ID card.",
  robots: { index: false, follow: false, noarchive: true },
  referrer: "no-referrer",
};

function Frame({ children, tone }: { children: React.ReactNode; tone: "good" | "bad" | "wait" }) {
  return (
    <section
      data-testid="id-check"
      data-state={tone}
      className="mx-auto flex w-full max-w-sm flex-col gap-4 rounded-2xl border border-[#e4e4e7] bg-white p-5"
    >
      {children}
    </section>
  );
}

function Answer({ check }: { check: CardCheck }) {
  if (check.state === "unavailable") {
    return (
      <Frame tone="wait">
        <h1 className="m-0 font-display text-2xl leading-tight font-bold">
          We couldn&apos;t check this card just now
        </h1>
        <p className="m-0 text-[15px]">
          This doesn&apos;t mean the card is bad. Wait a minute and scan it again.
        </p>
      </Frame>
    );
  }
  if (check.state === "invalid") {
    return (
      <Frame tone="bad">
        <p className="m-0 rounded-xl border-2 border-[#0a0a0a] px-4 py-3 text-center text-lg font-bold">
          Not a valid card
        </p>
        <p className="m-0 text-[15px]">
          Don&apos;t accept this card. If someone showed it to you, ask their company to confirm who
          they are, using a phone number you already have.
        </p>
      </Frame>
    );
  }
  return (
    <Frame tone="good">
      <p className="m-0 rounded-xl bg-[#0a0a0a] px-4 py-3 text-center text-lg font-bold text-white">
        Valid today
      </p>
      <div className="flex items-center gap-3">
        <CompanyMark
          face={{ companyName: check.companyName, logo: check.logo }}
          size="36px"
          background="#0a0a0a"
          color="#ffffff"
        />
        <span className="min-w-0 font-display text-lg leading-tight font-bold break-words">
          {check.companyName}
        </span>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element -- sent inside the page: no address */}
      <img
        src={check.photo}
        alt={`${check.name}'s picture`}
        className="aspect-square w-full rounded-2xl object-cover"
      />
      <div className="flex flex-col gap-1">
        <h1 className="m-0 font-display text-[26px] leading-tight font-bold break-words">
          {check.name}
        </h1>
        <p className="m-0 text-[15px] break-words text-[#52525b]">{check.jobTitle}</p>
      </div>
      <dl className="m-0 flex flex-col gap-2 border-t border-[#e4e4e7] pt-3 text-[15px]">
        {[
          ["Staff ID", check.staffId],
          ["Card valid until", check.validUntil],
        ].map(([term, value]) => (
          <div key={term} className="flex justify-between gap-4">
            <dt className="shrink-0 text-[#52525b]">{term}</dt>
            <dd className="m-0 min-w-0 text-right font-semibold break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="m-0 text-[15px]">
        Does the face match the person in front of you? If not, don&apos;t accept the card
        {check.companyPhone ? (
          <>
            {" "}
            and call {check.companyName} on{" "}
            <a href={`tel:${check.companyPhone.replace(/[^\d+]/g, "")}`} className="text-[#0a0a0a]">
              {check.companyPhone}
            </a>
          </>
        ) : null}
        .
      </p>
      <CheckedAt at={new Date().toISOString()} timeZone={check.timeZone} />
    </Frame>
  );
}

async function Check({ params }: { params: PageProps<"/id/[code]">["params"] }) {
  const [{ code }, sent] = await Promise.all([params, headers()]);
  return <Answer check={await checkIdCard(code, clientIp(sent))} />;
}

/**
 * The public check of an ID card (slice ID.1, docs/ID_CARDS.md): no login. One answer for every
 * card that doesn't work, whatever the reason. The colours are fixed, so a guard sees the same
 * page in dark mode.
 */
export default function IdCheckPage({ params }: PageProps<"/id/[code]">) {
  return (
    <main className="flex min-h-svh flex-col justify-center gap-4 bg-[#f4f4f5] px-4 py-6 text-[#0a0a0a]">
      <Suspense
        fallback={
          <Frame tone="wait">
            <p className="m-0 text-[15px]">Checking this card…</p>
          </Frame>
        }
      >
        <Check params={params} />
      </Suspense>
      <p className="m-0 text-center text-xs text-[#52525b]">Checked with Metalira Ops</p>
    </main>
  );
}
