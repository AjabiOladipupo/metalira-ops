import { expect, type Page, test } from "@playwright/test";

/** `opensOn`: words of the real screen each role page opens on (slice LP.5). */
const PAGES = [
  // The landing hero is Nigeria in dots and the app itself (slice LP.4), not an ink scene.
  { path: "/", heading: "Your people, pay and business in one place.", opensOn: null },
  {
    path: "/for/owners",
    heading: "Know what your people cost and what their work earns.",
    opensOn: "Tin Can Yard is losing money.",
  },
  { path: "/for/hr", heading: "One record for every worker.", opensOn: "Job and mapping" },
  {
    path: "/for/finance",
    heading: "Payroll you can explain, invoices you can trace.",
    opensOn: "Bank file ready",
  },
  {
    path: "/for/operations",
    heading: "Every shift covered, every clock-in seen.",
    opensOn: "Week of 23 Nov 2026",
  },
  {
    path: "/for/workers",
    heading: "Clock in from your phone, even with no data.",
    opensOn: "Hello, Ibrahim",
  },
  {
    path: "/for/freelancers",
    heading: "Invoice your clients and see who has paid.",
    opensOn: "If you deduct WHT",
  },
] as const;

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

for (const { path, heading, opensOn } of PAGES) {
  test(`${path} renders with its picture of the app and no horizontal scroll`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
    // Each page opens on the app's own screen, a picture nothing in it takes focus in; the
    // cartoon figures are gone from all of them (slices LP.4 and LP.5).
    await expect(page.locator("main svg[data-illustration], main svg[data-figure]")).toHaveCount(0);
    if (opensOn) {
      const picture = page
        .locator("main section")
        .first()
        .locator("[inert]")
        .filter({ hasText: opensOn });
      await expect(picture).toHaveCount(1);
      await expect(picture).toBeVisible();
      await expect(page.getByTestId("role-change")).toHaveCount(3);
    } else {
      await expect(page.getByTestId("nigeria-map")).toBeVisible();
      await expect(page.getByRole("tablist", { name: "Screens of Metalira Ops" })).toBeVisible();
    }
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);

    // Nothing on the page names a payment provider or shows a price.
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/paystack|flutterwave/i);
    await expect(page.getByRole("link", { name: /^(privacy|terms)/i })).toHaveCount(0);
  });
}

test("the landing says it is open to freelancers, and /for/freelancers fits a phone (slice 3.0)", async ({
  page,
}) => {
  await page.goto("/");
  const section = page.locator("#freelancers");
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole("heading", { level: 2 })).toHaveText(
    "Also open to freelancers and sole proprietors",
  );
  await section.getByRole("link", { name: "For freelancers" }).click();
  await expect(page).toHaveURL(/\/for\/freelancers$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Invoice your clients and see who has paid.",
  );
  const main = page.getByRole("main");
  for (const words of ["contract", "rate card", "WHT", "VAT", "bank statement"]) {
    await expect(main, words).toContainText(words);
  }
  await expect(page.locator("#role-cta")).toHaveText(
    "Bring your client list. Leave with your first invoice.",
  );
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  // Amounts stand only in the pictures of an invoice and its payment, each with its sentence for
  // screen readers: nowhere does the page's own copy give a price (slice LP.5).
  const copy = await main.evaluate((el) =>
    [...el.querySelectorAll<HTMLElement>("*")]
      .filter((e) => !e.closest("[inert], .sr-only") && e.checkVisibility())
      .flatMap((e) => [...e.childNodes])
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent)
      .join(" "),
  );
  expect(copy).toContain("rate card");
  expect(copy).not.toMatch(/₦\s?\d|NGN\s?\d/);
});

test("the landing speaks to any organisation, and names no school or hospital (slice LP.3)", async ({
  page,
}) => {
  await page.goto("/");
  const section = page.locator("#organisations");
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole("heading", { level: 2 })).toHaveText(
    "Built for the way your people work",
  );
  await expect(section.getByRole("heading", { level: 3 })).toHaveText([
    "Charities and NGOs",
    "Shops and retail",
    "Factories and warehouses",
    "Offices and professional firms",
    "Security, cleaning and facilities",
    "Staffing and field teams",
  ]);
  await expect(page.getByRole("main")).not.toContainText(/school|clinic|hospital/i);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
});

