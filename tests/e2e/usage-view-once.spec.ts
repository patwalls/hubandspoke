import { test, expect } from "@playwright/test";

// A screen is recorded once per visit (usage_events kind=view), not once per
// filter change. The tracker used to skip repeats by raw URL, so every
// dashboard filter pick (and the remembered-view restore on arrival) logged
// another "/[brand] opened" — inflating the opens every product read counts.
test("changing a dashboard filter does not record another view of the dashboard", async ({ page }) => {
  const views: string[] = [];
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/usage") || req.method() !== "POST") return;
    const body = req.postDataJSON() as { path?: string; search?: string } | null;
    if (body?.path) views.push(`${body.path}${body.search ?? ""}`);
  });

  await page.goto("/starter-story");
  const popup = page.getByRole("dialog", { name: "What's new" });
  await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
  await expect(popup).toBeHidden();
  await expect(page.getByText("Content Production").first()).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  await expect.poll(() => views.filter((v) => v.startsWith("/starter-story")).length).toBe(1);

  await page.getByRole("button", { name: /^Weekly/ }).first().click();
  await page
    .locator("[role=menu], [role=listbox], [role=dialog]")
    .getByText(/^Monthly$/)
    .first()
    .click();
  await expect(page).toHaveURL(/[?&]viewType=monthly/);
  await page.keyboard.press("Escape");
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500);
  expect(views.filter((v) => v.startsWith("/starter-story"))).toHaveLength(1);

  // A different screen is still a new view.
  await page.goto("/starter-story/production");
  await expect.poll(() => views.some((v) => v.startsWith("/starter-story/production"))).toBe(true);

  if (process.env.E2E_SHOT) {
    await page.goto("/starter-story?viewType=monthly");
    await expect(page.getByText("Content Production").first()).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
  }
});
