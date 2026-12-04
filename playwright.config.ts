import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";
const archiveURL = "http://127.0.0.1:4189";
const archiveStorageTests = /@archive-storage/;

export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  timeout: 45_000,
  expect: { timeout: 12_000 },
  forbidOnly: !!process.env.CI,
  workers: 1,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    ...(process.env.OLLAMA_REAL_VOICE ? { channel: "msedge", headless: false } : {}),
    locale: "en-US",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", grepInvert: archiveStorageTests },
    { name: "archive-storage", grep: archiveStorageTests, use: { baseURL: archiveURL } },
  ],
  webServer: [
    {
      command: "pnpm --filter app exec vite preview --host 127.0.0.1 --port 4173 --strictPort",
      url: baseURL,
      timeout: 30_000,
      reuseExistingServer: false,
    },
    {
      command: "pnpm --filter app exec vite --host 127.0.0.1 --port 4189 --strictPort",
      url: archiveURL,
      timeout: 30_000,
      reuseExistingServer: false,
    },
  ],
});
