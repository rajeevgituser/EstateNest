import { defineConfig } from "@playwright/test";

const testDatabase = process.env.MONGODB_TEST_DB_NAME;
const rawTestUri = process.env.MONGODB_TEST_URI;

if (!rawTestUri || !testDatabase || !/_test$/i.test(testDatabase)) {
  throw new Error(
    "Browser tests require MONGODB_TEST_URI and MONGODB_TEST_DB_NAME ending in _test.",
  );
}

const frontendUrl = "http://127.0.0.1:5175";

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  timeout: 60_000,
  use: {
    baseURL: frontendUrl,
    browserName: "chromium",
    channel: "msedge",
    headless: true,
    viewport: { width: 1365, height: 900 },
    trace: "retain-on-failure",
  },
});
