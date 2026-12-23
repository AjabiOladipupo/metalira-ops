/** One part of a settings page: its heading (whose id is the address's #anchor), a line and the form. */
export function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-5 border-t border-line pt-7">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 scroll-mt-28 type-h2">
          {title}
        </h2>
        {description ? <p className="m-0 text-sm text-fg-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}
