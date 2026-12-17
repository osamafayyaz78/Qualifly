import { defineConfig } from "@playwright/test";

/** Smoke test of the built site running in the local Workers runtime (astro preview). */
export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  use: { baseURL: "http://localhost:4321" },
  webServer: {
    command: "pnpm exec astro preview --port 4321 --ignore-lock",
    url: "http://localhost:4321",
    timeout: 120_000,
    reuseExistingServer: !process.env.CI,
  },
});
