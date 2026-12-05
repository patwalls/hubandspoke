import { test, expect } from "@playwright/test";
import postgres from "postgres";

// The Attach-DM-keyword dialog's suggested destination is an LLM pick that
// takes seconds. The post page now starts it when the "No DM keyword" chip's
// popover opens, so by the time "+ Attach DM keyword" opens the dialog the
// answer is there — and the dialog doesn't ask a second time. The suggestion
// endpoint is faked (no LLM credentials in e2e) with a delay, so the test
// proves the order: asked once, on popover open, before the dialog.

test("the DM keyword suggestion starts when the chip opens, and the dialog reuses it", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const res = await page.request.post("/api/production-items", {
      data: {
        title: `E2E suggest early ${stamp}`,
        platform: ["instagram_reel"],
        postType: "instagram_reel",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const id = (await res.json()).id as string;
    await sql`UPDATE production_items SET status = 'Ready To Publish', enrichment_completed_at = now() WHERE id = ${id}`;

    const link = (slug: string) => ({
      slug, destinationUrl: "https://go.starterstory.com/abc123", clicksCount: 0, lastClickedAt: null, tag: "dm",
      archived: false, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", inUseCount: 0,
    });
    await page.route("**/api/short-links?**", (r) => r.fulfill({ json: { shortLinks: [link("firstsale")] } }));
    const suggested = "https://starterstory.com/episode?utm_source=starterstory";
    let asks = 0;
    await page.route(`**/api/production-items/${id}/suggested-dm-destination`, async (r) => {
      asks += 1;
      await new Promise((done) => setTimeout(done, 1500));
      await r.fulfill({ json: { destination: suggested } });
    });

    const popup = page.getByRole("dialog", { name: "What's new" });
    await page.addLocatorHandler(popup, async () => {
      await popup.getByRole("button", { name: "Got it" }).click();
    });
    await page.goto(`/starter-story/content/${id}`);
    const chip = page.getByTitle("ManyChat DM keyword for this post's auto-reply flow");
    await expect(chip).toBeVisible({ timeout: 15_000 });
    expect(asks).toBe(0); // nothing on page load

    await chip.click();
    await expect.poll(() => asks).toBe(1); // asked on popover open, before any dialog
    await expect(page.getByRole("dialog", { name: "Attach DM keyword" })).toHaveCount(0);

    await page.getByRole("button", { name: "+ Attach DM keyword" }).click();
    const dialog = page.getByRole("dialog", { name: "Attach DM keyword" });
    await dialog.getByRole("row", { name: /firstsale/ }).click();
    const edit = page.getByRole("dialog", { name: /DM keyword: firstsale/ });
    await expect(edit.getByPlaceholder("https://starterstory.com/…")).toHaveValue(suggested, { timeout: 10_000 });
    expect(asks).toBe(1); // the dialog reused the early answer

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });
  } finally {
    await sql.end();
  }
});
