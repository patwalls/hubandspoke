import { test, expect } from "@playwright/test";
import postgres from "postgres";
import { dmSuggestionInputKey } from "../../src/lib/services/dm-destination-suggestion-key";

// The Attach-DM-keyword dialog's suggested link is an LLM pick (seconds). Opening
// an Instagram post without a keyword now asks the worker to pick it ahead of
// time (POST …/suggested-dm-destination/warm) and stores it in
// dm_destination_suggestions; the dialog's GET answers from that row. No LLM
// credentials in e2e, so the test stores the row the worker would write and
// proves the real (unfaked) dialog fills it in, and that the page asks to warm.

test("opening an Instagram post warms its DM suggestion; the dialog answers from the stored pick", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const res = await page.request.post("/api/production-items", {
      data: {
        title: `E2E suggest ready ${stamp}`,
        platform: ["instagram_reel"],
        postType: "instagram_reel",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const id = (await res.json()).id as string;
    await sql`UPDATE production_items SET status = 'Ready To Publish', enrichment_completed_at = now() WHERE id = ${id}`;

    // The row the worker's pick would leave behind, keyed to this post's inputs.
    const [item] = await sql`SELECT brand, post_type, title, format, utm_campaign, pillar_content_item_id FROM production_items WHERE id = ${id}`;
    const inputKey = dmSuggestionInputKey({
      brand: item.brand, postType: item.post_type, title: item.title, format: item.format,
      utmCampaign: item.utm_campaign, pillarContentItemId: item.pillar_content_item_id, caption: null, // a new post: no caption yet
    });
    const stored = `https://starterstory.com/episode-${stamp}?utm_source=starterstory`;
    await sql`INSERT INTO dm_destination_suggestions (production_item_id, input_key, destination) VALUES (${id}, ${inputKey}, ${stored})`;

    const link = (slug: string) => ({
      slug, destinationUrl: "https://go.starterstory.com/abc123", clicksCount: 0, lastClickedAt: null, tag: "dm",
      archived: false, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", inUseCount: 0,
    });
    await page.route("**/api/short-links?**", (r) => r.fulfill({ json: { shortLinks: [link("firstsale")] } }));

    const popup = page.getByRole("dialog", { name: "What's new" });
    await page.addLocatorHandler(popup, async () => {
      await popup.getByRole("button", { name: "Got it" }).click();
    });
    const warm = page.waitForResponse(
      (r) => r.url().endsWith(`/api/production-items/${id}/suggested-dm-destination/warm`) && r.request().method() === "POST",
    );
    await page.goto(`/starter-story/content/${id}`);
    const warmRes = await warm; // asked on page load, before any click
    expect(warmRes.status()).toBe(200);
    expect(await warmRes.json()).toMatchObject({ queued: false, ready: true }); // already stored → nothing queued

    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });

    const chip = page.getByTitle("ManyChat DM keyword for this post's auto-reply flow");
    await expect(chip).toBeVisible({ timeout: 15_000 });
    await chip.click();
    await page.getByRole("button", { name: "+ Attach DM keyword" }).click();
    const dialog = page.getByRole("dialog", { name: "Attach DM keyword" });
    await dialog.getByRole("row", { name: /firstsale/ }).click();
    const edit = page.getByRole("dialog", { name: /DM keyword: firstsale/ });
    await expect(edit.getByPlaceholder("https://starterstory.com/…")).toHaveValue(stored, { timeout: 5_000 });
  } finally {
    await sql.end();
  }
});
