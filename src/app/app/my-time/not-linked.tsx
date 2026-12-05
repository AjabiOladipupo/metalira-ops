import Link from "next/link";

/**
 * What a "Me" page shows a manager login that isn't linked to its own employee record (slice MC.2):
 * nothing of any record, and where linking starts.
 */
export function NotLinked({ organisationName }: { organisationName: string }) {
  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      data-testid="me-unlinked"
    >
      <h2 className="m-0 type-h3">Your login isn&apos;t linked</h2>
      <p className="m-0 text-sm">
        If you are also an employee of {organisationName}, ask HR to link your manager login to your
        employee record. Then your own days, leave and pay show here.
      </p>
      <p className="m-0 text-sm">
        <Link href="/app/my-time">Go to My time</Link>
      </p>
    </section>
  );
}
