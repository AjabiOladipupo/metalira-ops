import { pageSay } from "@/server/identity/company-words";
import Link from "next/link";

/**
 * What a "Me" page shows a manager login that isn't linked to its own employee record (slice MC.2):
 * nothing of any record, and where linking starts. Slice MC.3: an owner is told that the company's
 * only owner links their own record on My time.
 */
export async function NotLinked({
  organisationName,
  owner = false,
}: {
  organisationName: string;
  /** The viewer is an owner of the company. */
  owner?: boolean;
}) {
  const say = await pageSay();
  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      data-testid="me-unlinked"
    >
      <h2 className="m-0 type-h3">Your login isn&apos;t linked</h2>
      <p className="m-0 text-sm">
        {owner
          ? say`If you are also {an employee} of ${organisationName}, ask another owner to link your login to your {employee|adj} record. If you are the only owner, link it yourself on My time. Then your own days, leave and pay show here.`
          : say`If you are also {an employee} of ${organisationName}, ask HR to link your manager login to your {employee|adj} record. Then your own days, leave and pay show here.`}
      </p>
      <p className="m-0 text-sm">
        <Link href="/app/my-time">Go to My time</Link>
      </p>
    </section>
  );
}
