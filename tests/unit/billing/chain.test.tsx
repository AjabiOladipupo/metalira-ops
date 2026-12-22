// Slice 11.10: the business chain (Clients, Ready to bill, Invoices, Money in) and the next
// buttons. Pure builder and the server-safe components; nothing here reads a database.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { accessFromRole, hasAnyPack } from "@/lib/access";
import { INVOICE_DRAFTERS } from "@/server/business/invoicing/invoices";
import {
  buildChain,
  CHAIN_HREFS,
  chainFolded,
  clientNextStep,
  importNextStep,
  invoiceOwing,
  invoiceSendState,
  SEND_ROWS_WINDOW,
  postedInvoiceNext,
  type ChainCounts,
  type ChainKey,
} from "@/lib/billing/chain";
import { billingTabs, canAccessHref, navForRole } from "@/lib/nav";
import type { Role } from "@/lib/roles";
import { ChainSteps } from "@/components/billing/chain-steps";
import { PostedNextSteps } from "@/app/app/invoices/_components/posted-next-steps";

const ALL: Record<ChainKey, boolean> = {
  clients: true,
  ready: true,
  invoices: true,
  money_in: true,
};
const COUNTS: ChainCounts = { clients: 4, toDraft: 3, drafts: 2, open: 5, waiting: 6 };

const step = (steps: ReturnType<typeof buildChain>, key: ChainKey) =>
  steps.find((s) => s.key === key);

