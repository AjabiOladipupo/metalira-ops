/**
 * Slice 2.1: staff documents, at 390px and 1440px.
 * - Documents is off until the owner turns it on; then the person's page, People > Documents, Settings >
 *   Document types and the worker's My documents appear.
 * - The owner marks a type as one everybody must have, adds a paper on the wrong person and corrects it:
 *   it is on the right person's page, and closed on the first with who moved it.
 * - The file comes back as a download with a neutral name, never kept by the browser; a program file
 *   renamed to .pdf is refused.
 * - A person is asked for a paper, sends it from the worker app, and it counts once somebody checked it.
 * Seeded with the secret key; the worker signs in through a printed invite and a PIN.
 */
import { createHash } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { addDays, lagosToday } from "../../src/lib/dates";
import { adminClient, anonClient } from "../rls/helpers/supabase";
import {
  addMembership,
  createAccount,
  createOwner,
  NEEDS_SUPABASE,
  signInViaUi,
  supabaseReady,
  uniqueSuffix,
} from "./helpers/auth";
import { linkedHr } from "./helpers/linked-manager";

test.skip(!supabaseReady, NEEDS_SUPABASE);

const NAV = { timeout: 15_000 };
const today = lagosToday();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n", "utf8");
const SHOTS = process.env.STAFF_DOCUMENT_SHOTS;

