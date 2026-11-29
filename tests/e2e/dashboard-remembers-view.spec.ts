import { test, expect, type Page } from "@playwright/test";

// The dashboard opens on a range / interval this browser picked on two
// different days (src/lib/dashboard/view-habit.ts). A one-off pick doesn't
// stick, and a URL that names its own view always wins.
const KEY = "hubspoke:dashboard:viewHabits";

async function dismissWhatsNew(page: Page) {
  const popup = page.getByRole("dialog", { name: "What's new" });
  await popup.getByRole("button", { name: "Got it" }).click({ timeout: 15_000 }).catch(() => {});
  await expect(popup).toBeHidden();
}

test("a range and interval picked on two days open the dashboard on them", async ({ page }) => {
  const marks: string[] = [];
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/usage") || req.method() !== "POST") return;
    const mark = (req.postDataJSON() as { mark?: string } | null)?.mark;
    if (mark) marks.push(mark);
  });
  await page.addInitScript((key) => {
    window.localStorage.setItem(
      key,
      JSON.stringify({
        range: { value: "7d", firstDay: "2026-11-27", lastDay: "2026-11-28" },
        viewType: { value: "daily", firstDay: "2026-11-27", lastDay: "2026-11-28" },
      }),
    );
  }, KEY);

  await page.goto("/starter-story");
  await dismissWhatsNew(page);
  await expect(page).toHaveURL(/[?&]viewType=daily/, { timeout: 15_000 });
  await expect(page.getByRole("button", { name: /Last 7 days/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Daily/ }).first()).toBeVisible();
  await expect.poll(() => marks).toContain("dashboard:view-remembered");
  // Applying the remembered view is not the person picking a filter.
  expect(marks.filter((m) => m.startsWith("dashboard:filter:"))).toEqual([]);
  await page.waitForLoadState("networkidle");
  if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

  // A link that names its own interval wins over the habit.
  await page.goto("/starter-story?viewType=monthly");
  await expect(page.getByRole("button", { name: /^Monthly/ }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/[?&]viewType=monthly/);
});

test("a one-off pick is remembered but doesn't reopen the dashboard", async ({ page }) => {
  await page.goto("/starter-story");
  await dismissWhatsNew(page);
  await expect(page.getByText("Content Production").first()).toBeVisible({ timeout: 15_000 });
  await page.evaluate((key) => window.localStorage.removeItem(key), KEY);

  await page.getByRole("button", { name: /^Weekly/ }).first().click();
  await page
    .locator("[role=menu], [role=listbox], [role=dialog]")
    .getByText(/^Monthly$/)
    .first()
    .click();
  await expect(page).toHaveURL(/[?&]viewType=monthly/);
  await expect
    .poll(() => page.evaluate((key) => window.localStorage.getItem(key), KEY))
    .toContain('"value":"monthly"');

  await page.goto("/starter-story");
  await expect(page.getByText("Content Production").first()).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  await expect(page).not.toHaveURL(/viewType=/);
  await expect(page.getByRole("button", { name: /^Weekly/ }).first()).toBeVisible();
});
