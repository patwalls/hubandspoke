import { test, expect } from "@playwright/test";

// A LinkedIn school page (linkedin.com/school/<slug>, what academies and
// universities have) is an organisation page: it saves as its slug with a
// company url so its posts sync, and the same page pasted as /company/<slug>
// is the same account (prod 2026-12-02: a school link was stored verbatim and
// labelled a personal profile that can't sync). parseLinkedInAccountInput,
// unit-tested.
test("Add account: a LinkedIn school link saves as its page; the /company/ link to it is a duplicate", async ({ page }) => {
  const slug = `e2e-academy-${Date.now().toString(36)}`;
  await page.goto("/starter-story/accounts");
  await page.waitForLoadState("networkidle");
  const popup = page.getByRole("dialog", { name: "What's new" });
  if (await popup.isVisible()) await popup.getByRole("button", { name: "Got it" }).click();

  const add = async (handle: string) => {
    await page.getByRole("button", { name: "Add account" }).click();
    await page.locator("#new-platform").selectOption("linkedin");
    await page.locator("#new-handle").fill(handle);
    await page.getByRole("button", { name: "Save", exact: true }).click();
  };

  await add(`https://www.linkedin.com/school/${slug}/`);
  const table = page.locator("table");
  await expect(table.getByText(slug, { exact: false }).first()).toBeVisible();
  await expect(table.getByText("linkedin.com/school", { exact: false })).toHaveCount(0);

  await add(`https://www.linkedin.com/company/${slug}`);
  await expect(page.getByText(/already exists/)).toBeVisible();
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
});