async function check(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (SHOTS) {
    const width = page.viewportSize()!.width;
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
}

async function seed(label: string) {
  const admin = adminClient();
  const owner = await createOwner(label, `Palmgrove Foods ${uniqueSuffix()}`);
  const people: Record<string, string> = {};
  for (const [i, [first, last]] of [
    ["Musa", "Ibrahim"],
    ["Chidi", "Okafor"],
    ["Ngozi", "Eze"],
  ].entries()) {
    const w = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `PF-000${i + 1}`,
        first_name: first!,
        last_name: last!,
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    expect(w.error).toBeNull();
    people[first!] = w.data!.id;
  }
  return { owner, people };
}

test("documents: turned on, set up, added, corrected and asked for", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  const { owner, people } = await seed(`docs-${testInfo.project.name}`);
  await signInViaUi(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/app/, NAV);

  // Off: no section on the person's page, and the list says who turns it on.
  await page.goto(`/app/people/${people.Musa}?tab=documents`);
  await expect(page.getByRole("heading", { name: "Certificates" })).toBeVisible(NAV);
  await expect(page.getByRole("heading", { name: "Documents", exact: true })).toHaveCount(0);
  await page.goto("/app/people/documents");
  await expect(page.getByText("This part is switched off")).toBeVisible(NAV);

  await page.goto("/app/settings/app#personal-files");
  const toggle = page.getByTestId("staff-part-documents");
  await expect(toggle).toBeVisible(NAV);
  await expect(page.getByText("Our daily backup covers the app's records")).toBeVisible();
  await toggle.click();
  await expect(page.getByTestId("staff-parts-saved")).toHaveText("Documents: on.", NAV);
  await check(page, "1-switch");

  // Everyone must have an ID copy.
  await page.goto("/app/settings/document-types");
  const idCopy = page.getByTestId("document-type").filter({ hasText: "ID copy" });
  await expect(idCopy).toContainText("Restricted", NAV);
  await idCopy.getByRole("button", { name: "Change" }).click();
  const change = idCopy.getByRole("form", { name: "Change ID copy" });
  await change.getByLabel("Who must have it").selectOption("everyone");
  await check(page, "2-types");
  await change.getByRole("button", { name: "Save" }).click();
  await expect(idCopy).toContainText("Everyone must have it", NAV);

  await page.goto("/app/people/documents");
  const list = page.getByTestId("documents-list");
  await expect(list.getByRole("listitem")).toHaveCount(3, NAV);
  await check(page, "3-missing");

  // Chidi's ID goes on Musa by mistake.
  await list.getByRole("link", { name: "Musa Ibrahim" }).click();
  const upload = page.getByTestId("document-upload").filter({ visible: true });
  await expect(upload).toBeVisible(NAV);
  await upload.getByLabel("Type").selectOption({ label: "ID copy" });
  await upload.getByLabel("Expires on (optional)").fill(addDays(today, 20));
  // A program with a new name is found out from its first bytes.
  await upload
    .getByLabel("File")
    .setInputFiles({ name: "id.pdf", mimeType: "application/pdf", buffer: Buffer.from("MZ\x90") });
  await upload.getByRole("button", { name: "Add document" }).click();
  await expect(upload.getByRole("alert")).toContainText("isn't a PDF, PNG or JPEG", NAV);
  await upload
    .getByLabel("File")
    .setInputFiles({ name: "Chidi ID.pdf", mimeType: "application/pdf", buffer: PDF });
  await upload.getByRole("button", { name: "Add document" }).click();
  await expect(page.getByTestId("document-saved")).toHaveText("ID copy added.", NAV);
  const onFile = page.getByTestId("documents-on-file");
  await expect(onFile).toContainText("ID copy", NAV);

  // It opens as a download that says nothing, and the browser keeps no copy.
  const answer = page.waitForResponse((r) => r.url().includes("/documents/file"));
  const download = page.waitForEvent("download");
  await onFile.getByRole("button", { name: "Open ID copy" }).click();
  expect((await download).suggestedFilename()).toBe("document.pdf");
  const response = await answer;
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response.headers()["content-type"]).toBe("application/pdf");
  // The link is the login's own: nobody else's browser opens it.
  const stranger = await browser.newContext({ baseURL });
  const refused = await stranger.request.get(response.url(), { maxRedirects: 0 });
  expect([307, 401]).toContain(refused.status());
  expect(refused.headers()["content-type"] ?? "").not.toContain("pdf");
  await stranger.close();

  await onFile.getByRole("button", { name: /Something is wrong/ }).click();
  const fix = page.getByTestId("correct-document");
  await fix.getByLabel("Who does it belong to?").fill("Chidi");
  await fix.getByRole("button", { name: "Find" }).click();
  await fix.getByRole("button", { name: /Chidi Okafor/ }).click();
  await fix.getByLabel("Reason").fill("This is Chidi's ID");
  await check(page, "4-correct");
  await fix.getByRole("button", { name: "Correct it" }).click();
  await expect(page.getByTestId("documents-on-file")).toHaveCount(0, NAV);
  await page.getByText("History · 1").click();
  await expect(page.getByTestId("documents-history")).toContainText("Wrong person");
  await expect(page.getByTestId("documents-history")).toContainText("This is Chidi's ID");
  await expect(page.getByTestId("documents-history").getByRole("button")).toHaveCount(0);
  await check(page, "5-person-after");
  await page.goto(`/app/people/${people.Chidi}?tab=documents`);
  await expect(page.getByTestId("documents-on-file")).toContainText("ID copy", NAV);
  // The loading screen has gone before the picture.
  await expect(page.getByTestId("documents-on-file")).toBeVisible();
  await check(page, "6-right-person");

  // Musa is asked, and sends his own from his phone.
  await page.goto(`/app/people/${people.Musa}?tab=documents`);
  await page.getByRole("button", { name: "Ask for ID copy" }).click();
  await expect(page.getByTestId("documents-missing")).toContainText("Asked for ID copy", NAV);

  const ownerClient = anonClient();
  await ownerClient.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const invite = await ownerClient.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [people.Musa!],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const phone = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const w = await phone.newPage();
  await w.goto(`/m/invite/${invite.data![0]!.token}`);
  await w.getByLabel("New PIN").fill("482913");
  await w.getByLabel("Type the PIN again").fill("482913");
  await w.getByRole("checkbox", { name: /I have read this/ }).check();
  await w.getByRole("button", { name: "Set PIN and sign in" }).click();
  await expect(w).toHaveURL(/\/m$/, NAV);
  await w.goto("/m/me");
  await w.getByTestId("me-documents-link").click();
  await expect(w).toHaveURL(/\/m\/me\/documents$/, NAV);
  await expect(w.getByText("Your company needs 1 document")).toBeVisible(NAV);
  // The mistake never shows on his side.
  await expect(w.getByTestId("my-documents")).toHaveCount(0);
  await expect(w.getByText("Chidi")).toHaveCount(0);
  if (testInfo.project.name.includes("390")) await check(w, "7-my-documents");
  const send = w.getByTestId("document-upload");
  await send
    .getByLabel("File")
    .setInputFiles({ name: "mine.pdf", mimeType: "application/pdf", buffer: PDF });
  await send.getByRole("button", { name: "Send" }).click();
  await expect(w.getByTestId("my-documents-waiting")).toContainText("Waiting for a check", NAV);
  if (testInfo.project.name.includes("390")) await check(w, "8-my-documents-waiting");

  await page.goto("/app");
  await expect(page.getByText("1 document to check.").first()).toBeVisible(NAV);
  await page.goto("/app/people/documents?list=waiting");
  await page.getByRole("link", { name: "Check it" }).click();
  const waiting = page.getByTestId("documents-waiting");
  await expect(waiting).toBeVisible(NAV);
  await waiting.getByRole("button", { name: "Accept", exact: true }).click();
  await check(page, "9-check");
  await waiting.getByRole("button", { name: "Accept it" }).click();
  await expect(page.getByTestId("documents-on-file")).toContainText("Sent by the person", NAV);
  await expect(page.getByTestId("documents-missing")).toHaveCount(0);

  await w.reload();
  await expect(w.getByTestId("my-documents")).toContainText("ID copy", NAV);
  const theirs = w.waitForEvent("download");
  await w.getByRole("button", { name: "Open ID copy" }).click();
  expect((await theirs).suggestedFilename()).toBe("document.pdf");
  await phone.close();
});

