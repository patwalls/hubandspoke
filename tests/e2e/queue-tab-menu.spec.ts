import { test, expect } from "@playwright/test";
import postgres from "postgres";

// queue-tabs-from-anywhere M1: the chevron beside the nav's Queue tab opens a
// menu of the brand's Queue tabs (one per clippable format, Cross-post,
// Repost…). Picking one goes straight there, skipping the All tab. The Queue
// link itself still goes to the All tab.
test("Queue menu in the nav goes straight to a Queue tab", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  // Own prefix + random tail: the two queue-tab specs run in parallel, and a
  // shared "E2E Quotables <ms>" name collided on uniq_formats_brand_name_lower.
  const name = `E2E Queue Menu ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const [format] = await sql`
    INSERT INTO formats (name, brand, instructions, is_clippable_format)
    VALUES (${name}, 'starter-story', 'plain', true) RETURNING id`;
  try {
    const marks: string[] = [];
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/usage") || req.method() !== "POST") return;
      const mark = (req.postDataJSON() as { mark?: string } | null)?.mark;
      if (mark) marks.push(mark);
    });

    await page.goto("/starter-story/production");
    await page.waitForLoadState("networkidle");
    const popup = page.getByRole("dialog", { name: "What's new" });
    await popup.getByRole("button", { name: "Got it" }).click({ timeout: 5_000 }).catch(() => {});
    await expect(popup).toBeHidden();

    // The Queue tab is unchanged: still a link to the All tab.
    await expect(page.locator('a[href="/starter-story/queue"]').first()).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Queue tabs" }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Cross-post" })).toBeVisible({ timeout: 15_000 });
    await expect(menu.getByRole("menuitem", { name: "All" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name })).toBeVisible();
    await expect.poll(() => marks).toContain("nav:queue-menu:open");
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await menu.getByRole("menuitem", { name: "Cross-post" }).click();
    await expect(page).toHaveURL(/\/starter-story\/queue\/cross-post$/);
    await expect.poll(() => marks).toContain("nav:queue-menu:pick");
  } finally {
    await sql`DELETE FROM formats WHERE id = ${format.id}`;
    await sql.end();
  }
});