test("the Lira section presents Lira as live, with the four abilities, and fits the page", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const lira = page.locator("#lira");
  await lira.scrollIntoViewIfNeeded();
  await expect(lira.getByRole("heading", { level: 2 })).toHaveText("Meet Lira");
  await expect(lira.getByText("Available now", { exact: true })).toBeVisible();
  await expect(lira).not.toContainText(/coming soon/i);
  const tabs = lira.getByRole("tab");
  await expect(tabs).toHaveText([
    /Today's attendance/,
    /Payroll check/,
    /Invoice draft/,
    /Rota gaps/,
  ]);
  for (let i = 0; i < 4; i++) {
    expect((await tabs.nth(i).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  // A person can pick an ability with the keyboard.
  await tabs.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(1)).toBeFocused();
  await expect(lira.getByRole("tabpanel")).toContainText("Check November payroll");
  await expect(lira).toContainText("waits for you to confirm");
  await expect(lira).toContainText("It never moves money.");
  // Nothing happens until Confirm is pressed, as in the app.
  const panel = lira.getByRole("tabpanel");
  await expect(panel).toContainText("Nothing changes until you press Confirm.");
  await panel.getByRole("button", { name: "Confirm" }).click();
  await expect(panel).toContainText("Submitted. Waiting for a second approver.");
  const text = await lira.innerText();
  // Amounts in the demo are sample payroll and invoice figures, never a price for Metalira.
  expect(text).not.toMatch(/NGN|\b20\d\d\b|\bsms\b|whatsapp|paystack|flutterwave|monnify/i);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);

  // The section's own width never exceeds the viewport, with the 16px gutter on phones.
  const box = (await lira.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  if (testInfo.project.name === "mobile-390") {
    await page.getByRole("button", { name: "Open menu" }).click();
    await page
      .getByRole("navigation", { name: "Menu" })
      .getByRole("link", { name: "Lira" })
      .click();
  } else {
    await page
      .getByRole("navigation", { name: "Site" })
      .getByRole("link", { name: "Lira" })
      .click();
  }
  await expect(page).toHaveURL(/\/#lira$/);
});

test("manager role pages carry a Lira card; the workers page does not", async ({ page }) => {
  for (const { path } of PAGES.filter((p) => p.path !== "/" && p.path !== "/for/workers")) {
    await page.goto(path);
    const card = page.getByTestId("lira-card");
    await expect(card, path).toBeVisible();
    await expect(card.getByText("Available now", { exact: true })).toBeVisible();
    await expect(card).not.toContainText(/coming soon/i);
    await expect(card.getByRole("link", { name: "Meet Lira" })).toHaveAttribute("href", "/#lira");
    expect(await horizontalOverflow(page), path).toBeLessThanOrEqual(0);
  }
  await page.goto("/for/workers");
  await expect(page.getByTestId("lira-card")).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText("Lira");
});

test("every Start setup and Set up your organisation link goes to sign-up", async ({ page }) => {
  for (const { path } of PAGES) {
    await page.goto(path);
    const ctas = page.getByRole("link", { name: /^(start setup|set up your organisation)$/i });
    const count = await ctas.count();
    expect(count, path).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      await expect(ctas.nth(i)).toHaveAttribute("href", "/sign-up");
    }
  }
  await page.goto("/");
  await page.getByRole("banner").getByRole("link", { name: "Start setup" }).click();
  await expect(page).toHaveURL(/\/sign-up$/);
});

test("the pilot section shows no prices and the header links to it", async ({ page }, testInfo) => {
  await page.goto("/");
  const pilot = page.locator("#pilot");
  await expect(pilot.getByRole("heading", { level: 2 })).toHaveText(
    "Pay for the people who worked",
  );
  await expect(pilot).toContainText("Free during the pilot.");
  expect(await pilot.innerText()).not.toMatch(/₦\s?\d|NGN\s?\d|\d+\s?naira/i);
  await expect(page.locator("#pricing")).toHaveCount(0);

  if (testInfo.project.name === "mobile-390") {
    await page.getByRole("button", { name: "Open menu" }).click();
    await page
      .getByRole("navigation", { name: "Menu" })
      .getByRole("link", { name: "Pilot" })
      .click();
  } else {
    await page
      .getByRole("navigation", { name: "Site" })
      .getByRole("link", { name: "Pilot" })
      .click();
  }
  await expect(page).toHaveURL(/\/#pilot$/);
  await expect(page.getByRole("link", { name: "Pricing" })).toHaveCount(0);
});

test("the workers page sends workers to their employer and to worker sign-in", async ({ page }) => {
  await page.goto("/for/workers");
  await expect(
    page.getByRole("heading", { name: "Ask your employer for an invite" }),
  ).toBeVisible();
  const signIn = page.getByRole("link", { name: "Worker sign-in" });
  await expect(signIn.first()).toHaveAttribute("href", "/m/sign-in");
  await expect(page.getByRole("main").getByRole("link", { name: "Start setup" })).toHaveCount(0);
  await signIn.first().click();
  await expect(page).toHaveURL(/\/m\/sign-in$/);
});

test("the role pages are reachable from the header", async ({ page }, testInfo) => {
  await page.goto("/");
  if (testInfo.project.name === "mobile-390") {
    await page.getByRole("button", { name: "Open menu" }).click();
    await page
      .getByRole("navigation", { name: "Menu" })
      .getByRole("link", { name: "For HR" })
      .click();
  } else {
    await page
      .getByRole("banner")
      .getByRole("button", { name: "For each role", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "For HR" }).click();
  }
  await expect(page).toHaveURL(/\/for\/hr$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("One record for every worker.");
});

test("dark mode renders the landing and role pages", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  for (const { path, opensOn } of [PAGES[0], PAGES[5]]) {
    await page.goto(path);
    await expect(page.locator("html")).toHaveClass(/dark/);
    const colours = await page.evaluate(() => ({
      body: getComputedStyle(document.body).backgroundColor,
      heading: getComputedStyle(document.querySelector("h1")!).color,
    }));
    expect(colours).toEqual({ body: "rgb(10, 10, 10)", heading: "rgb(250, 250, 250)" });
    await expect(
      opensOn
        ? page.locator("main section").first().locator("[inert]")
        : page.getByTestId("nigeria-map"),
    ).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  }
});

test("the product tabs show the app's own screens, one at a time, by click and by keyboard (slice LP.4)", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const product = page.locator("#product");
  const tabs = product.getByRole("tab");
  await expect(tabs).toHaveText([
    "Rota",
    "Clock-in",
    "Timesheets",
    "Payroll",
    "Invoices",
    "Profit by site",
    "Home",
  ]);
  const panel = product.getByRole("tabpanel");
  await expect(panel).toHaveCount(1);
  await expect(panel).toContainText("Week of 23 Nov 2026");
  const height = (await product.locator(".product-frame").boundingBox())!.height;
  await tabs.first().focus();
  await expect(async () => {
    await tabs.first().focus();
    await page.keyboard.press("ArrowLeft");
    await expect(tabs.last()).toHaveAttribute("aria-selected", "true", { timeout: 500 });
  }).toPass();
  await expect(tabs.last()).toBeFocused();
  await expect(panel).toContainText("Needs you today");
  await tabs.nth(3).click();
  await expect(panel).toContainText("Run November 2026 payroll");
  await expect(panel).toContainText("A different person must approve it");
  // The frame keeps its height, so nothing below it moves, and the page never scrolls sideways.
  expect((await product.locator(".product-frame").boundingBox())!.height).toBe(height);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  // It is a picture: nothing in it takes focus.
  await expect(panel.locator("[inert]")).toHaveCount(1);
});

test("the footer has who it's for, product and legal columns, and the company line (slice LP.1)", async ({
  page,
}) => {
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  await expect(footer.getByTestId("footer-column")).toHaveCount(3);
  await expect(footer.getByRole("heading", { level: 2 })).toHaveText([
    "Who it's for",
    "Product",
    "Legal",
  ]);
  const legal = footer.getByRole("navigation", { name: "Legal" }).getByRole("link");
  await expect(legal).toHaveText(["Worker privacy notice", "Data processing agreement"]);
  await expect(
    footer.getByRole("navigation", { name: "Who it's for" }).getByRole("link"),
  ).toHaveCount(6);
  await expect(footer.getByRole("navigation", { name: "Product" }).getByRole("link")).toHaveText([
    "Lira",
    "Sign in",
    "Start setup",
  ]);
  await expect(footer).toContainText(
    "Metalira Ops is a product of Meta Lira Technology LTD, Lagos.",
  );
  await expect(footer.getByRole("group", { name: "Theme" })).toBeVisible();
  for (const link of await footer.getByRole("link").all()) {
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
});

test("sitemap and robots list the public pages", async ({ request }) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const { path } of PAGES.slice(1)) expect(sitemap).toContain(`${path}</loc>`);
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /app/");
  expect(robots).toContain("Disallow: /m/");
  expect(robots).toContain("Disallow: /design-system");
  expect(robots).toContain("Sitemap: ");
  const og = await request.get("/opengraph-image");
  expect(og.status()).toBe(200);
  expect(og.headers()["content-type"]).toContain("image/png");
});

