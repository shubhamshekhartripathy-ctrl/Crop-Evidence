import { expect, test } from "@playwright/test";

/**
 * Tier 1 routing. "/" is the public landing page (lazy, not precached).
 * "/report" is the installed report shell. The Playwright webServer builds
 * with VITE_DEMO_MODE=true, so the demo link is present; production builds
 * without that flag hide it (TopNav / LandingPage).
 */
test("landing page routes into the report shell and the officer console", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("landing-start")).toBeVisible();
  await expect(page.getByTestId("nav-home")).toBeVisible();
  await expect(page.getByTestId("nav-demo")).toBeVisible();

  await page.getByTestId("landing-start").click();
  await expect(page).toHaveURL(/\/report$/);
  await expect(page.getByRole("heading", { name: "Describe the damage" })).toBeVisible();

  await page.goto("/");
  await page.getByTestId("nav-officer").click();
  await expect(page).toHaveURL(/\/officer$/);
  await expect(page.getByTestId("demo-login-button")).toBeVisible();
});

test("landing chunk failure shows the inline fallback", async ({ page }) => {
  await page.route("**/Landing*.js", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByTestId("landing-fallback")).toBeVisible();
  await page.getByTestId("landing-fallback").click();
  await expect(page).toHaveURL(/\/report/);
  await expect(page.getByRole("button", { name: "New report" })).toBeVisible();
});
