import "dotenv/config";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import mongoose from "mongoose";
import { expect, request as playwrightRequest, test } from "@playwright/test";
import { Property, User } from "../src/models.js";

const apiUrl = "http://127.0.0.1:4001/api";
const fixturePath = resolve(".playwright", "fixture.json");
const password = `Estate-${randomUUID()}-Pass`;
const loginEmail = `browser-login-${randomUUID()}@example.invalid`;

async function addUserToCleanup(userId: string) {
  if (!/^[a-f\d]{24}$/i.test(userId))
    throw new Error("Auth API returned an invalid user ID.");
  const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as {
    userIds?: string[];
  };
  fixture.userIds ??= [];
  if (!fixture.userIds.includes(userId)) fixture.userIds.push(userId);
  await writeFile(fixturePath, JSON.stringify(fixture));
}

async function addPropertyToCleanup(propertyId: string) {
  if (!/^[a-f\d]{24}$/i.test(propertyId)) throw new Error("Property API returned an invalid listing ID.");
  const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as { propertyIds?: string[]; userIds?: string[] };
  fixture.propertyIds ??= [];
  if (!fixture.propertyIds.includes(propertyId)) fixture.propertyIds.push(propertyId);
  await writeFile(fixturePath, JSON.stringify(fixture));
}

async function seedAccount(page: import("@playwright/test").Page, name: string, email: string, accountPassword: string) {
  const response = await page.request.post(`${apiUrl}/auth/register`, { data: { name, email, password: accountPassword } });
  const body = (await response.json()) as { user?: { id?: string } };
  if (response.status() !== 201 || !body.user?.id) throw new Error(`Could not seed E2E account; API returned ${response.status()}.`);
  await addUserToCleanup(body.user.id);
  return body.user.id;
}

async function updateUserForTest(userId: string, update: Record<string, unknown>) {
  const uri = process.env.MONGODB_TEST_URI;
  const database = process.env.MONGODB_TEST_DB_NAME;
  if (!uri || !database || !/_test$/i.test(database)) throw new Error("E2E auth fixture requires a dedicated *_test database.");
  await mongoose.connect(uri, { dbName: database, serverSelectionTimeoutMS: 7000 });
  try { await User.updateOne({ _id: userId }, update); }
  finally { await mongoose.disconnect(); }
}

test.beforeAll(async () => {
  const api = await playwrightRequest.newContext();
  try {
    const response = await api.post(`${apiUrl}/auth/register`, {
      data: {
        name: "E2E Login User",
        email: loginEmail,
        password,
      },
    });
    const body = (await response.json().catch(() => null)) as
      | { user?: { id?: string } }
      | null;
    if (response.status() !== 201 || !body?.user?.id)
      throw new Error(`Could not seed login user; API returned ${response.status()}.`);
    await addUserToCleanup(body.user.id);
    const uri = process.env.MONGODB_TEST_URI;
    const database = process.env.MONGODB_TEST_DB_NAME;
    if (!uri || !database || !/_test$/i.test(database))
      throw new Error("E2E auth fixture requires a dedicated *_test database.");
    await mongoose.connect(uri, { dbName: database, serverSelectionTimeoutMS: 7000 });
    try {
      await User.updateOne({ _id: body.user.id }, { $set: { verifiedAt: new Date() }, $unset: { verificationTokenHash: 1, verificationExpiresAt: 1 } });
    } finally {
      await mongoose.disconnect();
    }
  } finally {
    await api.dispose();
  }
});

test("registration and login pages render with accessible fields and links", async ({
  page,
}) => {
  await page.goto("/register");
  await expect(
    page.getByRole("heading", { name: "Make yourself at home." }),
  ).toBeVisible();
  for (const label of ["Your name", "Email address", "Password", "Confirm password"])
    await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/login",
  );

  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Welcome home." })).toBeVisible();
  await expect(page.getByLabel("Email address")).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Create an account" }),
  ).toHaveAttribute("href", "/register");
});

test("registration validates required fields, email, password, and confirmation", async ({
  page,
}) => {
  await page.goto("/register");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator("#name-error")).toHaveText(
    "Enter at least 2 characters for your name.",
  );
  await expect(page.locator("#email-error")).toHaveText(
    "Enter your email address.",
  );
  await expect(page.locator("#password-error")).toHaveText(
    "Use at least 10 characters.",
  );

  await page.locator("#name").fill("Valid Name");
  await page.locator("#email").fill("not-an-email");
  await page.locator("#password").fill("short");
  await page.locator("#confirmPassword").fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator("#email-error")).toHaveText(
    "Enter a valid email address.",
  );
  await expect(page.locator("#password-error")).toHaveText(
    "Use at least 10 characters.",
  );

  await page.locator("#email").fill("valid@example.invalid");
  await page.locator("#password").fill("Long-enough-password");
  await page.locator("#confirmPassword").fill("Different-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator("#confirmPassword-error")).toHaveText(
    "Your passwords don't match.",
  );
});

