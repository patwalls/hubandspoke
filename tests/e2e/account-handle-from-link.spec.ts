import { test, expect } from "@playwright/test";

// A pasted profile link is stored as the handle, so adding the same account
// again as "@handle" is caught as a duplicate instead of making a second copy
// (prod 2026-12-08: a new brand got its Instagram and LinkedIn accounts twice,
// and the link-shaped copies synced nothing). normalizeAccountInput, unit-tested.
test("Add account: a pasted profile link becomes the handle; the same handle again is refused", async ({ page }) => {
  const name = `e2e_link_${Date.now().toString(36)}`;
  await page.goto("/starter-story/accounts");
  await page.waitForLoadState("networkidle");
  const popup = page.getByRole("dialog", { name: "What's new" });
  if (await popup.isVisible()) await popup.getByRole("button", { name: "Got it" }).click();

  const add = async (handle: string) => {
    await page.getByRole("button", { name: "Add account" }).click();
    await page.locator("#new-platform").selectOption("instagram");
    await page.locator("#new-handle").fill(handle);
    await page.getByRole("button", { name: "Save", exact: true }).click();
  };

  await add(`https://www.instagram.com/${name}/?igsh=abc`);
  const table = page.locator("table");
  await expect(table.getByText(name, { exact: false }).first()).toBeVisible();
  await expect(table.getByText("igsh", { exact: false })).toHaveCount(0);

  await add(`@${name}`);
  await expect(page.getByText(/already exists/)).toBeVisible();
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });
});
