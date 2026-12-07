import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import mongoose from "mongoose";
import { Property, User } from "../src/models.js";

const apiUrl = "http://127.0.0.1:4001/api";
const fixturePath = resolve(".playwright", "fixture.json");
async function addTestId(kind: "propertyIds" | "userIds", id: string) {
  const current = JSON.parse(await readFile(fixturePath, "utf8")) as { propertyIds?: string[]; userIds?: string[] };
  current[kind] ??= [];
  if (!current[kind].includes(id)) current[kind].push(id);
  await writeFile(fixturePath, JSON.stringify(current));
}

let fixture: {
  city: string;
  propertyIds: string[];
  detailId: string;
  detailTitle: string;
};

test.beforeAll(async () => {
  fixture = JSON.parse(
    await readFile(resolve(".playwright", "fixture.json"), "utf8"),
  ) as typeof fixture;
});

test("homepage renders navigation and featured records from the real API", async ({
  page,
}) => {
  const apiResponses: number[] = [];
  const pageErrors: string[] = [];
  const resourceConsoleErrors: string[] = [];
  const failedRequests: { url: string; errorText: string }[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/api/properties?"))
      apiResponses.push(response.status());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") resourceConsoleErrors.push(message.text());
  });
  page.on("requestfailed", (request) =>
    failedRequests.push({
      url: request.url(),
      errorText: request.failure()?.errorText ?? "unknown",
    }),
  );

  await page.goto("/");
  await expect(page.getByRole("heading", { name: /come home/i })).toBeVisible();
  await expect(page.getByRole("navigation").getByRole("link", { name: "Buy" })).toBeVisible();
  await expect(
    page.locator(`a.property-card[href="/property/${fixture.detailId}"]`),
  ).toBeVisible();
  expect(apiResponses).toContain(200);
  expect(pageErrors).toEqual([]);
  const nonCanceledFailures = failedRequests.filter(
    (request) => request.errorText !== "net::ERR_ABORTED",
  );
  const localFailures = nonCanceledFailures.filter(
    (request) => new URL(request.url).origin === new URL(page.url()).origin,
  );
  expect(localFailures).toEqual([]);
  const blockedHosts = Array.from(
    new Set(nonCanceledFailures.map((request) => new URL(request.url).host)),
  );
  const knownExternalAssets = new Set([
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "images.unsplash.com",
  ]);
  for (const host of blockedHosts) {
    test.info().annotations.push({
      type: "external-asset-blocked-by-environment",
      description: host,
    });
  }
  expect(
    blockedHosts.every((host) => knownExternalAssets.has(host)),
    `unexpected failed external assets: ${blockedHosts.join(", ")}`,
  ).toBe(true);
  const unexpectedConsoleErrors = resourceConsoleErrors.filter(
    (message) => !message.includes("Failed to load resource: net::ERR_"),
  );
  expect(unexpectedConsoleErrors, `unexpected browser console errors: ${resourceConsoleErrors.join(" | ")}`).toEqual([]);
});

test("property search applies filters and sorting to URL and live results", async ({
  page,
}) => {
  const searchUrl = `/search?city=${encodeURIComponent(fixture.city)}&type=buy&category=Apartment&sort=price_desc`;
  await page.goto(searchUrl);
  await expect(page.getByText("2 places found")).toBeVisible();
  const cards = page.locator(".results-grid a.property-card");
  await expect(cards).toHaveCount(2);
  const initialPrices = await cards.locator(".property-info > strong").allTextContents();
  expect(initialPrices[0]).toContain("25,00,000");

  await page.getByLabel("Sort by").selectOption("price_asc");
  await expect(page).toHaveURL(/sort=price_asc/);
  await expect(cards.first()).toHaveAttribute(
    "href",
    `/property/${fixture.propertyIds[0]}`,
  );
  await page.getByLabel("Sort by").selectOption("price_desc");
  await expect(page).toHaveURL(/sort=price_desc/);
  await expect(cards.first()).toHaveAttribute(
    "href",
    `/property/${fixture.propertyIds[1]}`,
  );

  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByLabel("Max price (₹)").fill("1600000");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/maxPrice=1600000/);
  await expect(page.getByText("1 place found")).toBeVisible();
  await expect(cards).toHaveCount(1);

  await page.getByLabel("Sort by").selectOption("price_asc");
  await expect(page).toHaveURL(/sort=price_asc/);
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute(
    "href",
    `/property/${fixture.propertyIds[0]}`,
  );

  const persistedUrl = page.url();
  await page.reload();
  await expect(page).toHaveURL(persistedUrl);
  await expect(page.getByText("1 place found")).toBeVisible();
  await expect(cards).toHaveCount(1);
});

test("empty search results show an honest empty state", async ({ page }) => {
  await page.goto(`/search?city=${encodeURIComponent(`${fixture.city}-missing`)}`);
  await expect(page.getByText("0 places found")).toBeVisible();
  await expect(page.getByRole("heading", { name: "No places found yet." })).toBeVisible();
});

test("valid published property detail is rendered from the real API", async ({
  page,
}) => {
  let detailStatus: number | undefined;
  page.on("response", (response) => {
    if (response.url().endsWith(`/api/properties/${fixture.detailId}`))
      detailStatus = response.status();
  });
  await page.goto(`/property/${fixture.detailId}`);
  await expect(page.getByRole("heading", { name: fixture.detailTitle })).toBeVisible();
  expect(detailStatus).toBe(200);
});

