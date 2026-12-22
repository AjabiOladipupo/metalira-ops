/**
 * A bank file's security code, format and maker (slice 13.2): kept one click away, because the
 * count and the total are what gets checked against the bank.
 */
export function FileDetails({
  sha256,
  shaTestId,
  format,
  made,
}: {
  sha256: string;
  shaTestId: string;
  format: string;
  made: string;
}) {
  return (
    <details className="rounded-xl border border-line px-4 text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center font-medium">
        File details
      </summary>
      <dl className="m-0 grid grid-cols-1 gap-x-6 gap-y-1.5 pb-4 sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-fg-muted">Security code (SHA-256)</dt>
        <dd className="m-0 font-mono text-[13px] break-all" data-testid={shaTestId}>
          {sha256}
        </dd>
        <dt className="text-fg-muted">Format</dt>
        <dd className="m-0">{format}</dd>
        <dt className="text-fg-muted">Made</dt>
        <dd className="m-0">{made}</dd>
      </dl>
    </details>
  );
}