test("somebody in Finance who is a line manager opens their team's papers from My team", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const { owner, people } = await seed(`docs-team-${testInfo.project.name}`);
  const admin = adminClient();
  const finance = await createAccount("docs-finance", "Sade Bello");
  await addMembership(owner.orgId, finance.userId, "finance");
  const membership = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", finance.userId)
    .single();
  const reports = await admin
    .from("workers")
    .update({ line_manager_membership_id: membership.data!.id })
    .eq("id", people.Musa!);
  expect(reports.error).toBeNull();

  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const org = { p_organisation_id: owner.orgId };
  await client.rpc("set_staff_part", { ...org, p_part: "documents", p_enabled: true });
  const type = await client.rpc("save_document_type", {
    ...org,
    p_name: "Training note",
    p_restricted: false,
    p_hr_only: false,
    p_manager_reads: true,
    p_needs_expiry: false,
    p_required_of: "nobody",
  });
  expect(type.error).toBeNull();
  const onMusa = { ...org, p_worker_id: people.Musa!, p_type_id: type.data! };
  const started = await client.rpc("start_worker_document_upload", {
    ...onMusa,
    p_file_ext: "pdf",
  });
  const upload = started.data as { id: string; path: string };
  await admin.storage
    .from("staff-documents")
    .upload(upload.path, PDF, { contentType: "application/pdf" });
  const checked = await admin.rpc("check_worker_document_upload", {
    ...org,
    p_file_id: upload.id,
    p_actor: owner.userId,
    p_size_bytes: PDF.length,
    p_sha256: createHash("sha256").update(PDF).digest("hex"),
  });
  expect(checked.error).toBeNull();
  const added = await client.rpc("add_worker_document", { ...onMusa, p_file_id: upload.id });
  expect(added.error).toBeNull();

  await signInViaUi(page, finance.email, finance.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/team");
  await page
    .getByRole("link", { name: "Documents of Musa Ibrahim" })
    .filter({ visible: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Documents of Musa Ibrahim", exact: true }),
  ).toBeVisible(NAV);
  await expect(page.getByTestId("documents-on-file")).toContainText("Training note", NAV);
  await expect(page.getByTestId("document-upload")).toHaveCount(0);
  await check(page, "10-my-team");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Open Training note/ }).click();
  expect((await download).suggestedFilename()).toBe("document.pdf");
});

// Slice 2.2a: until then a linked manager's own papers could be neither sent nor opened from the manager app.
test("a manager linked to their own record sends their own paper, and opens it", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  const owner = await createOwner(`docs-own-${testInfo.project.name}`, `Own ${uniqueSuffix()}`);
  const { hr, worker } = await linkedHr(owner);
  const client = anonClient();
  await client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  const org = { p_organisation_id: owner.orgId };
  const on = await client.rpc("set_staff_part", { ...org, p_part: "documents", p_enabled: true });
  expect(on.error).toBeNull();
  const type = await client.rpc("save_document_type", {
    ...org,
    p_name: "Proof of address",
    p_needs_expiry: false,
    p_restricted: false,
    p_hr_only: false,
    p_manager_reads: false,
    p_required_of: "everyone",
  });
  expect(type.error).toBeNull();

  await signInViaUi(page, hr.email, hr.password);
  await expect(page).toHaveURL(/\/app/, NAV);
  await page.goto("/app/my-documents");
  await expect(page.getByText("Your company needs 1 document")).toBeVisible(NAV);
  const send = page.getByTestId("document-upload").filter({ visible: true });
  await send
    .getByLabel("File")
    .setInputFiles({ name: "mine.pdf", mimeType: "application/pdf", buffer: PDF });
  await send.getByRole("button", { name: "Send" }).click();
  await expect(page.getByTestId("my-documents-waiting")).toContainText("Waiting for a check", NAV);
  await check(page, "10-linked-manager");

  // Somebody else accepts it, and it is on file for her.
  const admin = adminClient();
  const sent = await admin.from("worker_documents").select("id").eq("worker_id", worker).single();
  expect(sent.error).toBeNull();
  const accepted = await client.rpc("check_worker_document", {
    ...org,
    p_document_id: sent.data!.id,
    p_accept: true,
  });
  expect(accepted.error).toBeNull();
  await page.reload();
  await expect(page.getByTestId("my-documents")).toContainText("Proof of address", NAV);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Open Proof of address" }).click();
  expect((await download).suggestedFilename()).toBe("document.pdf");
  await expect(page).toHaveURL(/\/app\/my-documents/);
});