describe("buildChain", () => {
  it("Full mode: four steps in order, a count and words on each", () => {
    const steps = buildChain({
      current: "invoices",
      appMode: "full",
      canOpen: ALL,
      counts: COUNTS,
    });
    expect(steps.map((s) => s.label)).toEqual(["Clients", "Ready to bill", "Invoices", "Money in"]);
    expect(steps.map((s) => s.href)).toEqual([
      "/app/clients",
      "/app/unbilled",
      "/app/invoices",
      "/app/collections",
    ]);
    expect(steps.map((s) => s.count)).toEqual([4, 3, 7, 6]);
    expect(step(steps, "clients")?.hint).toBe("active clients");
    expect(step(steps, "ready")?.hint).toBe("invoices ready to draft (all clients)");
    expect(step(steps, "invoices")?.hint).toBe("in all: 2 drafts, 5 unpaid");
    expect(step(steps, "money_in")?.hint).toBe("payments to match");
  });

  it("marks the screen's own step current, earlier steps done and later ones next", () => {
    const states = (current: ChainKey) =>
      buildChain({ current, appMode: "full", canOpen: ALL, counts: COUNTS }).map((s) => s.state);
    expect(states("clients")).toEqual(["current", "next", "next", "next"]);
    expect(states("ready")).toEqual(["done", "current", "next", "next"]);
    expect(states("invoices")).toEqual(["done", "done", "current", "next"]);
    expect(states("money_in")).toEqual(["done", "done", "done", "current"]);
  });

  it("Simple mode folds Ready to bill into Invoices, and Ready to bill's screen lights Invoices", () => {
    const onInvoices = buildChain({
      current: "invoices",
      appMode: "simple",
      canOpen: ALL,
      counts: COUNTS,
    });
    expect(onInvoices.map((s) => s.label)).toEqual(["Clients", "Invoices", "Money in"]);
    // Ready to bill's 3 are inside the Invoices step: 3 to draft, 2 drafts, 5 unpaid.
    expect(step(onInvoices, "invoices")?.count).toBe(10);
    expect(step(onInvoices, "invoices")?.hint).toBe(
      "in all: 3 to draft (all clients), 2 drafts, 5 unpaid",
    );
    const onReady = buildChain({
      current: "ready",
      appMode: "simple",
      canOpen: ALL,
      counts: COUNTS,
    });
    expect(onReady.map((s) => s.state)).toEqual(["done", "current", "next"]);
  });

  it("Simple mode keeps Ready to bill as its own step for a role that can't open Invoices", () => {
    const canOpen = { ...ALL, invoices: false };
    expect(chainFolded("simple", canOpen)).toBe(false);
    const steps = buildChain({ current: "ready", appMode: "simple", canOpen, counts: COUNTS });
    expect(steps.map((s) => s.label)).toEqual(["Clients", "Ready to bill", "Money in"]);
  });

  it("leaves out a step the person can't open, with no count for it", () => {
    const steps = buildChain({
      current: "clients",
      appMode: "full",
      canOpen: { ...ALL, money_in: false, ready: false },
      counts: COUNTS,
    });
    expect(steps.map((s) => s.key)).toEqual(["clients", "invoices"]);
  });

  it("shows no number for a count that is unknown, never zero", () => {
    const steps = buildChain({
      current: "clients",
      appMode: "full",
      canOpen: ALL,
      counts: { clients: null, toDraft: null, drafts: 2, open: null, waiting: null },
    });
    for (const s of steps) {
      expect(s.count).toBeNull();
      expect(s.hint).toBe("");
    }
  });

  it("says '0 open' for an invoices step with nothing in it, and uses singular words", () => {
    const empty = buildChain({
      current: "invoices",
      appMode: "full",
      canOpen: ALL,
      counts: { clients: 1, toDraft: 1, drafts: 0, open: 0, waiting: 1 },
    });
    expect(step(empty, "invoices")).toMatchObject({ count: 0, hint: "open" });
    expect(step(empty, "clients")?.hint).toBe("active client");
    expect(step(empty, "ready")?.hint).toBe("invoice ready to draft (all clients)");
    expect(step(empty, "money_in")?.hint).toBe("payment to match");
  });

  it.each([
    [{ drafts: 0, open: 2 }, "full", "2 unpaid"],
    [{ drafts: 1, open: 0 }, "full", "1 draft"],
    [{ drafts: 1200, open: 0 }, "full", "1,200 drafts"],
    [{ drafts: 2, open: 5 }, "full", "7 in all: 2 drafts, 5 unpaid"],
    [{ drafts: 0, open: 0 }, "full", "0 open"],
    [{ toDraft: 3, drafts: 0, open: 0 }, "simple", "3 to draft (all clients)"],
  ] as const)(
    "the Invoices step reads as one phrase, its number said once: %o %s",
    (c, mode, text) => {
      const s = step(
        buildChain({
          current: "invoices",
          appMode: mode,
          canOpen: ALL,
          counts: { ...COUNTS, ...c },
        }),
        "invoices",
      )!;
      expect(`${s.count!.toLocaleString("en-NG")} ${s.hint}`).toBe(text);
    },
  );

  it("the Invoices count needs both its parts (and the queue when folded)", () => {
    const folded = (counts: Partial<ChainCounts>) =>
      step(
        buildChain({
          current: "invoices",
          appMode: "simple",
          canOpen: ALL,
          counts: { ...COUNTS, ...counts },
        }),
        "invoices",
      )?.count;
    expect(folded({ toDraft: null })).toBeNull();
    expect(folded({ open: null })).toBeNull();
    expect(folded({ drafts: null })).toBeNull();
    expect(folded({})).toBe(10);
  });

  it("no current step: every step reads as next", () => {
    const steps = buildChain({ current: null, appMode: "full", canOpen: ALL, counts: COUNTS });
    expect(steps.every((s) => s.state === "next")).toBe(true);
  });

  it("every chain href is a real page the menu knows, and matches the Simple billing tabs", () => {
    for (const href of Object.values(CHAIN_HREFS)) {
      expect(canAccessHref("owner", href)).toBe(true);
    }
    const tabs = billingTabs("owner", undefined, "simple");
    expect(tabs?.map((t) => t.href)).toEqual([CHAIN_HREFS.ready, CHAIN_HREFS.invoices]);
  });

  it("only offers steps the menu offers, for each role (hides, never adds)", () => {
    const roles: Role[] = [
      "owner",
      "super_admin",
      "admin",
      "finance",
      "ops_manager",
      "hr",
      "line_manager",
    ];
    for (const role of roles) {
      const access = accessFromRole(role);
      const canOpen = Object.fromEntries(
        (Object.keys(CHAIN_HREFS) as ChainKey[]).map((k) => [
          k,
          canAccessHref(access, CHAIN_HREFS[k]),
        ]),
      ) as Record<ChainKey, boolean>;
      const menuHrefs = new Set(navForRole(access).flatMap((g) => g.items.map((i) => i.href)));
      for (const mode of ["full", "simple"] as const) {
        for (const s of buildChain({
          current: "clients",
          appMode: mode,
          canOpen,
          counts: COUNTS,
        })) {
          expect(menuHrefs.has(s.href), `${role} ${mode} ${s.href}`).toBe(true);
        }
      }
    }
  });
});

