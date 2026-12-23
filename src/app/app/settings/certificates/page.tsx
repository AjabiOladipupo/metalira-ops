import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { presetsFor } from "@/lib/certificates/presets";
import { getActiveCompany } from "@/server/identity/company-data";
import { loadCertificateTypes } from "@/server/people/certificates-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import {
  AddCertificateTypeForm,
  AddPresetForm,
  CertificateTypeCard,
} from "./certificate-type-forms";

export const metadata: Metadata = { title: "Certificates" };

/**
 * Settings > Certificates (slice L2.16): the company's certificate and licence types, which post
 * roles need each (the roster warns, never blocks), and the starter lists per sector. Owner,
 * super admin, admin, HR and ops managers.
 */
async function CertificateTypes() {
  const ctx = await peoplePageContext();
  const [types, company] = await Promise.all([
    loadCertificateTypes(ctx.supabase, ctx.organisationId),
    getActiveCompany(),
  ]);
  const active = types.filter((t) => t.status === "active");
  const archived = types.filter((t) => t.status === "archived");
  const presets = presetsFor(company?.industry).map((p) => ({
    id: p.id,
    title: p.title,
    note: p.note,
  }));

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Certificates"
        description={`${active.length} ${active.length === 1 ? "type" : "types"} · licences and training your people hold, with expiry dates.`}
      />
      {active.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="import-people" size="empty" decorative />}
          message="No certificate types yet. Start from a list for your sector, or add your own below."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="#starter">Start from a list</Link>
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,420px),1fr))] gap-4">
          {active.map((t) => (
            <CertificateTypeCard key={t.id} type={t} />
          ))}
        </div>
      )}
      <section aria-labelledby="add-type" className="flex flex-col gap-3 border-t border-line pt-6">
        <h2 id="add-type" className="m-0 type-h3">
          Add a type
        </h2>
        <AddCertificateTypeForm />
      </section>
      <section aria-labelledby="starter" className="flex flex-col gap-3 border-t border-line pt-6">
        <h2 id="starter" className="m-0 type-h3">
          Starter lists
        </h2>
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
          {presets.map((p) => (
            <li key={p.id}>
              <span className="font-medium text-foreground">{p.title}.</span> {p.note}
            </li>
          ))}
        </ul>
        <AddPresetForm presets={presets} />
      </section>
      {archived.length > 0 ? (
        <section
          aria-labelledby="archived"
          className="flex flex-col gap-3 border-t border-line pt-6"
        >
          <h2 id="archived" className="m-0 type-h3">
            Archived · {archived.length}
          </h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,420px),1fr))] gap-4">
            {archived.map((t) => (
              <CertificateTypeCard key={t.id} type={t} />
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/certificates">
      <CertificateTypes />
    </RouteGate>
  );
}