test("at 360px the header fits with 44px controls, and a role page's back arrow comes before its picture", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390", "Phone widths only.");
  await page.setViewportSize({ width: 360, height: 780 });
  // /for/workers last: the checks below read its page.
  const ordered = [
    ...PAGES.filter((p) => p.path !== "/for/workers"),
    ...PAGES.filter((p) => p.path === "/for/workers"),
  ];
  for (const { path } of ordered) {
    await page.goto(path);
    expect(await horizontalOverflow(page), path).toBeLessThanOrEqual(0);
  }
  const header = page.getByRole("banner");
  for (const control of [
    header.getByRole("link", { name: "Start setup" }),
    header.getByRole("button", { name: /^Theme: / }),
    header.getByRole("button", { name: "Open menu" }),
  ]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  // Footer role links are 44px tall touch targets.
  const footerLink = page.getByRole("contentinfo").getByRole("link", { name: "For HR" });
  expect((await footerLink.boundingBox())?.height).toBeGreaterThanOrEqual(44);

  // /for/workers was the last page visited: the picture sits below the copy, as on the landing.
  const back = await page.getByTestId("back-link").boundingBox();
  const picture = await page.locator("main section").first().locator("[inert]").boundingBox();
  expect(back!.y).toBeLessThan(picture!.y);
  // The closing call to action is a button-sized link, like the hero's.
  const ctas = page.getByRole("main").getByRole("link", { name: "Worker sign-in" });
  await expect(ctas).toHaveCount(2);
  expect((await ctas.nth(1).boundingBox())?.height).toBeGreaterThanOrEqual(44);
});