describe("clientNextStep", () => {
  const base = {
    archived: false,
    needsDetails: false,
    activeContracts: 1,
    draftContracts: 0,
    draftContractId: null as string | null,
    toDraft: 2,
    clientId: "c1",
    canEditClient: true,
    canEditContracts: true,
    canOpenReadyToBill: true,
    canDraft: true,
  };

  it("an archived client has no next step", () => {
    expect(clientNextStep({ ...base, archived: true })).toBeNull();
  });

  it("missing billing details come first", () => {
    expect(clientNextStep({ ...base, needsDetails: true, activeContracts: 0 })).toMatchObject({
      label: "Add billing details",
      href: "/app/clients/c1/edit",
    });
    const sentence = clientNextStep({ ...base, needsDetails: true, canEditClient: false });
    expect(sentence?.label).toBeNull();
    expect(sentence?.href).toBeNull();
  });

  it("then a contract", () => {
    expect(clientNextStep({ ...base, activeContracts: 0 })).toMatchObject({
      label: "Add a contract",
      href: "/app/clients/c1/contracts/new",
    });
    expect(
      clientNextStep({ ...base, activeContracts: 0, canEditContracts: false })?.href,
    ).toBeNull();
  });

  it("a draft contract is finished, never added again", () => {
    const one = clientNextStep({
      ...base,
      activeContracts: 0,
      draftContracts: 1,
      draftContractId: "k1",
    });
    expect(one?.label).toBe("Finish and activate the contract");
    expect(one?.href).toBe("/app/clients/c1/contracts/k1/activate");
    expect(one?.text).not.toContain("No active contract");
    const many = clientNextStep({ ...base, activeContracts: 0, draftContracts: 2 });
    expect(many?.label).toBe("Finish and activate the contract");
    expect(many?.href).toBe("/app/clients/c1?tab=contracts");
    const noRole = clientNextStep({
      ...base,
      activeContracts: 0,
      draftContracts: 1,
      draftContractId: "k1",
      canEditContracts: false,
    });
    expect(noRole?.label).toBeNull();
    expect(noRole?.href).toBeNull();
    expect(noRole?.text).toContain("activate");
    // No contract at all, or only ended ones, still invites adding one.
    expect(clientNextStep({ ...base, activeContracts: 0 })?.label).toBe("Add a contract");
    // An active contract beside a draft goes on to billing.
    expect(clientNextStep({ ...base, draftContracts: 1, draftContractId: "k1" })?.label).toBe(
      "Create invoice",
    );
  });

  it("only a role that can draft sees Create invoice; others get Ready to bill", () => {
    const viewer = clientNextStep({ ...base, canDraft: false });
    expect(viewer?.label).toBe("Ready to bill");
    expect(viewer?.href).toBe("/app/unbilled");
    expect(viewer?.text).toContain("2 invoices are ready to bill");
    expect(JSON.stringify(viewer)).not.toContain("Create invoice");
    expect(JSON.stringify(viewer)).not.toContain("ready to draft");
    expect(clientNextStep({ ...base, canDraft: false, toDraft: 0 })?.text).toContain(
      "Nothing is ready",
    );
  });

  it("then Create invoice with the count, or Ready to bill when nothing waits", () => {
    expect(clientNextStep(base)).toMatchObject({ label: "Create invoice", href: "/app/unbilled" });
    expect(clientNextStep(base)?.text).toContain("2 invoices are ready to draft");
    expect(clientNextStep({ ...base, toDraft: 1 })?.text).toContain("1 invoice is ready to draft");
    const none = clientNextStep({ ...base, toDraft: 0 });
    expect(none?.label).toBe("Ready to bill");
    expect(none?.text).toContain("Nothing is ready to bill");
    // Unknown is not "nothing".
    const unknown = clientNextStep({ ...base, toDraft: null });
    expect(unknown?.label).toBe("Ready to bill");
    expect(unknown?.text).not.toContain("Nothing is ready");
  });

  it("offers no Ready to bill button to a role that can't open it", () => {
    expect(clientNextStep({ ...base, canOpenReadyToBill: false })).toBeNull();
  });
});

