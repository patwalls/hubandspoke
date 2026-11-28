import { test, expect, type Download } from "@playwright/test";
import postgres from "postgres";

// Publishing a carousel natively means getting every slide onto your machine
// in post order. The post page's carousel used to offer only a per-slide
// download on hover; it now has "All N", which saves each slide as its own
// numbered file. Files are named after the post (2026-11-23):
// `<post-title>-<platform>-slide-01.jpeg`, a single download
// `<post-title>-<platform>.jpeg`, so a day of publishing doesn't fill
// Downloads with `video (7).mp4`.
// 2026-11-28: "All N" moved from a pill by the slide counter (top-right, never
// used) into each slide's hover overlay, right after its own Download — the
// button people were clicking slide by slide.

test("a carousel downloads every slide, named after the post and numbered in post order", async ({ page }) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const stamp = Date.now();
    const res = await page.request.post("/api/production-items", {
      data: {
        title: `E2E carousel ${stamp}`,
        platform: ["instagram_post"],
        postType: "instagram_post",
        publishedDate: new Date().toISOString().slice(0, 10),
        brand: "starter-story",
      },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const id = (await res.json()).id as string;
    // Same-origin images stand in for the S3 slides (no S3 in e2e).
    const slides = ["matg", "my-first-million", "science-of-scaling"].map((b) => ({
      imageUrl: `/brands/${b}.jpg`,
    }));
    await sql`UPDATE production_items SET status = 'Ready To Publish', enrichment_completed_at = now() WHERE id = ${id}`;
    await sql`
      INSERT INTO content_drafts (production_item_id, version, is_current, content, field_schema_snapshot, generated_by)
      VALUES (${id}, 1, true, ${sql.json({ caption: `Three slides ${stamp}`, slides })}, ${sql.json({ version: 1, fields: [] })}, 'user')`;

    const popup = page.getByRole("dialog", { name: "What's new" });
    await page.addLocatorHandler(popup, async () => {
      await popup.getByRole("button", { name: "Got it" }).click();
    });
    await page.goto(`/starter-story/content/${id}`);

    const first = page.locator(`img[src="/brands/matg.jpg"]`);
    await expect(first).toBeVisible({ timeout: 15_000 });
    // Page at rest: the overlay is hidden until a slide is hovered.
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT.replace(/\.png$/, "-rest.png") });
    await first.hover();
    // Every slide's overlay carries it; the hovered slide's is the visible one.
    const all = page.getByRole("button", { name: "Download all 3 slides" }).first();
    const single = page.getByRole("button", { name: "Download image" }).first();
    await expect(all).toBeVisible();
    await expect(single).toBeVisible();
    // Beside the slide's own Download (same row, a step to the right), not
    // across the carousel.
    const [a, d] = [await all.boundingBox(), await single.boundingBox()];
    expect(a && d).toBeTruthy();
    expect(Math.abs(a!.y - d!.y)).toBeLessThan(6);
    expect(a!.x - d!.x).toBeGreaterThan(0);
    expect(a!.x - d!.x).toBeLessThan(90);
    await expect.poll(() => first.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await page.waitForTimeout(400); // let the hover fade finish before the shot
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });

    const downloads: Download[] = [];
    page.on("download", (d) => downloads.push(d));
    await all.click();
    await expect.poll(() => downloads.length, { timeout: 15_000 }).toBe(3);
    const stem = `e2e-carousel-${stamp}-instagram-post`;
    expect(downloads.map((d) => d.suggestedFilename())).toEqual([
      `${stem}-slide-01.jpeg`,
      `${stem}-slide-02.jpeg`,
      `${stem}-slide-03.jpeg`,
    ]);

    // One slide on its own carries the post's name too.
    await first.hover();
    const [one] = await Promise.all([page.waitForEvent("download"), single.click()]);
    expect(one.suggestedFilename()).toBe(`${stem}.jpeg`);
    await expect.poll(async () => {
      const [r] = await sql`SELECT count(*)::int AS n FROM usage_events WHERE screen = 'media:download-all'`;
      return r.n as number;
    }).toBeGreaterThan(0);
  } finally {
    await sql.end();
  }
});