test("registration succeeds against MongoDB and duplicate email is rejected", async ({
  page,
}) => {
  const email = `browser-register-${randomUUID()}@example.invalid`;
  const formPassword = `Register-${randomUUID()}-Pass`;
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Browser Registration");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(formPassword);
  await page.getByLabel("Confirm password").fill(formPassword);

  const registrationResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/register",
  );
  await page.getByRole("button", { name: "Create account" }).click();
  const response = await registrationResponse;
  const body = (await response.json()) as { user: { id: string } };
  if (response.status() === 201) await addUserToCleanup(body.user.id);
  expect(response.status()).toBe(201);
  await expect(page).toHaveURL(new RegExp(`/verify-email\\?email=${encodeURIComponent(email)}`));
  await expect(page.getByRole("heading", { name: "Verify your email." })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("email delivery is not configured. Verification instructions were not sent");

  const storage = await page.evaluate(() => ({
    local: localStorage.length,
    session: sessionStorage.length,
    cookies: document.cookie,
  }));
  expect(storage).toEqual({ local: 0, session: 0, cookies: "" });

  await page.goto("/register");
  await page.getByLabel("Your name").fill("Browser Registration");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(formPassword);
  await page.getByLabel("Confirm password").fill(formPassword);
  const duplicateResponse = page.waitForResponse(
    (candidate) => new URL(candidate.url()).pathname === "/api/auth/register",
  );
  await page.getByRole("button", { name: "Create account" }).click();
  expect((await duplicateResponse).status()).toBe(409);
  await expect(page.getByRole("alert")).toHaveText(
    "Unable to create an account with those details.",
  );
});

test("valid login is accepted and redirects to the home page", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(loginEmail);
  await page.getByLabel("Password").fill(password);
  const loginResponse = page.waitForResponse(
    (response) => response.url() === `${apiUrl}/auth/login`,
  );
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await loginResponse).status()).toBe(200);
  await expect(page).toHaveURL("http://127.0.0.1:5175/");
  await expect(page.getByRole("link", { name: "My account" })).toBeVisible();
});

