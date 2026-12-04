import { test, expect } from "@playwright/test";
import postgres from "postgres";

// Formats list → open a format → "N of M ‹ ›" beside "← Formats" steps through
// the list as shown (click or j / k), without going back to it. Opened
// directly (not from the list) the page shows the plain back link.
test("a format opened from the list steps to the next one", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  const prefix = `E2E format-run ${Date.now()}`;
  try {
    const made = await sql`
      INSERT INTO formats (name, brand, instructions)
      SELECT ${prefix} || ' ' || n, 'starter-story', 'plain' FROM generate_series(1, 3) n
      RETURNING id`;
    expect(made.length).toBe(3);

    // Straight to a format: no list behind it, no stepper.
    await page.goto(`/starter-story/formats/${made[0].id}`);
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});
    await expect(page.getByRole("link", { name: "← Formats" }).first()).toBeVisible();
    await expect(page.getByTestId("format-run")).toHaveCount(0);

    await page.goto("/starter-story/formats");
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 3_000 }).catch(() => {});
    const rowLinks = page.getByRole("link", { name: new RegExp(`^${prefix}`) });
    await expect(rowLinks).toHaveCount(3);
    await rowLinks.first().click();
    await page.waitForURL(/\/starter-story\/formats\/[0-9a-f-]{36}$/);

    const pos = page.getByTestId("format-run-position");
    await expect(pos).toBeVisible();
    const first = await pos.textContent();
    const [, idx, total] = first!.match(/(\d+) of (\d+)/)!;
    expect(Number(total)).toBeGreaterThanOrEqual(3);
    const firstUrl = page.url();

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });

    // Next (click) moves one row down the list…
    const canGoNext = Number(idx) < Number(total);
    if (canGoNext) {
      await page.getByRole("link", { name: "Next format" }).click();
      await expect(pos).toHaveText(`${Number(idx) + 1} of ${total}`);
      expect(page.url()).not.toBe(firstUrl);
      // …and k steps back to where we were.
      await page.locator("body").click({ position: { x: 5, y: 5 } });
      await page.keyboard.press("k");
      await expect(pos).toHaveText(`${idx} of ${total}`);
      expect(page.url()).toBe(firstUrl);
    } else {
      await page.keyboard.press("k");
      await expect(pos).toHaveText(`${Number(idx) - 1} of ${total}`);
    }
  } finally {
    await sql`DELETE FROM formats WHERE brand = 'starter-story' AND name LIKE ${prefix + "%"}`;
    await sql.end();
  }
});
