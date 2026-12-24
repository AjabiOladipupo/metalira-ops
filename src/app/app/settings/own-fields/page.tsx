import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { OWN_FIELD_LIMIT } from "@/lib/own-fields";
import { OWN_FIELD_HR, loadOwnFields } from "@/server/people/own-fields";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { AddOwnFieldForm, OwnFieldCard } from "./own-field-forms";

export const metadata: Metadata = { title: "Your own fields" };

/**
 * Settings > Your own fields (slice 2.5): extra details the company keeps about its people. Owner,
 * super admin, admin and HR. An admin sees and sets up only the ones managers see.
 */
async function OwnFields() {
  const ctx = await peoplePageContext();
  const fields = await loadOwnFields(ctx.supabase, ctx.organisationId, { archived: true });
  const hr = hasAnyPack(ctx.access, OWN_FIELD_HR);
  const active = fields.filter((f) => !f.archived);
  const archived = fields.filter((f) => f.archived);
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Your own fields"
        actions={
          active.length > 0 ? (
            <Button asChild variant="outline" className="h-10 rounded-lg">
              <Link href="/app/people/own-fields">Fill in from a file</Link>
            </Button>
          ) : null
        }
      />
      {/* Under the header, not in it, so Help and the button sit on the title's line. */}
      <p className="-mt-3 mb-0 type-body-lg text-fg-muted">
        {active.length} of {OWN_FIELD_LIMIT} used. Details the app doesn&apos;t have, such as
        uniform size or languages. Information only: pay, tax, leave and rotas never read them.
      </p>
      {active.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="import-people" size="empty" decorative />}
          message="No fields yet. Add the first one below, for example Uniform size with the choices Small, Medium and Large."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="#add-field">Add a field</Link>
            </Button>
          }
          help="own-fields"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {active.map((f, i) => (
            <li key={f.id}>
              <OwnFieldCard field={f} canHr={hr} first={i === 0} last={i === active.length - 1} />
            </li>
          ))}
        </ul>
      )}
      <section
        aria-labelledby="add-field"
        className="flex flex-col gap-3 border-t border-line pt-6"
      >
        <h2 id="add-field" className="m-0 scroll-mt-24 type-h3">
          Add a field
        </h2>
        <p className="m-0 max-w-[70ch] text-sm text-fg-muted">
          Leave out health, religion and similar details unless you truly need them, and make those
          HR only. A NIN, BVN, bank account or pension number can&apos;t go in a field of your own:
          each has its own protected place on the person&apos;s page.
        </p>
        <AddOwnFieldForm canHr={hr} />
      </section>
      {archived.length > 0 ? (
        <section
          aria-labelledby="archived-fields"
          className="flex flex-col gap-3 border-t border-line pt-6"
        >
          <h2 id="archived-fields" className="m-0 type-h3">
            Archived · {archived.length}
          </h2>
          <p className="m-0 text-sm text-fg-muted">
            Hidden everywhere. What was written stays, and comes back with the field.
          </p>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {archived.map((f) => (
              <li key={f.id}>
                <OwnFieldCard field={f} canHr={hr} first last />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/own-fields">
      <OwnFields />
    </RouteGate>
  );
}