test("verified user onboards as advertiser and manages a saved draft on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("Email address").fill(loginEmail);
  await page.getByLabel("Password").fill(password);
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await login).status()).toBe(200);
  await page.goto("/advertiser/onboarding");
  await expect(page.getByRole("heading", { name: "Share a place worth calling home." })).toBeVisible();
  const onboard = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/advertiser/onboard");
  await page.getByRole("button", { name: "Enable advertiser access" }).click();
  expect((await onboard).status()).toBe(200);
  await expect(page).toHaveURL("http://127.0.0.1:5175/advertiser");
  await page.getByRole("link", { name: "Edit advertiser profile" }).click();
  await page.getByLabel("Public display name").fill("Browser Homes");
  await page.getByLabel("Contact number").fill("+91 9876543210");
  await page.getByLabel("Business description").fill("A browser-tested advertiser profile.");
  await page.getByLabel("Business address").fill("Private browser address");
  const saveProfile = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/advertiser/profile" && response.request().method() === "PUT");
  await page.getByRole("button", { name: "Save advertiser profile" }).click();
  expect((await saveProfile).status()).toBe(200);
  await expect(page.getByRole("status")).toHaveText("Your advertiser profile was saved.");
  await page.getByRole("link", { name: "Dashboard" }).click();
  await page.getByRole("link", { name: "New listing" }).click();
  await page.getByLabel("Listing title").fill("A sunlit home near the gardens");
  await page.getByLabel("Property description").fill("A bright, carefully maintained home with a leafy outlook and a welcoming neighbourhood close by.");
  await page.getByLabel("City", { exact: true }).fill("Browser City");
  await page.getByLabel("Neighbourhood", { exact: true }).fill("Garden Quarter");
  await page.getByLabel("Price (₹)").fill("7500000");
  await page.getByLabel("Area", { exact: true }).fill("980");
  const create = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/properties" && response.request().method() === "POST");
  await page.getByRole("button", { name: "Save draft and preview" }).click();
  const createdResponse = await create;
  expect(createdResponse.status()).toBe(201);
  const createdBody = (await createdResponse.json()) as { property: { _id: string } };
  await addPropertyToCleanup(createdBody.property._id);
  await expect(page.getByRole("heading", { name: "A sunlit home near the gardens" })).toBeVisible();
  await expect(page.getByText("This preview is visible only to you.")).toBeVisible();
  await page.getByRole("link", { name: "Edit draft" }).click();
  const imageBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  const imageUpload = page.waitForResponse((response) => new URL(response.url()).pathname.match(/^\/api\/properties\/[a-f\d]{24}\/images$/i) !== null && response.request().method() === "POST");
  await page.locator('input[type="file"]').setInputFiles([
    { name: "listing-cover.png", mimeType: "image/png", buffer: imageBytes },
    { name: "listing-room.png", mimeType: "image/png", buffer: imageBytes },
  ]);
  expect((await imageUpload).status()).toBe(201);
  await expect(page.getByText("Cover image")).toBeVisible();
  await expect(page.getByRole("button", { name: "Make cover" })).toHaveCount(1);
  const makeCover = page.waitForResponse((response) => new URL(response.url()).pathname.match(/^\/api\/properties\/[a-f\d]{24}\/images\/order$/i) !== null && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Make cover" }).click();
  expect((await makeCover).status()).toBe(200);
  const reorder = page.waitForResponse((response) => new URL(response.url()).pathname.match(/^\/api\/properties\/[a-f\d]{24}\/images\/order$/i) !== null && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Move image 2 up" }).click();
  expect((await reorder).status()).toBe(200);
  await expect(page.getByText("Cover image")).toHaveCount(1);
  await page.locator('input[type="file"]').setInputFiles({ name: "not-an-image.txt", mimeType: "text/plain", buffer: Buffer.from("not image data") });
  await expect(page.getByRole("alert")).toContainText("Select JPEG, PNG, or WebP");
  await page.getByLabel("Listing title").fill("An updated sunlit home near the gardens");
  const update = page.waitForResponse((response) => new URL(response.url()).pathname.match(/^\/api\/properties\/[a-f\d]{24}$/i) !== null && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Save draft and preview" }).click();
  expect((await update).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "An updated sunlit home near the gardens" })).toBeVisible();
  const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
  await page.getByRole("link", { name: "Dashboard" }).click();
  await expect(page.getByRole("heading", { name: "Advertiser dashboard" })).toBeVisible();
  await expect(page.getByText("An updated sunlit home near the gardens")).toBeVisible();
  const submit = page.waitForResponse((response) => new URL(response.url()).pathname.match(/^\/api\/properties\/[a-f\d]{24}\/submit$/i) !== null);
  await page.getByRole("button", { name: "Submit for review" }).click();
  expect((await submit).status()).toBe(200);
  await expect(page.getByText("In review")).toBeVisible();
});

test("refresh cookie restores the current user after a full browser reload", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(loginEmail);
  await page.getByLabel("Password").fill(password);
  const loginResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await loginResponse).status()).toBe(200);
  await page.reload();
  await page.getByRole("link", { name: "My account" }).click();
  await expect(page.getByRole("heading", { name: "Welcome, E2E Login User." })).toBeVisible();
  await expect(page.getByText(loginEmail)).toBeVisible();
});

test("recovery and verification pages give honest, non-enumerating feedback", async ({ page }) => {
  await page.goto("/forgot-password");
  await expect(page.getByLabel("Email address")).toBeVisible();
  await page.getByLabel("Email address").fill(loginEmail);
  const forgotResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/forgot-password");
  await page.getByRole("button", { name: "Send recovery instructions" }).click();
  expect((await forgotResponse).status()).toBe(202);
  await expect(page.getByRole("status")).toContainText("If an account exists");

  await page.goto("/verify-email?email=missing%40example.invalid");
  await page.getByRole("button", { name: "Resend verification" }).click();
  await expect(page.getByRole("status")).toContainText("If an unverified account exists");
  await page.goto("/reset-password");
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page.getByRole("alert")).toContainText("reset link is missing");
});

test("verification page consumes a real single-use database token", async ({ page }) => {
  const email = `browser-verify-${randomUUID()}@example.invalid`;
  const accountPassword = `Verify-${randomUUID()}-Pass`;
  const userId = await seedAccount(page, "Browser Verify", email, accountPassword);
  const token = randomBytes(32).toString("base64url");
  await updateUserForTest(userId, { $set: { verificationTokenHash: createHash("sha256").update(token).digest("hex"), verificationExpiresAt: new Date(Date.now() + 60_000) } });

  await page.goto(`/verify-email?token=${encodeURIComponent(token)}`);
  const verification = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/verify-email");
  await page.getByRole("button", { name: "Verify email" }).click();
  expect((await verification).status()).toBe(200);
  await expect(page.getByRole("status")).toContainText("Your email is verified");
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(accountPassword);
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await login).status()).toBe(200);
});