describe("who may draft", () => {
  it("INVOICE_DRAFTERS leaves admin out, though admin reads Ready to bill", () => {
    const next = (role: Role) =>
      clientNextStep({
        archived: false,
        needsDetails: false,
        activeContracts: 1,
        draftContracts: 0,
        draftContractId: null,
        toDraft: 3,
        clientId: "c1",
        canEditClient: false,
        canEditContracts: false,
        canOpenReadyToBill: true,
        canDraft: hasAnyPack(accessFromRole(role), INVOICE_DRAFTERS),
      })?.label;
    expect(next("owner")).toBe("Create invoice");
    expect(next("finance")).toBe("Create invoice");
    expect(next("ops_manager")).toBe("Create invoice");
    expect(next("admin")).toBe("Ready to bill");
  });
});

describe("invoiceSendState", () => {
  it("reads only the invoice's own email rows", () => {
    expect(invoiceSendState(null)).toBe("unknown");
    expect(invoiceSendState([])).toBe("not_sent");
    expect(invoiceSendState([{ kind: "reminder", status: "sent" }])).toBe("not_sent");
    expect(invoiceSendState([{ kind: "invoice", status: "pending" }])).toBe("sending");
    expect(invoiceSendState([{ kind: "invoice", status: "failed" }])).toBe("failed");
    expect(invoiceSendState([{ kind: "invoice", status: "not_configured" }])).toBe(
      "not_configured",
    );
    expect(invoiceSendState([{ kind: "invoice", status: "refused_cap" }])).toBe("refused");
    expect(
      invoiceSendState([
        { kind: "invoice", status: "failed" },
        { kind: "invoice", status: "sent" },
      ]),
    ).toBe("sent");
  });
});

describe("invoiceOwing", () => {
  it("fails closed: an unknown balance is not owing, so no panel is drawn", () => {
    expect(invoiceOwing(null)).toBe(false);
    expect(invoiceOwing(undefined)).toBe(false);
    expect(invoiceOwing(0n)).toBe(false);
    expect(invoiceOwing(1n)).toBe(true);
    expect(
      postedInvoiceNext({
        owing: invoiceOwing(null),
        sendState: "not_sent",
        canSend: true,
        hasRecipient: true,
        canUploadStatement: true,
      }),
    ).toBeNull();
  });
});

describe("invoiceSendState, long histories", () => {
  it("a full window with no invoice row is unknown, never 'not emailed yet'", () => {
    const reminders = Array.from({ length: SEND_ROWS_WINDOW }, () => ({
      kind: "reminder",
      status: "sent",
    }));
    expect(invoiceSendState(reminders)).toBe("unknown");
    expect(invoiceSendState(reminders.slice(1))).toBe("not_sent");
    // An invoice row inside the window still decides.
    expect(invoiceSendState([{ kind: "invoice", status: "sent" }, ...reminders])).toBe("sent");
  });

  it("a full window of invoice rows with none sent or pending is unknown", () => {
    const failed = Array.from({ length: SEND_ROWS_WINDOW }, () => ({
      kind: "invoice",
      status: "failed",
    }));
    expect(invoiceSendState(failed)).toBe("unknown");
  });

  it("the newest row says why it didn't go; a pending row wins over a later failure", () => {
    expect(
      invoiceSendState([
        { kind: "invoice", status: "refused_cap" },
        { kind: "invoice", status: "failed" },
      ]),
    ).toBe("refused");
    expect(
      invoiceSendState([
        { kind: "invoice", status: "failed" },
        { kind: "invoice", status: "pending" },
      ]),
    ).toBe("sending");
  });
});

