import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../rls/helpers/supabase";
import { seedGoldenUnbilled } from "../rls/helpers/unbilled";

import {
  NEEDS_SUPABASE,
  addMembership,
  createAccount,
  createOwner,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";

/**
 * Lira stage 2, slice L2.2 (docs/LIRA.md "How a card works"): a manager asks, Lira proposes a
 * change as a card, and only the person's Confirm click makes it, through the screen's own spec,
 * audited with channel `lira`. The model here is the scripted test model
 * (src/server/lira/test-model.ts), switched on for this browser only by a cookie; it understands
 * "propose <capability> <JSON input>". The other stage 1 specs keep Lira "not connected".
 *
 * Tampered, expired and reused cards are refused by the database (tests/rls/lira-cards.test.ts)
 * and by the confirm path (tests/unit/lira/cards.test.ts).
 */

test.skip(!supabaseReady, NEEDS_SUPABASE);

const PORT = Number(process.env.PORT ?? 3000);
const BASE = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

async function useTestModel(page: Page) {
  await page.context().addCookies([{ name: "metalira-lira-test-model", value: "1", url: BASE }]);
}

async function turnLiraOn(orgId: string) {
  // The owner's switch is covered by tests/e2e/lira.spec.ts; here it is set directly.
  const { error } = await adminClient()
    .from("organisations")
    .update({ lira_enabled: true })
    .eq("id", orgId);
  if (error) throw new Error(error.message);
}

async function ask(page: Page, question: string) {
  await page.getByRole("button", { name: "Ask Lira" }).click();
  const panel = page.getByTestId("lira-panel");
  await panel.getByRole("textbox", { name: "Your question" }).fill(question);
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  return panel;
}

test("ask, see the card, confirm: the client is added and audited as lira", async ({ page }) => {
  test.setTimeout(120_000);
  const owner = await createOwner("lira-card", `Lira Card Co ${uniqueSuffix()}`);
  await turnLiraOn(owner.orgId);
  await useTestModel(page);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const name = `Coastline Logistics ${uniqueSuffix()}`;
  const panel = await ask(
    page,
    `propose clients.quick_add ${JSON.stringify({
      name,
      billingEmail: "accounts@coastline.example",
      siteName: "Apapa Warehouse 3",
    })}`,
  );

  const card = panel.getByTestId("lira-card");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText(`Adds ${name} with 1 contact and 1 site.`);
  await expect(card).toContainText("Apapa Warehouse 3");
  await expect(panel.getByText("Here is a card for that.", { exact: false })).toBeVisible();

  // Nothing has changed before the click.
  const admin = adminClient();
  const before = await admin
    .from("clients")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("name", name);
  expect(before.data).toEqual([]);

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByTestId("lira-card-state")).toHaveText("Client added.", {
    timeout: 20_000,
  });
  await expect(card.getByRole("button", { name: "Confirm" })).toHaveCount(0);

  const { data: clients } = await admin
    .from("clients")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("name", name);
  expect(clients).toHaveLength(1);
  const clientId = clients![0]!.id;

  const { data: audit } = await admin
    .from("audit_log")
    .select("action, channel, actor_id")
    .eq("organisation_id", owner.orgId)
    .eq("entity_id", clientId);
  expect(audit!.length).toBeGreaterThan(0);
  for (const row of audit!) {
    expect(row.channel, row.action).toBe("lira");
    expect(row.actor_id, row.action).toBe(owner.userId);
  }
  // The contact and the site written in the same change are audited as lira too.
  // Only this client's rows: the company's own Head office site, made at sign-up, is audited
  // `system` and isn't part of the card.
  const [{ data: contacts }, { data: sites }] = await Promise.all([
    admin.from("client_contacts").select("id").eq("client_id", clientId),
    admin.from("sites").select("id").eq("client_id", clientId).eq("name", "Apapa Warehouse 3"),
  ]);
  expect(contacts).toHaveLength(1);
  expect(sites).toHaveLength(1);
  const { data: related } = await admin
    .from("audit_log")
    .select("entity, channel")
    .eq("organisation_id", owner.orgId)
    .in("entity_id", [contacts![0]!.id, sites![0]!.id]);
  expect([...new Set(related!.map((r) => r.entity))].sort()).toEqual(["client_contacts", "sites"]);
  expect(related!.every((r) => r.channel === "lira")).toBe(true);

  // The link on the card opens the new client.
  await card.getByRole("link", { name: "Open the client" }).click();
  await expect(page).toHaveURL(new RegExp(`/app/clients/${clientId}`));
});

