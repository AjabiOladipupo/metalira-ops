/**
 * Slice 13.6: what "New invoice" on Invoices offers. Every way to a new invoice the app already
 * has, each with one line saying when to use it, and only those the person, the kind of company and
 * the parts switched on allow. Pure: the page works out the facts and each address checks again.
 */
export type NewInvoiceRoute = {
  id: "work" | "deposit" | "final" | "job" | "stage" | "cost";
  title: string;
  when: string;
  href: string;
};

export interface NewInvoiceFacts {
  /** May draft invoices (INVOICE_DRAFTERS). Nobody else is offered a route. */
  canDraft: boolean;
  /** Ready to bill opens for them. */
  opensReadyToBill: boolean;
  /** Deposits are for services companies only (FP.5). */
  services: boolean;
  /** A deposit invoice has been posted, so a final invoice has something to take off. */
  depositPosted: boolean;
  /** Live per-job contracts whose "Record a completed job" page opens for them. */
  jobContracts: readonly { clientId: string; contractId: string }[];
  /** Projects opens, they run projects, and the company has a client's project that isn't cancelled. */
  clientProjects: boolean;
  /** They log costs, and this company's menu has Costs. */
  logsCosts: boolean;
}

const READY = "/app/unbilled";

export function newInvoiceRoutes(f: NewInvoiceFacts): NewInvoiceRoute[] {
  if (!f.canDraft) return [];
  const routes: NewInvoiceRoute[] = [];
  if (f.opensReadyToBill) {
    routes.push({
      id: "work",
      title: "From approved work",
      when: "For days, jobs and costs already waiting in Ready to bill. This is the usual way.",
      href: READY,
    });
  }
  if (f.services) {
    routes.push({
      id: "deposit",
      title: "Deposit invoice",
      when: "For an advance the client pays before the work. Any VAT is charged on it now.",
      href: "/app/invoices/new-deposit",
    });
    if (f.depositPosted && f.opensReadyToBill) {
      routes.push({
        id: "final",
        title: "Final invoice, less a deposit",
        when: "For finished work with a deposit already billed. Draft it from the work, then choose Deduct a deposit on the draft.",
        href: READY,
      });
    }
  }
  const [job, ...others] = f.jobContracts;
  if (job) {
    routes.push({
      id: "job",
      title: "A finished job",
      when:
        others.length === 0
          ? "For a job on your per-job contract. Record it, then bill it from Ready to bill."
          : "For a job on a per-job contract. Open the client's contract, record it under Jobs, then bill it from Ready to bill.",
      href:
        others.length === 0
          ? `/app/clients/${job.clientId}/contracts/${job.contractId}/jobs/new`
          : "/app/clients",
    });
  }
  if (f.clientProjects) {
    routes.push({
      id: "stage",
      title: "A finished project stage",
      when: "For a stage with an amount. Finish the stage on the project and it waits in Ready to bill.",
      href: "/app/projects",
    });
  }
  if (f.logsCosts) {
    routes.push({
      id: "cost",
      title: "A cost to pass on",
      when: "For something you paid for the client. Log it, tick Rebill to the client, and it waits in Ready to bill.",
      href: "/app/costs",
    });
  }
  return routes;
}