describe("postedInvoiceNext", () => {
  const base = {
    owing: true,
    sendState: "not_sent" as const,
    canSend: true,
    hasRecipient: true,
    canUploadStatement: true,
  };

  it("a settled invoice has no next step", () => {
    expect(postedInvoiceNext({ ...base, owing: false })).toBeNull();
  });

  it("not emailed yet: Send to the client and the bank statement line", () => {
    const next = postedInvoiceNext(base)!;
    expect(next.sendText).toBe("Not emailed to the client yet.");
    expect(next.send).toEqual({ label: "Send to the client", href: "#send-heading" });
    expect(next.statement?.text).toContain("When the client pays, upload your bank statement");
    expect(next.statement?.href).toBe("/app/collections/statements");
  });

  it("emailed: says so, offers no send button, still never says paid", () => {
    const next = postedInvoiceNext({ ...base, sendState: "sent" })!;
    expect(next.sendText).toBe("Emailed to the client.");
    expect(next.send).toBeNull();
    const all = JSON.stringify(next).toLowerCase();
    expect(all).not.toContain("delivered");
    expect(all).not.toContain("has paid");
    expect(all).not.toContain("paid in full");
  });

  it("a failed email offers Send again; a send in progress offers nothing", () => {
    expect(postedInvoiceNext({ ...base, sendState: "failed" })?.send?.label).toBe("Send again");
    expect(postedInvoiceNext({ ...base, sendState: "failed" })?.sendText).toBe(
      "The email to the client didn't go.",
    );
    const sending = postedInvoiceNext({ ...base, sendState: "sending" })!;
    expect(sending.send).toBeNull();
    expect(sending.sendText).toContain("being sent");
  });

  it("no send button without the role or a contact; no statement line without the role", () => {
    expect(postedInvoiceNext({ ...base, canSend: false })?.send).toBeNull();
    expect(postedInvoiceNext({ ...base, hasRecipient: false })?.send).toBeNull();
    expect(postedInvoiceNext({ ...base, canUploadStatement: false })?.statement).toBeNull();
  });

  it("not set up and limit-refused sends: neutral words, no Send again", () => {
    const off = postedInvoiceNext({ ...base, sendState: "not_configured" })!;
    expect(off.sendText).toContain("Email isn't set up here");
    expect(off.send).toBeNull();
    expect(off.sendText).not.toContain("didn't go");
    const cap = postedInvoiceNext({ ...base, sendState: "refused" })!;
    expect(cap.sendText).toContain("sending limit");
    expect(cap.send).toBeNull();
  });

  it("a send that stays pending says so without a button", () => {
    const next = postedInvoiceNext({ ...base, sendState: "sending" })!;
    expect(next.sendText).toContain("contact support");
    expect(next.send).toBeNull();
  });

  it("unknown send state says nothing about the email", () => {
    const next = postedInvoiceNext({ ...base, sendState: "unknown" })!;
    expect(next.sendText).toBe("");
    expect(next.send).toBeNull();
  });
});

describe("importNextStep", () => {
  it("names the credits this statement left in Suggested and links to the tab", () => {
    const next = importNextStep({ suggested: 3, canOpenMoneyIn: true })!;
    expect(next.label).toBe("3 payments suggested: review them");
    expect(next.href).toBe("/app/collections?tab=suggested");
    expect(next.text).toContain("not recorded as paid");
    expect(importNextStep({ suggested: 1, canOpenMoneyIn: true })?.label).toBe(
      "1 payment suggested: review it",
    );
  });

  it("nothing when none are suggested or the person can't open Money in", () => {
    expect(importNextStep({ suggested: 0, canOpenMoneyIn: true })).toBeNull();
    expect(importNextStep({ suggested: 3, canOpenMoneyIn: false })).toBeNull();
  });
});

describe("components", () => {
  it("ChainSteps draws a link per step with its count, and marks the current one", () => {
    const steps = buildChain({
      current: "invoices",
      appMode: "full",
      canOpen: ALL,
      counts: COUNTS,
    });
    const html = renderToStaticMarkup(<ChainSteps steps={steps} />);
    expect(html).toContain('data-testid="chain-steps"');
    expect(html).toContain('href="/app/unbilled"');
    expect(html).toContain('aria-current="step"');
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toContain("invoices ready to draft (all clients)");
    expect(html).toContain("2 drafts, 5 unpaid");
  });

  it("ChainSteps draws a step without a number as its name only, and nothing for one step", () => {
    const steps = buildChain({
      current: "clients",
      appMode: "full",
      canOpen: ALL,
      counts: { clients: null, toDraft: null, drafts: null, open: null, waiting: null },
    });
    expect(renderToStaticMarkup(<ChainSteps steps={steps} />)).not.toContain("chain-clients-count");
    expect(renderToStaticMarkup(<ChainSteps steps={steps.slice(0, 1)} />)).toBe("");
  });

  it("PostedNextSteps draws the sentence and buttons it is given and nothing else", () => {
    const next = postedInvoiceNext({
      owing: true,
      sendState: "not_sent",
      canSend: true,
      hasRecipient: true,
      canUploadStatement: true,
    })!;
    const html = renderToStaticMarkup(<PostedNextSteps next={next} />);
    expect(html).toContain("Send to the client");
    expect(html).toContain('href="#send-heading"');
    expect(html).toContain("Upload bank statement");
    const quiet = renderToStaticMarkup(
      <PostedNextSteps next={{ sendText: "", send: null, statement: null }} />,
    );
    expect(quiet).toBe("");
  });
});