test("a role that can't make the change gets no card, and Cancel changes nothing", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const owner = await createOwner("lira-card-fin", `Lira Card Fin ${uniqueSuffix()}`);
  await turnLiraOn(owner.orgId);
  const finance = await createAccount("lira-card-finance", "Test Finance");
  await addMembership(owner.orgId, finance.userId, "finance");
  await useTestModel(page);
  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const name = `Refused Ltd ${uniqueSuffix()}`;
  const panel = await ask(page, `propose clients.quick_add ${JSON.stringify({ name })}`);
  // Finance can't add clients, so no propose tool exists for it and no card is made.
  await expect(panel.getByText("Test model:", { exact: false })).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByTestId("lira-card")).toHaveCount(0);

  // Finance may add a contact: a card, cancelled, writes nothing.
  const { data: client, error } = await adminClient()
    .from("clients")
    .insert({ organisation_id: owner.orgId, name: `Greenfield ${uniqueSuffix()}` })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  await panel.getByRole("textbox", { name: "Your question" }).fill(
    `propose contacts.add ${JSON.stringify({
      clientId: client.id,
      name: "Kemi Lawal",
      email: "kemi@greenfield.example",
      role: "approver",
    })}`,
  );
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  const card = panel.getByTestId("lira-card");
  await expect(card).toContainText("Adds Kemi Lawal as the primary approver contact.", {
    timeout: 20_000,
  });
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(card.getByTestId("lira-card-state")).toHaveText("Cancelled. Nothing changed.");
  const { data: contacts } = await adminClient()
    .from("client_contacts")
    .select("id")
    .eq("client_id", client.id);
  expect(contacts).toEqual([]);
});

test("draft invoices from unbilled work through a card: drafts only, audited as lira", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const owner = await createOwner("lira-card-drafts", `Lira Drafts Co ${uniqueSuffix()}`);
  const golden = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.userId } });
  await turnLiraOn(owner.orgId);
  await useTestModel(page);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });

  const panel = await ask(
    page,
    `propose invoices.draft_from_unbilled ${JSON.stringify({
      upTo: "2026-10-31",
      clientIds: [golden.coastline.clientId, golden.marina.clientId],
    })}`,
  );
  const card = panel.getByTestId("lira-card");
  await expect(card).toContainText("Drafts 2 invoices for ₦1,091,662.50", { timeout: 30_000 });

  const admin = adminClient();
  const none = await admin.from("invoices").select("id").eq("organisation_id", owner.orgId);
  expect(none.data).toEqual([]);

  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByTestId("lira-card-state")).toHaveText(
    "2 draft invoices made. Nothing is posted or sent.",
    { timeout: 30_000 },
  );

  const { data: invoices } = await admin
    .from("invoices")
    .select("id, lifecycle, number")
    .eq("organisation_id", owner.orgId);
  expect(invoices).toHaveLength(2);
  for (const invoice of invoices!) {
    expect(invoice.lifecycle).toBe("draft");
    expect(invoice.number).toBeNull();
  }
  const { data: sends } = await admin
    .from("invoice_sends")
    .select("id")
    .eq("organisation_id", owner.orgId);
  expect(sends).toEqual([]);

  const { data: audit } = await admin
    .from("audit_log")
    .select("action, channel, actor_id")
    .eq("organisation_id", owner.orgId)
    .eq("entity", "invoices")
    .in(
      "entity_id",
      invoices!.map((i) => i.id),
    );
  // The drafting events, plus the row triggers' own insert and update rows: all lira.
  expect(audit!.filter((r) => r.action === "invoice.drafted")).toHaveLength(2);
  for (const row of audit!) expect(row.channel, row.action).toBe("lira");
  // The drafting events name the person. (The row triggers' rows inside the secret-key function
  // have no signed-in user, exactly as when the Unbilled screen drafts.)
  for (const row of audit!.filter((r) => r.action === "invoice.drafted")) {
    expect(row.actor_id).toBe(owner.userId);
  }
});
