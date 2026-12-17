import { expect, test } from "@playwright/test";

test("home page loads", async ({ page }) => {
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Qualifly" })).toBeVisible();
  await expect(page.getByText("Qualify first. Then apply.")).toBeVisible();
});

// Locally and in CI the Neon HTTP driver has no Neon to reach, so the database may report "error".
// The deploy workflow checks for a real 200 against production.
test("/api/health answers with the health shape", async ({ request }) => {
  const res = await request.get("/api/health");
  expect([200, 503]).toContain(res.status());
  const body = await res.json();
  expect(body).toMatchObject({ storage: "ok" });
  expect(["ok", "degraded"]).toContain(body.status);
  expect(body).toHaveProperty("version");
  expect(body).toHaveProperty("lastCrawlAt");
});