test("password-reset page changes the password and invalidates the prior session", async ({ page }) => {
  const email = `browser-reset-${randomUUID()}@example.invalid`;
  const oldPassword = `Old-${randomUUID()}-Pass`;
  const newPassword = `New-${randomUUID()}-Pass`;
  const userId = await seedAccount(page, "Browser Reset", email, oldPassword);
  await updateUserForTest(userId, { $set: { verifiedAt: new Date() } });

  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(oldPassword);
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  const loginResponse = await login;
  expect(loginResponse.status()).toBe(200);
  const accessToken = ((await loginResponse.json()) as { accessToken: string }).accessToken;

  const token = randomBytes(32).toString("base64url");
  await updateUserForTest(userId, { $set: { passwordResetTokenHash: createHash("sha256").update(token).digest("hex"), passwordResetExpiresAt: new Date(Date.now() + 60_000) } });
  await page.goto(`/reset-password?token=${encodeURIComponent(token)}`);
  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Confirm new password").fill(newPassword);
  const reset = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/reset-password");
  await page.getByRole("button", { name: "Update password" }).click();
  expect((await reset).status()).toBe(200);
  const oldSession = await page.request.get(`${apiUrl}/auth/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
  expect(oldSession.status()).toBe(401);

  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(newPassword);
  const relogin = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await relogin).status()).toBe(200);
});

test("protected account redirects to login and restores the requested route", async ({
  page,
}) => {
  let currentUserStatus: number | undefined;
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/auth/me")
      currentUserStatus = response.status();
  });

  await page.goto("/account");
  await expect(page).toHaveURL("http://127.0.0.1:5175/login");
  await page.getByLabel("Email address").fill(loginEmail);
  await page.getByLabel("Password").fill(password);
  const loginResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/login",
  );
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await loginResponse).status()).toBe(200);
  await expect(page).toHaveURL("http://127.0.0.1:5175/account");
  await expect(
    page.getByRole("heading", { name: "Welcome, E2E Login User." }),
  ).toBeVisible();
  await expect(page.getByText(loginEmail)).toBeVisible();
  expect(currentUserStatus).toBe(200);
});

test("logout revokes the bearer token and removes the frontend session", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(loginEmail);
  await page.getByLabel("Password").fill(password);
  const loginResponsePromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/login",
  );
  await page.getByRole("button", { name: "Sign in" }).click();
  const loginResponse = await loginResponsePromise;
  expect(loginResponse.status()).toBe(200);
  const loginBody = (await loginResponse.json()) as { accessToken: string };
  await page.getByRole("link", { name: "My account" }).click();
  await expect(page).toHaveURL("http://127.0.0.1:5175/account");
  await expect(page.getByText(loginEmail)).toBeVisible();

  const logoutResponsePromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/auth/logout",
  );
  await page.getByRole("button", { name: "Sign out" }).click();
  expect((await logoutResponsePromise).status()).toBe(204);
  await expect(page).toHaveURL("http://127.0.0.1:5175/login");
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();

  const revoked = await page.request.get(`${apiUrl}/auth/me`, {
    headers: { Authorization: `Bearer ${loginBody.accessToken}` },
  });
  expect(revoked.status()).toBe(401);
  await page.goto("/account");
  await expect(page).toHaveURL("http://127.0.0.1:5175/login");
});

test("login shows loading state and the real API rejects incorrect credentials", async ({
  page,
}) => {
  let releaseRequest!: () => void;
  const requestGate = new Promise<void>((resolveRequest) => {
    releaseRequest = resolveRequest;
  });
  await page.route("**/api/auth/login", async (route) => {
    await requestGate;
    await route.continue();
  });

  await page.goto("/login");
  await page.getByLabel("Email address").fill(loginEmail);
  await page.getByLabel("Password").fill("Definitely-not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  const submitButton = page.getByRole("button", { name: "Signing you in…" });
  await expect(submitButton).toBeDisabled();
  releaseRequest();
  await expect(page.getByRole("alert")).toHaveText(
    "We couldn't sign you in. Check your email and password. New accounts must verify their email before signing in; use Resend verification if needed.",
  );
});

test("unverified account credentials receive helpful non-enumerating guidance, then work after verification", async ({ page }) => {
  const email = `browser-unverified-${randomUUID()}@example.invalid`;
  const accountPassword = `Unverified-${randomUUID()}-Pass`;
  const registration = await page.request.post(`${apiUrl}/auth/register`, {
    data: { name: "Browser Unverified", email, password: accountPassword },
  });
  const body = (await registration.json()) as { user?: { id?: string } };
  expect(registration.status()).toBe(201);
  expect(body.user?.id).toBeTruthy();
  await addUserToCleanup(body.user!.id!);

  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(accountPassword);
  const firstLogin = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await firstLogin).status()).toBe(401);
  await expect(page.getByRole("alert")).toContainText("New accounts must verify their email");
  await expect(page.getByRole("link", { name: "My account" })).toHaveCount(0);

  await updateUserForTest(body.user!.id!, {
    $set: { verifiedAt: new Date() },
    $unset: { verificationTokenHash: 1, verificationExpiresAt: 1 },
  });
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("http://127.0.0.1:5175/");
  await expect(page.getByRole("link", { name: "My account" })).toBeVisible();
});

test("login explains when the API cannot be reached", async ({ page }) => {
  await page.route("**/api/auth/login", (route) => route.abort());
  await page.goto("/login");
  await page.getByLabel("Email address").fill(loginEmail);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "We couldn't reach EstateNest. Check your connection and try again.",
  );
});

test("non-admin users cannot open moderation tools", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(loginEmail);
  await page.getByLabel("Password").fill(password);
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await login).status()).toBe(200);
  await page.goto("/admin/moderation");
  await expect(page).toHaveURL("http://127.0.0.1:5175/");
  await expect(page.getByRole("heading", { name: "Come home" })).toBeVisible();
});

test("administrator reviews a pending submission and can preview its private image", async ({ page }) => {
  const adminEmail = `browser-admin-${randomUUID()}@example.invalid`;
  const adminPassword = `Admin-${randomUUID()}-Pass`;
  const adminId = await seedAccount(page, "Browser Moderator", adminEmail, adminPassword);
  await updateUserForTest(adminId, { $set: { role: "admin", verifiedAt: new Date() } });
  const propertyId = new mongoose.Types.ObjectId();
  const imageId = new mongoose.Types.ObjectId();
  const storageKey = `${randomUUID()}.png`;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  await mkdir(resolve(".playwright", "property-images"), { recursive: true });
  await writeFile(resolve(".playwright", "property-images", storageKey), png, { flag: "wx" });
  const uri = process.env.MONGODB_TEST_URI;
  const database = process.env.MONGODB_TEST_DB_NAME;
  if (!uri || !database || !/_test$/i.test(database)) throw new Error("E2E moderation fixture requires a dedicated *_test database.");
  await mongoose.connect(uri, { dbName: database, serverSelectionTimeoutMS: 7000 });
  let property: Awaited<ReturnType<typeof Property.create>>;
  try {
    property = await Property.create({ _id: propertyId, owner: adminId, title: "Admin review submission", description: "A pending listing with a private image for the moderation browser test.", transactionType: "buy", propertyType: "Apartment", city: "Admin Browser City", locality: "Review Quarter", price: 4_500_000, area: 880, status: "pending_review", advertiserProfile: undefined, images: [{ _id: imageId, url: `/api/properties/${propertyId}/images/${imageId}/content`, alt: "Admin review image", order: 0, isPrimary: true, storageKey, mimeType: "image/png", size: png.length }] });
  } finally { await mongoose.disconnect(); }
  await addPropertyToCleanup(property.id);

  await page.goto("/login");
  await page.getByLabel("Email address").fill(adminEmail);
  await page.getByLabel("Password").fill(adminPassword);
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await login).status()).toBe(200);
  await page.goto("/admin/moderation");
  await expect(page.getByRole("heading", { name: "Listing moderation" })).toBeVisible();
  await expect(page.getByRole("heading", { name: property.title })).toBeVisible();
  await expect(page.getByRole("img", { name: "Admin review image" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reject listing" })).toBeDisabled();
  await page.getByLabel(/Reason for rejection/).fill("Please clarify the floor area details before publishing.");
  const reject = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/admin/properties/${property.id}/reject`);
  await page.getByRole("button", { name: "Reject listing" }).click();
  expect((await reject).status()).toBe(200);
  await expect(page.getByRole("status")).toHaveText("Listing rejected. The advertiser can see your reason.");
  expect((await page.request.get(`${apiUrl}/properties/${property.id}`)).status()).toBe(404);
  await page.goto("/admin/operations");
  await expect(page.getByRole("heading", { name: "Platform operations" })).toBeVisible();
  await expect(page.getByText(adminEmail)).toBeVisible();
  await page.getByRole("tab", { name: "Moderation audit" }).click();
  await expect(page.getByText(property.title)).toBeVisible();
});