test("unknown property id shows an honest not-found state", async ({ page }) => {
  const response = await page.goto("/property/000000000000000000000001");
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "This home isn't available." }),
  ).toBeVisible();
});

test("API network failure shows a useful home-page state without crashing", async ({
  page,
}) => {
  await page.route("**/api/properties?featured=true**", (route) =>
    route.abort(),
  );
  await page.goto("/");
  await expect(
    page.getByText("Listings will appear here once the EstateNest service is connected."),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: /come home/i })).toBeVisible();
});

test("mobile navigation opens and the homepage fits a narrow viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Toggle navigation" })).toBeVisible();
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await expect(page.getByRole("navigation").getByRole("link", { name: "Buy" })).toBeVisible();
  await expect(page.getByRole("navigation").getByRole("link", { name: "Log in" })).toBeVisible();
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);

  await page.goto("/register");
  await expect(page.getByLabel("Your name")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create account" })).toBeVisible();
  const authWidths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(authWidths.document).toBeLessThanOrEqual(authWidths.viewport);
});

test("buyer saves a property and sends an inquiry that appears in its advertiser inbox", async ({ page }) => {
  const advertiserEmail = `browser-advertiser-${randomUUID()}@example.invalid`;
  const buyerEmail = `browser-buyer-${randomUUID()}@example.invalid`;
  const password = `Marketplace-${randomUUID()}-Pass`;
  const advertiser = await page.request.post(`${apiUrl}/auth/register`, { data: { name: "Inbox Advertiser", email: advertiserEmail, password } });
  const advertiserBody = await advertiser.json() as { user?: { id?: string } };
  expect(advertiser.status()).toBe(201);
  if (!advertiserBody.user?.id) throw new Error("Advertiser registration returned no user ID.");
  await addTestId("userIds", advertiserBody.user.id);
  const buyer = await page.request.post(`${apiUrl}/auth/register`, { data: { name: "Marketplace Buyer", email: buyerEmail, password } });
  const buyerBody = await buyer.json() as { user?: { id?: string } };
  expect(buyer.status()).toBe(201);
  if (!buyerBody.user?.id) throw new Error("Buyer registration returned no user ID.");
  await addTestId("userIds", buyerBody.user.id);

  const uri = process.env.MONGODB_TEST_URI;
  const database = process.env.MONGODB_TEST_DB_NAME;
  if (!uri || !database || !/_test$/i.test(database)) throw new Error("Marketplace fixture requires a dedicated *_test database.");
  await mongoose.connect(uri, { dbName: database, serverSelectionTimeoutMS: 7000 });
  let propertyId = "";
  try {
    await Promise.all([
      User.updateOne({ _id: advertiserBody.user.id }, { $set: { role: "advertiser", verifiedAt: new Date() } }),
      User.updateOne({ _id: buyerBody.user.id }, { $set: { verifiedAt: new Date() } }),
    ]);
    const property = await Property.create({ owner: advertiserBody.user.id, title: "Buyer workflow home", description: "A real published listing for testing favorites and advertiser inquiries.", transactionType: "buy", propertyType: "Apartment", city: "Buyer Workflow City", locality: "Marketplace Quarter", price: 5_200_000, area: 930, status: "published" });
    propertyId = property.id;
  } finally { await mongoose.disconnect(); }
  await addTestId("propertyIds", propertyId);

  await page.goto("/login");
  await page.getByLabel("Email address").fill(buyerEmail);
  await page.getByLabel("Password").fill(password);
  const buyerLogin = page.waitForResponse(response => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await buyerLogin).status()).toBe(200);
  await page.goto(`/property/${propertyId}`);
  await page.getByRole("button", { name: "Save home" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await page.goto("/favorites");
  await expect(page.getByRole("heading", { name: "Favorites" })).toBeVisible();
  await expect(page.getByText("Buyer workflow home")).toBeVisible();
  await page.goto(`/property/${propertyId}`);
  await page.getByLabel("Your name").fill("Marketplace Buyer");
  await page.getByLabel("Email address").fill(buyerEmail);
  await page.getByLabel("Phone number").fill("9876543210");
  await page.getByLabel("Your message").fill("Please share the available viewing times.");
  await page.getByLabel(/I agree to be contacted/).check();
  const inquiry = page.waitForResponse(response => new URL(response.url()).pathname === "/api/inquiries");
  await page.getByRole("button", { name: "Send inquiry" }).click();
  expect((await inquiry).status()).toBe(201);
  await expect(page.getByText("Your message is on its way.")).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/login");
  await page.getByLabel("Email address").fill(advertiserEmail);
  await page.getByLabel("Password").fill(password);
  const advertiserLogin = page.waitForResponse(response => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await advertiserLogin).status()).toBe(200);
  await page.goto("/advertiser/inquiries");
  await expect(page.getByRole("heading", { name: "Property inquiries" })).toBeVisible();
  await expect(page.getByText(buyerEmail)).toBeVisible();
  await page.getByLabel("Status").selectOption("contacted");
  await expect(page.getByLabel("Status")).toHaveValue("contacted");
});
