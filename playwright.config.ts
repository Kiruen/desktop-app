import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";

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
  webServer: {
    command: "pnpm --filter app exec vite preview --host 127.0.0.1 --port 4173 --strictPort",
    url: baseURL,
    timeout: 30_000,
    reuseExistingServer: false,
  },
});