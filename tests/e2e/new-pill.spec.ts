import { test, expect } from "@playwright/test";
import postgres from "postgres";

// whats-new-in-place M1: nobody clicks the What's new pop-up's cards, so the
// control a card is about wears a quiet "New" pill where people work — once
// per page, gone for good once it's used. (Its first subject, the Quick
// review label on Review rows, was folded 12-01 — idea 7bd3a3.)

test.describe.configure({ timeout: 90_000 });

// The post page's "Copy caption" (shipped 11-22, never used in its first
// week while the post page is the most-opened screen) wears the pill too.
test("Copy caption wears a New pill until it's used", async ({ page, context }) => {
  await page.clock.setFixedTime(new Date("2026-11-23T12:00:00Z"));
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const res = await page.request.post("/api/production-items", {
      data: { title: `E2E NewPill copy ${Date.now()}`, platform: ["instagram_reel"], postType: "instagram_reel", publishedDate: "2026-11-23", brand: "starter-story" },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const id = (await res.json()).id as string;
    const caption = "He built an app in a week.\n\nNow it pays his rent.";
    await sql`UPDATE production_items SET status = 'Ready To Publish', enrichment_completed_at = now() WHERE id = ${id}`;
    await sql`
      INSERT INTO content_drafts (production_item_id, version, is_current, content, field_schema_snapshot, generated_by)
      VALUES (${id}, 1, true, ${sql.json({ caption })}, ${sql.json({ version: 1, fields: [] })}, 'user')`;
    const open = async () => {
      await page.goto(`/starter-story/content/${id}`);
      const popup = page.getByRole("dialog", { name: "What's new" });
      await popup.getByRole("button", { name: "Got it" }).click({ timeout: 10_000 }).catch(() => {});
    };
    await open();

    const copy = page.getByRole("button", { name: "Copy caption", exact: true });
    await expect(copy).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("new-pill")).toHaveCount(1);
    await expect(copy.getByTestId("new-pill")).toBeVisible();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: true });

    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(caption);
    await expect(page.getByTestId("new-pill")).toHaveCount(0);
    await open();
    await expect(copy).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("new-pill")).toHaveCount(0);
  } finally {
    await sql.end();
  }
});
